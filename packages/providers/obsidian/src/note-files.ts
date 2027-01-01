// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files a note embeds, as attachment documents of that note.
 *
 * What became of each is kept beside the note in the cursor, so an unchanged
 * file is not read again when its note is edited, and a changed one is read
 * though its note was not. A file that cannot be read now is tried again on a
 * growing pause and never fails the note.
 */

import { posix } from "node:path";
import {
  assignAttachmentSeqs,
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  createLogger,
  deriveAttachmentStableId,
  describeMessagePicture,
  shouldExtractAttachment,
  toErrorMessage,
  type AttachmentExtractFn,
  type AttachmentExtractionConfig,
  type AttachmentInfo,
} from "@omnesis/core";
import { readAttachmentWithPicture, type SourcePictures } from "@omnesis/source-sdk";
import { embeddedFileType } from "./embeds.js";
import { isRefusal, type ObservedFile, type VaultFile, type VaultFiles } from "./vault-files.js";
import type { DocumentInput, SyncIssue } from "@omnesis/types";
import type { ObsidianEmbeddedFile, ObsidianFileState } from "./types.js";

const log = createLogger("source:obsidian-notes").child("files");

const MINUTE_MS = 60_000;
/** The pause after each failed attempt; the last one repeats. */
const RETRY_BACKOFF_MS = [5, 15, 60, 6 * 60, 24 * 60].map((minutes) => minutes * MINUTE_MS);
/** The longest pause where only opening the file failed, which costs little to try. */
const MAX_OPEN_BACKOFF_MS = 60 * MINUTE_MS;
/** Files one page reads. Each page is saved, so a stopped sync repeats one page at most. */
const FILES_PER_PAGE = 25;
/** Extracted text after which a page reads no further file, in characters. */
const PAGE_TEXT_CHARS = 32 * 1024 * 1024;

/** What one page may still read. */
export interface FileBudget {
  files: number;
  chars: number;
}

export const fileBudget = (): FileBudget => ({ files: FILES_PER_PAGE, chars: PAGE_TEXT_CHARS });
export const noFileBudget = (): FileBudget => ({ files: 0, chars: 0 });
export const isSpent = (budget: FileBudget): boolean => budget.files <= 0 || budget.chars <= 0;

interface NoteFilesDeps {
  attachmentConfig: AttachmentExtractionConfig;
  extractAttachment: AttachmentExtractFn;
  pictures?: SourcePictures;
  now: () => number;
  /** The link that opens a vault file in Obsidian. */
  fileUrl: (path: string) => string;
}

/** A file of a note, as recorded and as it is in the vault. */
export interface NoteFile {
  record: ObsidianEmbeddedFile;
  file: VaultFile;
  observed: ObservedFile;
}

function identityOf({ path, version }: ObsidianEmbeddedFile) {
  return {
    filename: posix.basename(path),
    sizeBytes: version?.size ?? null,
    mimeType: embeddedFileType(path) ?? "",
  };
}

function attachmentIdOf(record: ObsidianEmbeddedFile): string {
  const { filename, sizeBytes, mimeType } = identityOf(record);
  return deriveAttachmentStableId(filename, sizeBytes, mimeType, record.seq);
}

/** Every document the gateway may hold for these files of a note. */
export function fileDocumentIds(
  noteId: string,
  files: readonly ObsidianEmbeddedFile[] | undefined,
): string[] {
  return (files ?? []).flatMap(({ held }) =>
    held ? attachmentDocumentIds(noteId, held.id, held.parts) : [],
  );
}

/** Every document the gateway may hold for a note: its own and its files'. */
export function noteDocumentIds(state: ObsidianFileState): string[] {
  return [state.stableId, ...fileDocumentIds(state.stableId, state.files)];
}

/** What a note's metadata says about its files. */
export function attachmentInfos(
  files: readonly ObsidianEmbeddedFile[] | undefined,
): AttachmentInfo[] {
  return (files ?? []).map((record) => {
    const { filename, sizeBytes, mimeType } = identityOf(record);
    return {
      filename,
      mimeType,
      size: sizeBytes,
      extracted: record.state === "done" && record.reason === undefined,
      ...(record.reason ? { reason: record.reason } : {}),
      ...(record.held ? { attachmentId: record.held.id } : {}),
    };
  });
}

