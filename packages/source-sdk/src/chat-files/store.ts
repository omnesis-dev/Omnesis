// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What became of each file sent in a chat, kept per chat-day.
 *
 * A chat is read afresh whenever it changes, and a day is rendered whole each
 * time, so without this every new message would download and read the day's
 * files again. A record holds a voice note's transcript or a file's
 * text, or when to try it again, and which attachment documents the day has.
 *
 * One file per chat-day in the account's own directory, encrypted with the
 * install's root key when it has one. Losing it costs downloads: the same
 * files are read again into the same ids, except any the chat service no longer has.
 */

import { createHash } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  createLogger,
  isSecretFileUnreadableNow,
  readSecretJsonFile,
  writeSecretTextFile,
} from "@omnesis/core";
import type { ExtractionResult, Logger } from "@omnesis/core";

const MEDIA_DIR = "media";

/** Voice notes and other files are paced apart, so photos never hold back a transcript. */
export type ChatFileLane = "voice" | "file";

/**
 * - `pending`     — not read yet, or waiting for its next attempt.
 * - `done`        — read; the result is kept.
 * - `empty`       — read, and it held no speech or no text.
 * - `unavailable` — it will not be tried again until a resync; `error` says why.
 */
export type ChatFileState = "pending" | "done" | "empty" | "unavailable";

const recordSchema = z.object({
  lane: z.enum(["voice", "file"]),
  state: z.enum(["pending", "done", "empty", "unavailable"]),
  attempts: z.number().int().nonnegative(),
  /** Downloads that failed; a file is given up on after a number of them. */
  failures: z.number().int().nonnegative().optional(),
  messageId: z.string(),
  /**
   * Which of the day's files with the same name, size and type this is. Kept,
   * so the file's document keeps its id when a twin comes or goes.
   */
  twin: z.object({ of: z.string(), seq: z.number().int().nonnegative() }).optional(),
  /** Epoch milliseconds before which a pending file is left alone. */
  nextAttempt: z.number().optional(),
  error: z.string().optional(),
  transcript: z.string().optional(),
  extraction: z.custom<ExtractionResult>((v) => typeof v === "object" && v !== null).optional(),
});
export type ChatFileRecord = z.infer<typeof recordSchema>;

const daySchema = z.object({
  v: z.literal(1),
  chatId: z.string(),
  day: z.string(),
  items: z.record(z.string(), recordSchema),
  /** The documents each attachment of the day has, by its first document's id. */
  published: z.record(z.string(), z.object({ messageId: z.string(), ids: z.array(z.string()) })),
  /**
   * Documents whose file was taken back. Named again on every render: a page
   * that never reached the gateway is then repeated by the next one.
   */
  retired: z.array(z.string()),
});
export type ChatFileDay = z.infer<typeof daySchema>;

/** What is kept in memory of every day, to find the next file due and to count. */
interface DaySummary {
  chatId: string;
  day: string;
  pending: Array<{ lane: ChatFileLane; nextAttempt: number; error?: string }>;
  voiceErrors: string[];
}

export interface ChatFileCounts {
  voicePending: number;
  /** Pending voice notes whose last attempt ended in each error. */
  pendingErrors: ReadonlyMap<string, number>;
  /** Voice notes given up on, by reason. */
  voiceErrors: ReadonlyMap<string, number>;
  filesPending: number;
}

export class ChatFileStore {
  private readonly summaries = new Map<string, DaySummary>();
  /** Every day, when nothing is written to disk. */
  private readonly memory = new Map<string, string>();
  private opening: Promise<void> | undefined;

  private readonly log: Logger;

  /**
   * `source` names the source in log lines. Without `disk` the records live as
   * long as the instance.
   */
  constructor(
    source: string,
    private readonly disk?: { stateDir: string; configDir: string },
  ) {
    this.log = createLogger(`source:${source}`).child("media");
  }

  /** Read what earlier runs left. Repeated calls share one read. */
  open(): Promise<void> {
    this.opening ??= this.load().catch((err: unknown) => {
      this.opening = undefined;
      throw err;
    });
    return this.opening;
  }

  /**
   * The day's record. Only a day the store holds a record of is read from
   * disk: a sync looks at every day of its history window, and most have no
   * files, so asking the disk for each would cost a file lookup per day (a
   * native helper process each on Windows) to learn nothing. What the store
   * holds is what opening found and what it wrote since, so it is the only
   * writer of its directory, as a source's one store is.
   */
  async read(chatId: string, day: string): Promise<ChatFileDay> {
    await this.open();
    const name = fileName(chatId, day);
    const found = this.summaries.has(name) ? await this.readFile(name) : undefined;
    return found ?? { v: 1, chatId, day, items: {}, published: {}, retired: [] };
  }

