// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Turns the files Notion hosts for a page or a database row into attachment
 * documents of it.
 *
 * A file is downloaded once, and what it said is kept in the
 * {@link NotionFileStore}. One that cannot be had now is tried again on a
 * growing pause and never fails the page it is on. A run reads a limited
 * number of files; the rest wait, and later runs read their pages again for
 * a fresh address.
 */

import {
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  createLogger,
  describeMessagePicture,
  resolveEffectiveMimeType,
  shouldExtractAttachment,
  toErrorMessage,
} from "@omnesis/core";
import { readAttachmentWithPicture } from "@omnesis/source-sdk";
import { downloadNotionFile } from "./file-download.js";
import type {
  AttachmentExtractFn,
  AttachmentExtractionConfig,
  AttachmentInfo,
  ExtractionResult,
} from "@omnesis/core";
import type { SourcePictures, SyncOptions } from "@omnesis/source-sdk";
import type { DocumentInput, SyncIssue } from "@omnesis/types";
import type { NotionFile } from "./files.js";
import type { FileItem, NotionFileStore, PageFiles, WaitingPage } from "./file-store.js";

const log = createLogger("source:notion").child("files");

const MINUTE_MS = 60_000;
/** Files one run downloads at most. */
const FILES_PER_RUN = 200;
/** Time one run spends on files at most, so pages are never held back for long. */
const FILE_TIME_PER_RUN_MS = 15 * MINUTE_MS;
/** Longest one download may take. */
const DOWNLOAD_TIMEOUT_MS = 2 * MINUTE_MS;
/** The pause after each failed attempt; the last one repeats. */
const RETRY_BACKOFF_MS = [5, 15, 60, 6 * 60, 24 * 60].map((minutes) => minutes * MINUTE_MS);
/** Failed downloads after which a file is given up on until a resync: about a week. */
const MAX_DOWNLOAD_FAILURES = 12;
/** Downloads in a row that must time out before the rest are left for the next run. */
const TIMEOUTS_TO_HALT = 2;

const TOO_LARGE = "too-large";
const EXCLUDED = "excluded";
/** The file is served from an address that is not known to be Notion's. */
const REFUSED = "refused";
const NOT_DOWNLOADED = "not-downloaded";

/** The files a read of a page found on it. */
export interface PageFileListing {
  /** Notion's id of the page or row. */
  notionId: string;
  editedAt: string;
  files: readonly NotionFile[];
  /** Whether the whole page was read. A file missing from a partial read is kept. */
  complete: boolean;
}

/** What is left of a run's allowance for files. */
export interface FileBudget {
  remaining: number;
  /** Epoch milliseconds after which no download starts. */
  until: number;
  /** Downloads that timed out since the last one that did not. */
  timeouts: number;
}

export interface AttachedFiles {
  /** The page's document, saying what became of its files. */
  parent: DocumentInput;
  documents: DocumentInput[];
  /** Documents of files that are no longer on the page. */
  deletedExternalIds: string[];
}

export interface NotionFileReaderDeps {
  store: NotionFileStore;
  attachmentConfig: AttachmentExtractionConfig;
  /** Text, OCR and transcription; without it no file is read. */
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies. */
  pictures?: SourcePictures;
  now?: () => number;
}

export class NotionFileReader {
  private readonly now: () => number;
  private run: { id: string; budget: FileBudget } | undefined;
  private startingOver = false;