/** What keeps some files from being read until the owner does something. */
export function unreadFileIssues(states: Iterable<ObsidianFileState>): SyncIssue[] {
  const waiting = { refused: new Set<string>(), "not-downloaded": new Set<string>() };
  for (const { files } of states) {
    for (const { path, error } of files ?? []) if (error) waiting[error].add(path);
  }
  const issues: SyncIssue[] = [];
  const refused = waiting.refused.size;
  if (refused > 0) {
    issues.push({
      scope: "item",
      kind: "permission",
      code: "obsidian-unopened-file",
      count: refused,
      message: `${refused} file${refused === 1 ? "" : "s"} embedded in notes could not be opened, so what ${refused === 1 ? "it holds" : "they hold"} now is not indexed.`,
      remediation: {
        summary: "Omnesis tries again by itself, at least once an hour while the source syncs.",
        steps: ["Allow the account the collector runs as to read the files in the vault."],
        restartRequired: false,
      },
    });
  }
  const away = waiting["not-downloaded"].size;
  if (away > 0) {
    issues.push({
      scope: "item",
      kind: "unknown",
      severity: "info",
      code: "obsidian-file-not-downloaded",
      count: away,
      message: `${away} file${away === 1 ? "" : "s"} embedded in notes ${away === 1 ? "is" : "are"} only in the cloud and not on this computer. ${away === 1 ? "It is" : "They are"} read once downloaded: have your sync service keep the vault on this computer.`,
    });
  }
  return issues;
}

function retryLater(
  record: ObsidianEmbeddedFile,
  now: number,
  error?: ObsidianEmbeddedFile["error"],
): void {
  const attempts = record.attempts ?? 0;
  const pause = RETRY_BACKOFF_MS[Math.min(attempts, RETRY_BACKOFF_MS.length - 1)]!;
  record.state = "pending";
  record.reason = error ? "download-failed" : "extraction-failed";
  record.attempts = attempts + 1;
  record.nextAttempt = now + (error ? Math.min(pause, MAX_OPEN_BACKOFF_MS) : pause);
  if (error) record.error = error;
  else delete record.error;
}

function settle(record: ObsidianEmbeddedFile, reason?: AttachmentInfo["reason"]): void {
  record.state = "done";
  if (reason) record.reason = reason;
  else delete record.reason;
  delete record.attempts;
  delete record.nextAttempt;
  delete record.error;
}

export class NoteFiles {
  constructor(private readonly deps: NoteFilesDeps) {}

  /**
   * The files a note's links mean now, each with what `prior` recorded for it
   * while it is the same version. Nothing is opened.
   */
  match(
    links: readonly string[],
    notePath: string,
    prior: readonly ObsidianEmbeddedFile[],
    vault: VaultFiles,
  ): NoteFile[] {
    const before = new Map(prior.map((record) => [record.path, record]));
    const found = new Map<string, NoteFile>();
    for (const link of links) {
      const file = vault.resolve(link, notePath);
      const observed = file && vault.observe(file);
      if (!file || !observed || found.has(file.path)) continue;
      const record = this.recordOf(file.path, observed, before.get(file.path));
      found.set(file.path, { record, file, observed });
    }
    const files = [...found.values()];
    // Two files alike in name, size and type are told apart by their place
    // among each other, so one of them leaving can change the other's id.
    const places = assignAttachmentSeqs(
      files.filter(({ record }) => record.version),
      ({ record }) => identityOf(record),
      ({ record }) => record.path,
    );
    for (const { item, seq } of places) {
      if (seq === (item.record.seq ?? 0)) continue;
      const { path, version, held } = item.record;
      item.record = this.admit({ path, version, state: "pending", ...(held ? { held } : {}) });
      if (seq > 0) item.record.seq = seq;
    }
    return files;
  }

  private recordOf(
    path: string,
    observed: ObservedFile,
    prior: ObsidianEmbeddedFile | undefined,
  ): ObsidianEmbeddedFile {
    if ("unread" in observed) {
      // What was read of it stands until it can be looked at again.
      if (prior?.version) return prior;
      return { path, state: "pending", reason: "download-failed", error: observed.unread };
    }
    const { mtime, size } = observed;
    if (prior?.version?.mtime === mtime && prior.version.size === size) {
      if (prior.state === "pending") return this.admit({ ...prior });
      const leftOut = prior.reason === "type-excluded" || prior.reason === "too-large";
      if (!leftOut || !this.allowed(prior).extract) return prior;
    }
    // The documents of the earlier version stand until this one was read.
    const held = prior?.held && { ...prior.held };
    if (held) delete held.partial;
    const seq = prior?.version?.size === size ? prior.seq : undefined;
    return this.admit({
      path,
      version: { mtime, size },
      state: "pending",
      ...(seq ? { seq } : {}),
      ...(held ? { held } : {}),
    });
  }