  async write(record: ChatFileDay): Promise<void> {
    const name = fileName(record.chatId, record.day);
    if (
      Object.keys(record.items).length === 0 &&
      Object.keys(record.published).length === 0 &&
      record.retired.length === 0
    ) {
      if (this.disk) await rm(join(this.disk.stateDir, MEDIA_DIR, name), { force: true });
      this.memory.delete(name);
      this.summaries.delete(name);
      return;
    }
    const text = JSON.stringify(record);
    if (this.disk) {
      await writeSecretTextFile(join(this.disk.stateDir, MEDIA_DIR, name), text, {
        configDir: this.disk.configDir,
      });
    } else {
      this.memory.set(name, text);
    }
    this.summaries.set(name, summarize(record));
  }

  /**
   * The chat and days to work on next: of the chat holding the most recent
   * day with a file due, its days from the newest back, until they hold
   * `limit` files. At least one day, however many files it holds. Only of
   * `chatId`, when given.
   */
  nextDue(
    now: number,
    limit: number,
    chatId?: string,
  ): { chatId: string; days: string[] } | undefined {
    const due = [...this.summaries.values()]
      .filter((s) => chatId === undefined || s.chatId === chatId)
      .map((s) => ({ ...s, count: s.pending.filter((p) => p.nextAttempt <= now).length }))
      .filter((s) => s.count > 0)
      .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
    const first = due[0];
    if (!first) return undefined;
    const days: string[] = [];
    let files = 0;
    for (const s of due) {
      if (s.chatId !== first.chatId) continue;
      if (days.length > 0 && files + s.count > limit) break;
      days.push(s.day);
      files += s.count;
    }
    return { chatId: first.chatId, days };
  }

  /**
   * The chat-days to work on next, newest first and of any chat, until they
   * hold `limit` files. At least one when any is due, however many files it
   * holds.
   */
  dueDays(now: number, limit: number): Array<{ chatId: string; day: string }> {
    const due = [...this.summaries.values()]
      .map(({ chatId, day, pending }) => ({
        chatId,
        day,
        count: pending.filter((p) => p.nextAttempt <= now).length,
      }))
      .filter((s) => s.count > 0)
      .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
    const days: Array<{ chatId: string; day: string }> = [];
    let files = 0;
    for (const { chatId, day, count } of due) {
      if (days.length > 0 && files + count > limit) break;
      days.push({ chatId, day });
      files += count;
    }
    return days;
  }

  counts(): ChatFileCounts {
    const pendingErrors = new Map<string, number>();
    const voiceErrors = new Map<string, number>();
    let voicePending = 0;
    let filesPending = 0;
    const add = (into: Map<string, number>, key: string) => into.set(key, (into.get(key) ?? 0) + 1);
    for (const s of this.summaries.values()) {
      for (const p of s.pending) {
        if (p.lane === "voice") voicePending++;
        else filesPending++;
        if (p.error) add(pendingErrors, p.error);
      }
      for (const error of s.voiceErrors) add(voiceErrors, error);
    }
    return { voicePending, pendingErrors, voiceErrors, filesPending };
  }

  /**
   * Have every file read again, as a resync asks. What was read before stays
   * until it is replaced, so a file that can no longer be fetched keeps its text.
   */
  async readAgain(): Promise<void> {
    await this.open();
    for (const { chatId, day } of [...this.summaries.values()]) {
      const record = await this.read(chatId, day);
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

  private async load(): Promise<void> {
    if (!this.disk) return;
    let names: string[];
    try {
      names = await readdir(join(this.disk.stateDir, MEDIA_DIR));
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

  private async readFile(name: string): Promise<ChatFileDay | undefined> {
    try {
      const raw = this.disk
        ? await readSecretJsonFile<unknown>(join(this.disk.stateDir, MEDIA_DIR, name), {
            configDir: this.disk.configDir,
          })
        : JSON.parse(this.memory.get(name) ?? "null");
      if (raw === null) return undefined;
      const parsed = daySchema.safeParse(raw);
      if (parsed.success) return parsed.data;
      this.log.warn(
        "A record of a chat-day's files is not readable by this build; reading them again",
      );
    } catch (err) {
      // A file that cannot be read now is not a damaged one: taking it for
      // absent would have the next write erase what it holds.
      if (isSecretFileUnreadableNow(err)) throw err;
      // The parser's message can quote the record, so it is not logged.
      this.log.warn("A record of a chat-day's files is damaged; reading them again");
    }
    return undefined;
  }
}

function fileName(chatId: string, day: string): string {
  return `${createHash("sha256").update(`${chatId}\n${day}`).digest("hex").slice(0, 40)}.json`;
}

function summarize(record: ChatFileDay): DaySummary {
  const items = Object.values(record.items);
  return {
    chatId: record.chatId,
    day: record.day,
    pending: items
      .filter((item) => item.state === "pending")
      .map((item) => ({
        lane: item.lane,
        nextAttempt: item.nextAttempt ?? 0,
        ...(item.error ? { error: item.error } : {}),
      })),
    voiceErrors: items
      .filter((item) => item.lane === "voice" && item.state === "unavailable")
      .map((item) => item.error ?? ""),
  };
}
