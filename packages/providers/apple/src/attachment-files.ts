// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Reads the files attached to notes and reminders.
 *
 * Both apps keep their files beside their database, and iCloud brings each
 * file down on its own: a file can appear, or be replaced, without its note or
 * reminder changing. So every pass compares all the attachments the database
 * names with what earlier passes read, and reads what is new or different, a
 * bounded number at a time.
 */

import { createReadStream } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  computeContentHash,
  createLogger,
  describeMessagePicture,
  isPictureMimeType,
  isStillMimeType,
  shouldExtractAttachment,
  toErrorMessage,
  type AttachmentExtractFn,
  type AttachmentExtractionConfig,
  type ExtractionResult,
} from "@omnesis/core";
import {
  readAttachmentWithPicture,
  readBoundedStreamBytes,
  type SourcePictures,
} from "@omnesis/source-sdk";
import { containsCanonicalPath } from "@omnesis/source-sdk/node-path-boundary";
import {
  SyncError,
  isTransientSyncError,
  type DocumentInput,
  type SyncIssue,
} from "@omnesis/types";
import { fullDiskAccessDenial, isPermissionError } from "./db-helpers/internal.js";

const log = createLogger("apple:attachments");

/** The most attachments read in one sync, so a large library fills in over several. */
export const MAX_ATTACHMENTS_PER_SYNC = 50;
/** A sync takes up no further attachment once it has spent this long on them, or read this much text. */
const PASS_TIME_BUDGET_MS = 2 * 60_000;
const PASS_TEXT_BUDGET_CHARS = 8 * 1024 * 1024;

/** How long a file that could not be read waits before the next try; doubled each time. */
const FIRST_RETRY_MS = 60 * 60_000;
const LONGEST_RETRY_MS = 7 * 24 * 60 * 60_000;

/** One place a file may be, relative to the app's container, and the type it has there. */
export interface FileLocation {
  path: string;
  mimeType: string;
}

/** One attachment as the app's database describes it. */
export interface AppleAttachment {
  /** External id of the note or reminder that holds it. */
  parentId: string;
  /** Apple's own id for it, the same on every device of the account. */
  id: string;
  name: string;
  /** The places each of its files may be, the preferred one first. A recording can have several files. */
  files: FileLocation[][];
  /** True when macOS refused to list the folder its files would be in. */
  denied?: boolean;
  /** False for one whose note or reminder is older than the source reads. */
  eligible: boolean;
  /** The transcript the app stored with a recording. */
  transcript?: { bytes: number; read: () => string | null };
}

/** What an earlier pass did with one attachment. */
interface AttachmentRecord {
  /** Identifies the file, and its transcript, as they were then. */
  state: string;
  /** Whether a document was made for it. */
  document?: true;
  /** Present after a read that failed. */
  failures?: number;
  retryAt?: number;
}

/** By parent external id, then attachment id. */
export type AttachmentLedger = Record<string, Record<string, AttachmentRecord>>;

export function isAttachmentLedger(value: unknown): value is AttachmentLedger {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every(
    (records: unknown) =>
      !!records &&
      typeof records === "object" &&
      Object.values(records).every(
        (record: unknown) =>
          !!record &&
          typeof record === "object" &&
          typeof (record as AttachmentRecord).state === "string",
      ),
  );
}

/** What the host lends for reading attachments; absent altogether when they are not read. */
export interface AttachmentReading {
  config: AttachmentExtractionConfig;
  extractAttachment: AttachmentExtractFn;
  pictures?: SourcePictures;
  now?: () => number;
}

/** The reading to use, or undefined when the settings or the host leave attachments alone. */
export function attachmentReading(
  config: AttachmentExtractionConfig,
  host: { extractAttachment?: AttachmentExtractFn; pictures?: SourcePictures } | undefined,
): AttachmentReading | undefined {
  if (!config.enabled || !host?.extractAttachment) return undefined;
  return { config, extractAttachment: host.extractAttachment, pictures: host.pictures };
}

/** External id of an attachment's document. */
export function attachmentExternalId(parentId: string, id: string): string {
  return attachmentDocumentIds(parentId, id)[0]!;
}

/**
 * Whether a value from the database may be used as one component of a path or
 * an external id.
 */
export function isPlainName(value: string | null | undefined): value is string {
  return !!value && value.length <= 255 && value !== "." && value !== ".." && !/[/\0]/.test(value);
}