  private allowed(record: ObsidianEmbeddedFile) {
    const { mimeType, sizeBytes } = identityOf(record);
    return shouldExtractAttachment(mimeType, sizeBytes, this.deps.attachmentConfig);
  }

  /**
   * Settle a file the owner's settings leave out. What was read of this
   * version before they did stays; the text of an earlier one goes.
   */
  private admit(record: ObsidianEmbeddedFile): ObsidianEmbeddedFile {
    const { extract, reason } = this.allowed(record);
    if (!extract) {
      settle(record, reason);
      if (record.held?.id !== attachmentIdOf(record)) delete record.held;
    }
    return record;
  }

  isDue({ record, observed }: NoteFile): boolean {
    return (
      record.state === "pending" &&
      !("unread" in observed) &&
      (record.nextAttempt ?? 0) <= this.deps.now()
    );
  }

  /** Have the files that are due wait, as when their note would not open. */
  postpone(files: readonly NoteFile[]): void {
    for (const file of files) {
      if (!this.isDue(file)) continue;
      file.record = { ...file.record };
      retryLater(file.record, this.deps.now());
    }
  }

  /**
   * Read the files that are due while the budget lasts, recording what became
   * of each, and return the documents they made under `parent`.
   */
  async read(
    files: readonly NoteFile[],
    parent: DocumentInput,
    vault: VaultFiles,
    budget: FileBudget,
    signal: AbortSignal | undefined,
  ): Promise<DocumentInput[]> {
    const documents: DocumentInput[] = [];
    for (const file of files) {
      if (isSpent(budget)) break;
      if (!this.isDue(file)) continue;
      signal?.throwIfAborted();
      budget.files--;
      file.record = { ...file.record };
      try {
        const made = await this.readOne(file, parent, vault);
        for (const { content } of made) budget.chars -= content.length;
        documents.push(...made);
      } catch (error) {
        if (signal?.aborted) throw error;
        log.warn(`Could not read ${file.record.path}: ${toErrorMessage(error)}`);
        retryLater(file.record, this.deps.now(), isRefusal(error) ? "refused" : undefined);
      }
    }
    return documents;
  }

  private async readOne(
    { record, file, observed }: NoteFile,
    parent: DocumentInput,
    vault: VaultFiles,
  ): Promise<DocumentInput[]> {
    if ("unread" in observed) return [];
    if (await vault.isOnlineOnly(file)) {
      retryLater(record, this.deps.now(), "not-downloaded");
      return [];
    }
    const data = await vault.read(observed);
    const { filename, mimeType, sizeBytes } = identityOf(record);
    const id = attachmentIdOf(record);
    const { result, describe } = await readAttachmentWithPicture(this.deps, {
      externalId: attachmentDocumentIds(parent.externalId, id)[0]!,
      data,
      mimeType,
      maxTextLength: this.deps.attachmentConfig.maxTextLength,
    });
    if (result && !result.noText) {
      const documents = buildAttachmentDocuments(parent, filename, result, {
        mimeType,
        sizeBytes,
        seq: record.seq,
        sourceUrl: this.deps.fileUrl(record.path),
      });
      // Scanned pages that wait for OCR are read again later.
      const partial = result.extra?.ocrIncomplete === true;
      record.held = { id, parts: documents.length, ...(partial ? { partial } : {}) };
      if (partial) retryLater(record, this.deps.now());
      else settle(record);
      return documents;
    }
    const standing = record.held?.id === id ? record.held : undefined;
    if (!result) {
      retryLater(record, this.deps.now());
      // One described before stays so while its text still cannot be read.
      if (!describe && !standing?.described) return [];
    } else if (standing?.partial) {
      // The pages read before are all the text there is.
      settle(record);
      return [];
    } else {
      settle(record, "no-text");
      if (!describe) {
        delete record.held;
        return [];
      }
    }
    record.held = { id, parts: 1, described: true };
    return [this.description(record, parent)];
  }

  /** The documents of the files that hold no text, written again beside their note. */
  descriptions(files: readonly NoteFile[], parent: DocumentInput): DocumentInput[] {
    return files
      .filter(({ record }) => record.held?.described && record.held.id === attachmentIdOf(record))
      .map(({ record }) => this.description(record, parent));
  }

  private description(record: ObsidianEmbeddedFile, parent: DocumentInput): DocumentInput {
    const { filename, mimeType, sizeBytes } = identityOf(record);
    return buildMediaAttachmentDocument(parent, filename, {
      mimeType,
      sizeBytes,
      seq: record.seq,
      sourceUrl: this.deps.fileUrl(record.path),
      description: describeMessagePicture(parent, mimeType),
    });
  }
}
