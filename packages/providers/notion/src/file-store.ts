// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What became of each file of a Notion page or database row.
 *
 * A page is rendered whole whenever anything on it changes, and every page is
 * read again once a day, so without this each of those would download and read
 * its files again. A record holds a file's text, or when to try it again, and
 * which attachment documents the page has.
 *
 * One file per page in the account's own directory, encrypted with the
 * install's root key when it has one. Losing it costs downloads: the same
 * files are read again into the same document ids.
 */

import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  createLogger,
  SecretFileRootKeyUnavailableError,
  readSecretJsonFile,
  writeSecretTextFile,
} from "@omnesis/core";
import type { ExtractionResult } from "@omnesis/core";

const log = createLogger("source:notion").child("files");

const itemSchema = z.object({
  /** Which file this is about; see `NotionFile.version`. */
  version: z.string(),
  /**
   * - `pending`     — not read yet, or waiting for its next attempt.
   * - `done`        — read; the text is kept.
   * - `empty`       — read, and it held no text.
   * - `unavailable` — not tried again until a resync; `error` says why.
   */
  state: z.enum(["pending", "done", "empty", "unavailable"]),
  attempts: z.number().int().nonnegative(),
  /** Downloads that failed; a file is given up on after a number of them. */
  failures: z.number().int().nonnegative().optional(),
  /** Epoch milliseconds before which a pending file is left alone. */
  nextAttempt: z.number().optional(),
  error: z.string().optional(),
  /** Known once the file was downloaded. */
  mimeType: z.string().optional(),
  size: z.number().int().nonnegative().optional(),
  extraction: z.custom<ExtractionResult>((v) => typeof v === "object" && v !== null).optional(),
  /** The host keeps a picture of it, so it has a document though it held no text. */
  described: z.boolean().optional(),
});
export type FileItem = z.infer<typeof itemSchema>;

const recordSchema = z.object({
  v: z.literal(1),
  /** The external id of the page's or row's document. */
  parentId: z.string(),
  /** Notion's id of the page or row, to read it again. */
  notionId: z.string(),
  /** When the page was last edited, ISO 8601, as of its last read. */
  editedAt: z.string(),
  items: z.record(z.string(), itemSchema),
  /** The documents each file has, by its key. */
  published: z.record(z.string(), z.array(z.string())),
});
export type PageFiles = z.infer<typeof recordSchema>;

/** What is kept in memory of every page, to find the next file due and to count. */
interface PageSummary {
  parentId: string;
  notionId: string;
  editedAt: string;
  pending: { nextAttempt: number; attempts: number; error?: string }[];
  givenUp: string[];
  published: string[];
}

export interface WaitingPage {
  parentId: string;
  notionId: string;
}

export class NotionFileStore {
  private readonly summaries = new Map<string, PageSummary>();
  /** Every record, when nothing is written to disk. */
  private readonly memory = new Map<string, string>();
  private opening: Promise<void> | undefined;
  private readonly dir: string | undefined;
  private readonly configDir: string | undefined;

  /**
   * `name` is the store's directory in the account's own, which the account's
   * sources share. Without `disk` the records live as long as the instance.
   */
  constructor(name: string, disk?: { stateDir: string; configDir: string }) {
    this.dir = disk && join(disk.stateDir, name);
    this.configDir = disk?.configDir;
  }

  /** Read what earlier runs left. Repeated calls share one read. */
  open(): Promise<void> {
    this.opening ??= this.load().catch((err: unknown) => {
      this.opening = undefined;
      throw err;
    });
    return this.opening;
  }

  has(parentId: string): boolean {
    return this.summaries.has(fileName(parentId));
  }

  /** The attachment documents a page has. */
  published(parentId: string): readonly string[] {
    return this.summaries.get(fileName(parentId))?.published ?? [];
  }

  async read(parentId: string): Promise<PageFiles | undefined> {
    return this.has(parentId) ? this.readFile(fileName(parentId)) : undefined;
  }

  async write(record: PageFiles): Promise<void> {
    const name = fileName(record.parentId);
    if (Object.keys(record.items).length === 0 && Object.keys(record.published).length === 0) {
      await this.remove(name);
      return;
    }
    const text = JSON.stringify(record);
    if (this.dir) {
      await writeSecretTextFile(join(this.dir, name), text, { configDir: this.configDir });
    } else {
      this.memory.set(name, text);
    }
    this.summaries.set(name, summarize(record));
  }