/** A folder's entries, none when it is not there. */
export async function listFolder(dir: string): Promise<{ names: string[]; denied: boolean }> {
  try {
    return { names: await readdir(dir), denied: false };
  } catch (err) {
    return { names: [], denied: isPermissionError(err) };
  }
}

interface FoundFile {
  path: string;
  mimeType: string;
  size: number;
  modifiedMs: number;
}

interface DueAttachment {
  attachment: AppleAttachment;
  /** All of its files, or none when they are not all here or may not be read. */
  files: FoundFile[];
  state: string;
  previous?: AttachmentRecord;
}

/**
 * Find one file. Null when it is not on this Mac, which is the ordinary case
 * of a file iCloud has not downloaded. Every location is resolved and must
 * stay inside `root`, whatever the database or a link says.
 */
async function findFile(root: string, locations: FileLocation[]): Promise<FoundFile | null> {
  for (const { path, mimeType } of locations) {
    try {
      const resolved = await realpath(join(root, path));
      if (!containsCanonicalPath(root, resolved)) continue;
      const found = await stat(resolved);
      if (!found.isFile() || found.size === 0) continue;
      return { path: resolved, mimeType, size: found.size, modifiedMs: found.mtimeMs };
    } catch (err) {
      if (isPermissionError(err)) throw err;
    }
  }
  return null;
}

interface AttachmentPass {
  /** The attachments' documents, each after its parent unless the page already holds that. */
  documents: DocumentInput[];
  deletedExternalIds: string[];
  ledger: AttachmentLedger;
  issues: SyncIssue[];
}

interface AttachmentPassInput {
  /** The app's container; nothing outside it is read. */
  containerDir: string;
  /** Every attachment the database names, in the order they should be read. */
  attachments: readonly AppleAttachment[];
  ledger: AttachmentLedger | undefined;
  /** The notes or reminders that exist now. */
  liveParents: () => ReadonlySet<string>;
  /** The documents the page already carries. */
  page: readonly DocumentInput[];
  loadParents: (ids: string[]) => DocumentInput[];
  signal?: AbortSignal;
}

/**
 * Read the attachments that are new or changed since the ledger was written.
 *
 * An attachment that left the database takes its document with it while its
 * parent is still there; a parent that went takes its own. A file missing from
 * this Mac says nothing about the attachment, so it deletes nothing.
 */
export async function readAppleAttachments(
  reading: AttachmentReading,
  input: AttachmentPassInput,
): Promise<AttachmentPass> {
  const now = reading.now ?? Date.now;
  const { signal, page } = input;
  const { records, deletedExternalIds } = currentRecords(input);
  const { due, ...looked } = await findDue(reading, input, records, now());
  let denied = looked.denied;

  const chosen = due.slice(0, MAX_ATTACHMENTS_PER_SYNC);
  const parents = new Map(page.map((doc) => [doc.externalId, doc]));
  const emitted = new Set(parents.keys());
  const absent = new Set(chosen.map((d) => d.attachment.parentId).filter((id) => !parents.has(id)));
  if (absent.size > 0) {
    for (const doc of input.loadParents([...absent])) parents.set(doc.externalId, doc);
  }

  const documents: DocumentInput[] = [];
  const issues: SyncIssue[] = [];
  const startedAt = now();
  let textChars = 0;
  let taken = 0;
  for (const item of chosen) {
    signal?.throwIfAborted();
    if (now() - startedAt > PASS_TIME_BUDGET_MS || textChars > PASS_TEXT_BUDGET_CHARS) break;
    const { parentId, id } = item.attachment;
    const parent = parents.get(parentId);
    if (!parent) continue;
    let outcome: ReadOutcome;
    try {
      outcome = await readAttachment(reading, parent, item, signal);
    } catch (err) {
      signal?.throwIfAborted();
      if (err instanceof SyncError || isTransientSyncError(err)) {
        // The extractor is out of reach, so the rest would meet the same.
        log.warn(`Reading attachments stopped: ${toErrorMessage(err)}`);
        issues.push(extractorUnavailable(due.length - taken));
        break;
      }
      if (isPermissionError(err)) {
        denied++;
        continue;
      }
      log.warn(`An attachment could not be read: ${toErrorMessage(err)}`);
      outcome = { documents: [], settled: false };
    }
    taken++;
    if (!emitted.has(parentId)) {
      emitted.add(parentId);
      documents.push(parent);
    }
    documents.push(...outcome.documents);
    for (const doc of outcome.documents) textChars += doc.content.length;
    const stored = outcome.documents.length > 0 || item.previous?.document === true;
    recordsOf(records, parentId).set(id, {
      state: item.state,
      ...(stored ? { document: true } : {}),
      ...(outcome.settled ? {} : nextTry(item, now())),
    });
  }

  if (denied > 0) issues.push(accessDenied(denied));
  if (due.length > taken) log.info(`${due.length - taken} attachments wait for a later sync`);
  const ledger: AttachmentLedger = {};
  for (const [parentId, byId] of records) {
    if (byId.size > 0) ledger[parentId] = Object.fromEntries(byId);
  }
  return { documents, deletedExternalIds, ledger, issues };
}