  constructor(private readonly deps: NotionFileReaderDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Whether files are read at all. */
  get active(): boolean {
    return this.deps.attachmentConfig.enabled && this.deps.extractAttachment !== undefined;
  }

  /** Read every file again from the next sync on. */
  startOver(): void {
    this.startingOver = true;
  }

  /** Get ready for a page of a sync, and say what its run may still read. */
  async begin(run: SyncOptions["run"]): Promise<FileBudget> {
    await this.deps.store.open();
    if (this.startingOver) {
      await this.deps.store.readAgain();
      this.startingOver = false;
    }
    if (run && this.run?.id === run.id) return this.run.budget;
    const budget = {
      remaining: FILES_PER_RUN,
      until: Math.min(
        this.now() + FILE_TIME_PER_RUN_MS,
        (run?.deadline ?? Infinity) - 2 * DOWNLOAD_TIMEOUT_MS,
      ),
      timeouts: 0,
    };
    this.run = run && { id: run.id, budget };
    return budget;
  }

  /** Whether the run may read another file. */
  hasRoom(budget: FileBudget): boolean {
    return budget.remaining > 0 && this.now() < budget.until;
  }

  /**
   * The ids a snapshot names for a page's files. Each listed file is named
   * whether or not it has a document: one this computer has no record of may
   * have been stored before the record was lost.
   */
  presentIds(parentId: string, files: readonly NotionFile[] = []): string[] {
    return [
      ...new Set([
        ...files.map((file) => documentId(parentId, file.key)),
        ...this.deps.store.published(parentId),
      ]),
    ];
  }

  /** The pages with a file to try now, in the order to take them. */
  waiting(): WaitingPage[] {
    return this.active ? this.deps.store.due(this.now()) : [];
  }

  /** A waiting page could not be read: its files wait for their next attempt. */
  async postpone(parentId: string): Promise<void> {
    const record = await this.deps.store.read(parentId);
    if (!record) return;
    for (const item of Object.values(record.items)) {
      if (this.isDue(item)) this.retryLater(item, "page not read");
    }
    await this.deps.store.write(record);
  }

  /** Forget the pages a complete inventory does not name. */
  retain(parentIds: readonly string[]): Promise<void> {
    return this.deps.store.retain(new Set(parentIds));
  }

  /**
   * The attachment documents of a page: one for every file whose text is
   * known, read now while the budget lasts, and one for every picture, video
   * or PDF the host keeps though it holds no text.
   */
  async attach(
    page: DocumentInput,
    listing: PageFileListing,
    budget: FileBudget,
    signal?: AbortSignal,
  ): Promise<AttachedFiles> {
    const { store } = this.deps;
    const parentId = page.externalId;
    const files = [...new Map(listing.files.map((file) => [file.key, file])).values()];
    const untouched = { parent: page, documents: [], deletedExternalIds: [] };
    if (!store.has(parentId) && (files.length === 0 || !this.active)) return untouched;

    const record: PageFiles = (await store.read(parentId)) ?? {
      v: 1,
      parentId,
      notionId: listing.notionId,
      editedAt: listing.editedAt,
      items: {},
      published: {},
    };
    let before = JSON.stringify(record);
    record.editedAt = listing.editedAt;
    const deletedExternalIds: string[] = [];
    const retire = (key: string) => {
      deletedExternalIds.push(...(record.published[key] ?? []));
      delete record.published[key];
    };

    const listed = new Set(files.map((file) => file.key));
    for (const key of new Set([...Object.keys(record.items), ...Object.keys(record.published)])) {
      if (listed.has(key)) continue;
      const item = record.items[key];
      if (listing.complete) {
        retire(key);
        delete record.items[key];
      } else if (item && this.isDue(item)) {
        this.retryLater(item, "page read in part");
      }
    }

    const infos: AttachmentInfo[] = [];
    const documents: DocumentInput[] = [];
    for (const file of this.active ? files : []) {
      const typeByName = resolveEffectiveMimeType(file.name, "");
      const stored = record.items[file.key];
      const known = stored?.version === file.version ? stored : undefined;
      // What was read while its type was still read stays.
      const wasRead = known?.extraction !== undefined || known?.described === true;
      if (typeByName && !this.reads(typeByName) && !wasRead) {
        delete record.items[file.key];
        retire(file.key);
        infos.push({
          filename: file.name,
          mimeType: typeByName,
          size: null,
          extracted: false,
          reason: "type-excluded",
        });
        continue;
      }
      const item =
        known ??
        (record.items[file.key] = { version: file.version, state: "pending", attempts: 0 });
      if (this.isDue(item) && this.hasRoom(budget)) {
        budget.remaining--;
        await this.readOne(file, item, documentId(parentId, file.key), budget, signal);
        // Kept at once: a run cut off later does not repeat it.
        await store.write(record);
        before = JSON.stringify(record);
      }
      const made = fileDocuments(page, file, item);
      if (made.length > 0) {
        documents.push(...made);
        record.published[file.key] = made.map((document) => document.externalId);
      } else if (item.state !== "pending") {
        // What the file held before was replaced by one that has nothing to show.
        retire(file.key);
      }
      infos.push(infoOf(file, item, made.length > 0));
    }

    if (JSON.stringify(record) !== before) await store.write(record);
    const parent =
      infos.length === 0
        ? page
        : {
            ...page,
            metadata: {
              ...page.metadata,
              extra: { ...page.metadata.extra, attachments: infos },
            },
          };
    return { parent, documents, deletedExternalIds };
  }

  /** What the owner should know about the files that were not read. */
  issues(): SyncIssue[] {
    const { pending, errors } = this.deps.store.counts();
    if (pending > 0) log.info(`${pending} files wait to be read`);
    const issues: SyncIssue[] = [];
    const refused = errors.get(REFUSED) ?? 0;
    if (refused > 0) {
      issues.push({
        code: "notion-file-address-unknown",
        scope: "item",
        kind: "unknown",
        count: refused,
        message: `${refused} ${refused === 1 ? "file was" : "files were"} not downloaded: Notion serves ${refused === 1 ? "it" : "them"} from an address Omnesis does not know as Notion's`,
        remediation: {
          summary: "Omnesis downloads files only from addresses it knows belong to Notion",
          steps: [
            "Update Omnesis: a newer version may know the address.",
            "If it is up to date, report the address named in the collector's log.",
          ],
          restartRequired: false,
        },
      });
    }
    const lost = errors.get(NOT_DOWNLOADED) ?? 0;
    if (lost > 0) {
      issues.push({
        code: "notion-file-not-downloaded",
        scope: "item",
        kind: "unknown",
        count: lost,
        message: `${lost} ${lost === 1 ? "file" : "files"} could not be downloaded from Notion after repeated attempts`,
        remediation: {
          summary: "Omnesis stopped trying to download these files",
          steps: [
            "Check that the files still open in Notion.",
            "Resync the source to try them again.",
          ],
          restartRequired: false,
        },
      });
    }
    return issues;
  }

  private reads(mimeType: string): boolean {
    return shouldExtractAttachment(mimeType, 0, this.deps.attachmentConfig).extract;
  }

  private isDue(item: FileItem): boolean {
    return item.state === "pending" && (item.nextAttempt ?? 0) <= this.now();
  }

  private async readOne(
    file: NotionFile,
    item: FileItem,
    externalId: string,
    budget: FileBudget,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const { maxSizeBytes, maxTextLength } = this.deps.attachmentConfig;
    const got = await downloadNotionFile(
      file.url,
      {
        maxBytes: maxSizeBytes,
        timeoutMs: DOWNLOAD_TIMEOUT_MS,
        accept: (servedType) => {
          const served = resolveEffectiveMimeType(file.name, servedType);
          // A type under a name nothing here reads (`audio/mp3`) gives way to
          // the one the file's name stands for.
          const mimeType = this.reads(served)
            ? served
            : resolveEffectiveMimeType(file.name, "") || served;
          return { mimeType, read: this.reads(mimeType) };
        },
      },
      signal,
    );
    if (got.kind !== "timed-out") budget.timeouts = 0;
    switch (got.kind) {
      case "data":
        break;
      case "excluded":
        item.mimeType = got.mimeType;
        giveUp(item, EXCLUDED);
        return;
      case "too-large":
        giveUp(item, TOO_LARGE);
        return;
      case "refused":
        log.warn(`A file is not at a known Notion address: ${URL.parse(file.url)?.host ?? "none"}`);
        this.retryLater(item, REFUSED);
        return;
      case "slow-down":
        budget.remaining = 0;
        this.retryLater(item, "rate limited", got.retryAfterMs);
        return;
      case "timed-out":
        // One file may hang on its own. Several in a row mean the network is
        // slow now, and every other file would wait as long.
        if (++budget.timeouts >= TIMEOUTS_TO_HALT) budget.remaining = 0;
        this.downloadFailed(item, "timed out");
        return;
      case "failed":
        this.downloadFailed(item, got.error);
        return;
    }
    delete item.failures;
    item.mimeType = got.mimeType;
    item.size = got.data.byteLength;
    try {
      const { result, describe } = await readAttachmentWithPicture(
        { extractAttachment: this.deps.extractAttachment!, pictures: this.deps.pictures },
        { externalId, data: got.data, mimeType: got.mimeType, maxTextLength },
      );
      item.described = describe;
      this.keepReading(item, result);
    } catch (err) {
      if (signal?.aborted) throw err;
      log.warn(`A file was not read: ${toErrorMessage(err)}`);
      this.retryLater(item, "extraction failed");
    }
  }

  /** Record one reading, unless the file was read better before. */
  private keepReading(item: FileItem, result: ExtractionResult | null): void {
    if (!result) {
      // Nothing here can read it yet, as with no OCR model assigned.
      this.retryLater(item, "no extractor");
      return;
    }
    const incomplete = result.extra?.ocrIncomplete === true;
    const keptWhole = item.extraction && item.extraction.extra?.ocrIncomplete !== true;
    if (item.extraction && (result.noText || (incomplete && keptWhole))) {
      finish(item, "done");
    } else if (result.noText) {
      finish(item, "empty");
    } else {
      item.extraction = result;
      // Scanned pages that wait for OCR are read again later.
      if (incomplete) this.retryLater(item, "incomplete");
      else finish(item, "done");
    }
  }

  private downloadFailed(item: FileItem, error: string): void {
    item.failures = (item.failures ?? 0) + 1;
    if (item.failures >= MAX_DOWNLOAD_FAILURES) giveUp(item, NOT_DOWNLOADED);
    else this.retryLater(item, error);
  }

  private retryLater(item: FileItem, error: string, waitMs = 0): void {
    const step = RETRY_BACKOFF_MS[Math.min(item.attempts, RETRY_BACKOFF_MS.length - 1)]!;
    item.attempts++;
    item.nextAttempt = this.now() + Math.max(step, waitMs);
    item.error = error;
  }
}

/** What was read from the file before, if anything, stands. */
function giveUp(item: FileItem, error: string): void {
  if (item.extraction) finish(item, "done");
  else finish(item, "unavailable", error);
}

function finish(item: FileItem, state: Exclude<FileItem["state"], "pending">, error?: string) {
  item.state = state;
  delete item.nextAttempt;
  if (error) item.error = error;
  else delete item.error;
}

/** A file's document is named after the block or property holding it, whatever file that is. */
function documentId(parentId: string, key: string): string {
  return attachmentDocumentIds(parentId, key)[0]!;
}

function typeOf(file: NotionFile, item: FileItem): string {
  return item.mimeType ?? (resolveEffectiveMimeType(file.name, "") || "application/octet-stream");
}

function fileDocuments(page: DocumentInput, file: NotionFile, item: FileItem): DocumentInput[] {
  const meta = {
    mimeType: typeOf(file, item),
    sizeBytes: item.size ?? null,
    ...(file.addedAt ? { occurredAt: file.addedAt } : {}),
  };
  let documents: DocumentInput[] = [];
  if (item.extraction) {
    documents = buildAttachmentDocuments(page, file.name, item.extraction, meta);
  } else if (item.described) {
    const line = describeMessagePicture(
      { ...page, sourceCreatedAt: file.addedAt ?? page.sourceCreatedAt },
      meta.mimeType,
    );
    const description = file.caption ? `${line}: ${file.caption}` : line;
    documents = [buildMediaAttachmentDocument(page, file.name, { ...meta, description })];
  }
  const ids = attachmentDocumentIds(page.externalId, file.key, documents.length);
  return documents.map((document, index) => ({
    ...document,
    externalId: ids[index]!,
    ...(document.continuation ? { continuation: { ...document.continuation, of: ids[0]! } } : {}),
  }));
}

function infoOf(file: NotionFile, item: FileItem, hasDocument: boolean): AttachmentInfo {
  const info = {
    filename: file.name,
    mimeType: typeOf(file, item),
    size: item.size ?? null,
    ...(hasDocument ? { attachmentId: file.key } : {}),
  };
  if (item.extraction && item.extraction.extra?.ocrIncomplete !== true) {
    return { ...info, extracted: true };
  }
  return { ...info, extracted: false, reason: missingReason(item) };
}

function missingReason(item: FileItem): AttachmentInfo["reason"] {
  if (item.state === "empty") return "no-text";
  if (item.error === TOO_LARGE) return "too-large";
  if (item.error === EXCLUDED) return "type-excluded";
  if (item.state === "unavailable") return "unavailable";
  return item.size === undefined ? "download-failed" : "extraction-failed";
}