  /**
   * The pages with a file to try now: those with a file tried the fewest times
   * first, so files that keep failing never hold back new ones, then the most
   * recently edited.
   */
  due(now: number): WaitingPage[] {
    return [...this.summaries.values()]
      .flatMap((page) => {
        const due = page.pending.filter((item) => item.nextAttempt <= now);
        if (due.length === 0) return [];
        return [{ page, attempts: Math.min(...due.map((item) => item.attempts)) }];
      })
      .sort(
        (a, b) =>
          a.attempts - b.attempts ||
          (a.page.editedAt < b.page.editedAt ? 1 : a.page.editedAt > b.page.editedAt ? -1 : 0),
      )
      .map(({ page: { parentId, notionId } }) => ({ parentId, notionId }));
  }

  /** How many files wait, and how many ended or last failed with each error. */
  counts(): { pending: number; errors: ReadonlyMap<string, number> } {
    const errors = new Map<string, number>();
    let pending = 0;
    const add = (error: string) => errors.set(error, (errors.get(error) ?? 0) + 1);
    for (const page of this.summaries.values()) {
      pending += page.pending.length;
      for (const { error } of page.pending) if (error) add(error);
      for (const error of page.givenUp) add(error);
    }
    return { pending, errors };
  }

  /** Forget the pages that are not among `parentIds`. */
  async retain(parentIds: ReadonlySet<string>): Promise<void> {
    for (const [name, { parentId }] of [...this.summaries]) {
      if (!parentIds.has(parentId)) await this.remove(name);
    }
  }

  /**
   * Have every file read again, as a resync asks. What was read before stays
   * until it is replaced.
   */
  async readAgain(): Promise<void> {
    for (const { parentId } of [...this.summaries.values()]) {
      const record = await this.read(parentId);
      if (!record) continue;
      for (const item of Object.values(record.items)) {
        item.state = "pending";
        item.attempts = 0;
        delete item.failures;
        delete item.nextAttempt;
        delete item.error;
      }
      await this.write(record);
    }
  }

  private async remove(name: string): Promise<void> {
    if (this.dir) await rm(join(this.dir, name), { force: true });
    this.memory.delete(name);
    this.summaries.delete(name);
  }

  private async load(): Promise<void> {
    if (!this.dir) return;
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const record = await this.readFile(name);
      if (record) this.summaries.set(name, summarize(record));
    }
  }

  private async readFile(name: string): Promise<PageFiles | undefined> {
    try {
      const raw = this.dir
        ? await readSecretJsonFile<unknown>(join(this.dir, name), { configDir: this.configDir })
        : JSON.parse(this.memory.get(name) ?? "null");
      if (raw === null) return undefined;
      const parsed = recordSchema.safeParse(raw);
      if (parsed.success) return parsed.data;
      log.warn("A record of a page's files is not readable by this build; reading them again");
    } catch (err) {
      // A file that cannot be read now is not a damaged one: taking it for
      // absent would have the next write erase what it holds.
      const unavailable =
        err instanceof SecretFileRootKeyUnavailableError ||
        typeof (err as NodeJS.ErrnoException).code === "string";
      if (unavailable) throw err;
      // The parser's message can quote the record, so it is not logged.
      log.warn("A record of a page's files is damaged; reading them again");
    }
    return undefined;
  }
}

function fileName(parentId: string): string {
  return `${createHash("sha256").update(parentId).digest("hex").slice(0, 40)}.json`;
}

function summarize(record: PageFiles): PageSummary {
  const items = Object.values(record.items);
  return {
    parentId: record.parentId,
    notionId: record.notionId,
    editedAt: record.editedAt,
    pending: items
      .filter((item) => item.state === "pending")
      .map(({ nextAttempt, attempts, error }) => ({
        nextAttempt: nextAttempt ?? 0,
        attempts,
        ...(error ? { error } : {}),
      })),
    givenUp: items
      .filter((item) => item.state === "unavailable")
      .map((item) => item.error ?? "unknown"),
    published: Object.values(record.published).flat(),
  };
}