type Records = Map<string, Map<string, AttachmentRecord>>;

function recordsOf(records: Records, parentId: string): Map<string, AttachmentRecord> {
  let byId = records.get(parentId);
  if (!byId) records.set(parentId, (byId = new Map()));
  return byId;
}

/** The ledger without the attachments the database no longer names, and what their going deletes. */
function currentRecords(input: AttachmentPassInput): {
  records: Records;
  deletedExternalIds: string[];
} {
  const named = new Set(input.attachments.map((a) => attachmentExternalId(a.parentId, a.id)));
  const records: Records = new Map();
  const deletedExternalIds: string[] = [];
  let live: ReadonlySet<string> | undefined;
  for (const [parentId, byId] of Object.entries(input.ledger ?? {})) {
    for (const [id, record] of Object.entries(byId)) {
      const externalId = attachmentExternalId(parentId, id);
      if (named.has(externalId)) {
        recordsOf(records, parentId).set(id, record);
      } else if (record.document) {
        live ??= input.liveParents();
        if (live.has(parentId)) deletedExternalIds.push(externalId);
      }
    }
  }
  return { records, deletedExternalIds };
}

/** The attachments to read now: those never read first, then changed ones and retries. */
async function findDue(
  reading: AttachmentReading,
  input: AttachmentPassInput,
  records: Records,
  now: number,
): Promise<{ due: DueAttachment[]; denied: number }> {
  const fresh: DueAttachment[] = [];
  const again: DueAttachment[] = [];
  let denied = 0;
  let root: string;
  try {
    root = await realpath(input.containerDir);
  } catch (err) {
    return { due: [], denied: isPermissionError(err) ? input.attachments.length : 0 };
  }
  for (const attachment of input.attachments) {
    if (!attachment.eligible) continue;
    if (attachment.denied) {
      denied++;
      continue;
    }
    input.signal?.throwIfAborted();
    const previous = records.get(attachment.parentId)?.get(attachment.id);
    try {
      const files = readableFiles(reading.config, await findFiles(root, attachment.files));
      if (files.length === 0 && !attachment.transcript) continue;
      const state = stateOf(attachment, files);
      if (previous?.state === state && !retryDue(previous, now)) continue;
      for (const file of files) await (await open(file.path, "r")).close();
      (previous ? again : fresh).push({ attachment, files, state, previous });
    } catch (err) {
      if (isPermissionError(err)) denied++;
      else log.debug(`An attachment could not be looked at: ${toErrorMessage(err)}`);
    }
  }
  return { due: [...fresh, ...again], denied };
}

/** All the files of an attachment, or none while one is missing. */
async function findFiles(root: string, files: FileLocation[][]): Promise<FoundFile[]> {
  const found: FoundFile[] = [];
  for (const locations of files) {
    const file = await findFile(root, locations);
    if (!file) return [];
    found.push(file);
  }
  return found;
}

/**
 * The files, or none when the source's settings leave one out. That is judged
 * on every sync rather than recorded, so a changed setting takes effect.
 */
function readableFiles(config: AttachmentExtractionConfig, files: FoundFile[]): FoundFile[] {
  return files.every((file) => shouldExtractAttachment(file.mimeType, file.size, config).extract)
    ? files
    : [];
}

function stateOf(attachment: AppleAttachment, files: FoundFile[]): string {
  const facts = [
    attachment.name,
    attachment.transcript?.bytes ?? 0,
    ...files.map((file) => [file.path, file.size, file.modifiedMs]),
  ];
  return computeContentHash(JSON.stringify(facts)).slice(0, 16);
}

function retryDue(record: AttachmentRecord, now: number): boolean {
  if (record.retryAt === undefined) return false;
  // A time further off than any pause comes from a clock that was wrong.
  return now >= record.retryAt || record.retryAt - now > LONGEST_RETRY_MS;
}

function nextTry(item: DueAttachment, now: number): Pick<AttachmentRecord, "failures" | "retryAt"> {
  const earlier = item.previous?.state === item.state ? (item.previous.failures ?? 0) : 0;
  const pause = Math.min(FIRST_RETRY_MS * 2 ** Math.min(earlier, 20), LONGEST_RETRY_MS);
  return { failures: earlier + 1, retryAt: now + pause };
}

interface ReadOutcome {
  documents: DocumentInput[];
  /** False when a later try may read more. */
  settled: boolean;
}

async function readAttachment(
  reading: AttachmentReading,
  parent: DocumentInput,
  { attachment, files, previous }: DueAttachment,
  signal: AbortSignal | undefined,
): Promise<ReadOutcome> {
  const mimeType = files[0]?.mimeType ?? attachment.files[0]?.[0]?.mimeType ?? "audio/x-m4a";
  const meta = {
    attachmentId: attachment.id,
    mimeType,
    sizeBytes: files.length > 0 ? files.reduce((sum, file) => sum + file.size, 0) : null,
  };
  const transcript = attachment.transcript?.read();
  if (transcript) {
    const text = transcript.slice(0, reading.config.maxTextLength);
    const result = { text, truncated: text.length < transcript.length };
    return {
      documents: buildAttachmentDocuments(parent, attachment.name, result, meta),
      settled: true,
    };
  }
  // A recording Notes has not transcribed, whose file is not here either.
  if (files.length === 0) return { documents: [], settled: true };

  const { result, describe } = await extractFiles(reading, parent, attachment, files, signal);
  if (result && !result.noText) {
    return {
      documents: buildAttachmentDocuments(parent, attachment.name, result, meta),
      settled: true,
    };
  }
  // A file whose new version holds no text must not keep the old version's.
  const replaces = result !== null && previous?.document === true;
  if (!describe && !replaces) return { documents: [], settled: result !== null };
  const description =
    isPictureMimeType(mimeType) || isStillMimeType(mimeType)
      ? describeMessagePicture(parent, mimeType)
      : `File attached to "${parent.title}"`;
  return {
    documents: [buildMediaAttachmentDocument(parent, attachment.name, { ...meta, description })],
    settled: result !== null,
  };
}

/** The text of an attachment's files, one after the other; null when one of them could not be read. */
async function extractFiles(
  reading: AttachmentReading,
  parent: DocumentInput,
  attachment: AppleAttachment,
  files: FoundFile[],
  signal: AbortSignal | undefined,
): Promise<{ result: ExtractionResult | null; describe: boolean }> {
  const results: ExtractionResult[] = [];
  for (const { path, mimeType } of files) {
    signal?.throwIfAborted();
    const data = await readBoundedStreamBytes(
      createReadStream(path, { signal }),
      reading.config.maxSizeBytes,
    );
    // It grew past the limit since it was measured.
    if (!data) return { result: null, describe: false };
    const read = await readAttachmentWithPicture(reading, {
      externalId: attachmentExternalId(parent.externalId, attachment.id),
      data,
      mimeType,
      maxTextLength: reading.config.maxTextLength,
    });
    if (files.length === 1) return read;
    if (!read.result) return { result: null, describe: false };
    results.push(read.result);
  }
  const text = results.flatMap((r) => (r.noText ? [] : [r.text])).join("\n\n");
  return {
    result: {
      text,
      truncated: results.some((r) => r.truncated),
      ...(text === "" ? { noText: true } : {}),
    },
    describe: false,
  };
}

function accessDenied(count: number): SyncIssue {
  const { hint, remediation } = fullDiskAccessDenial();
  return {
    code: "attachments-unreadable",
    scope: "item",
    kind: "permission",
    count,
    message: `macOS refused to let the collector read ${count} attachment${count === 1 ? "" : "s"}. ${hint}`,
    remediation,
  };
}

function extractorUnavailable(count: number): SyncIssue {
  return {
    code: "attachment-extraction-unavailable",
    scope: "item",
    kind: "transient",
    count,
    message: `Attachments could not be read just now; the next sync tries again.`,
  };
}
