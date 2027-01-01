// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files sent in a chat: voice notes become words in the conversation,
 * pictures and documents become attachment documents of their day.
 *
 * A source that renders a chat as one document a day says which files a day
 * holds and how to download each; everything after that is here. A file is
 * downloaded once, and what it said is kept in the {@link ChatFileStore}. One
 * that cannot be had now is tried again on a growing pause and never fails the
 * page it is on.
 */

import {
  AUDIO_TOO_LARGE,
  AUDIO_UNREADABLE,
  AudioRejectedError,
  MAX_TRANSCRIBE_AUDIO_BYTES,
  TRANSCRIBER_UNAVAILABLE,
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  computeContentHash,
  createLogger,
  deriveAttachmentStableId,
  formatAttachmentMarkers,
  isFileOfContent,
  isVideoMimeType,
  shouldExtractAttachment,
  toErrorMessage,
  transcriptionSyncIssues,
} from "@omnesis/core";
import { readAttachmentWithPicture, withDescribedPictures } from "../read-attachment.js";
import type {
  AttachmentExtractFn,
  AttachmentExtractionConfig,
  AttachmentInfo,
  AudioTranscribeFn,
  ExtractionResult,
  Logger,
  TranscriptionPlaceholderState,
} from "@omnesis/core";
import type { DocumentInput, SourceId, SyncIssue } from "@omnesis/types";
import type { SourcePictures } from "../source-host.js";
import type { ChatFileDay, ChatFileLane, ChatFileRecord, ChatFileStore } from "./store.js";

const MINUTE_MS = 60_000;
/** The pause after each failed attempt; the last one repeats. */
const RETRY_BACKOFF_MS = [5, 15, 60, 6 * 60, 24 * 60].map((minutes) => minutes * MINUTE_MS);
/** Failed downloads after which a file is given up on until a resync: about a week. */
const MAX_DOWNLOAD_FAILURES = 12;
/** Downloads in a row that must time out before the rest are left for the next cycle. */
const TIMEOUTS_TO_HALT = 2;

/** The chat service no longer has the file. */
const FILE_GONE = "gone";
/** The file is larger than Omnesis reads. */
const FILE_TOO_LARGE = AUDIO_TOO_LARGE;
/** The chat service answered that this sign-in may not read files. */
const FILE_REFUSED = "refused";
/** The owner's settings leave this kind of file out. */
const FILE_EXCLUDED = "excluded";

/** How a download ended. A failure concerns that file alone. */
export type ChatFileDownload =
  | { kind: "data"; data: Uint8Array }
  /** The service no longer has it. */
  | { kind: "gone" }
  | { kind: "too-large" }
  /** This sign-in may not read files. */
  | { kind: "refused" }
  | { kind: "slow-down"; retryAfterMs: number }
  | { kind: "timed-out" }
  | { kind: "failed"; error: string };

/** A file sent in a chat, as the source found it on this read. */
export interface ChatFile {
  /** Names the file among its day's, the same on every read. */
  key: string;
  messageId: string;
  /** `voice` for a recording to transcribe, `file` for anything else. */
  lane: ChatFileLane;
  filename: string;
  mimeType: string;
  /** Null when the service did not say. */
  size: number | null;
  /** Epoch milliseconds. */
  sentAt: number;
  /** Who speaks in a recording, when known. */
  speaker?: NonNullable<NonNullable<Parameters<AudioTranscribeFn>[2]>["context"]>["speaker"];
  /** Fetch the bytes. Throws only for a refused sign-in or a cancelled sync. */
  download(
    limits: { maxBytes: number; timeoutMs: number },
    signal?: AbortSignal,
  ): Promise<ChatFileDownload>;
  /** The line the file is found by when it holds no text; `parent` is its day's document. */
  describe(parent: DocumentInput): string;
}

/** The files of one day of a chat. */
export interface ChatDayFiles {
  chatId: string;
  /** UTC, `YYYY-MM-DD`. */
  day: string;
  files: readonly ChatFile[];
  /**
   * Whether this read says what became of a message. A file of such a message
   * that is not in `files` was taken back. A message this read says nothing
   * about keeps its files.
   */
  knows: (messageId: string) => boolean;
}

/** What a voice note says, or why it has no words. */
export type HeardVoice =
  | { transcript: string; placeholder?: undefined }
  | { transcript?: undefined; placeholder: TranscriptionPlaceholderState };

export interface ChatFileReaderDeps {
  /** The source's name in log lines. */
  source: string;
  store: ChatFileStore;
  sourceId: SourceId;
  attachmentConfig: AttachmentExtractionConfig;
  /** Speech-to-text; without it a voice note stays a placeholder. */
  transcribeAudio?: AudioTranscribeFn;
  /** Text and OCR; without it no attachment gets a document. */
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies. */
  pictures?: SourcePictures;
  now: () => number;
  /** Longest one download may take. */
  downloadTimeoutMs: number;
  /** What to report when the service does not let this sign-in read files. */
  refused(count: number): SyncIssue;
}

/** What one `sync()` call may still download, each lane on its own. */
export interface ChatFileBudget {
  remaining: Record<ChatFileLane, number>;
  /** Files attempted. */
  attempted: number;
  /** Downloads that timed out since the last one that did not. */
  timeouts: number;
  /** When the run is cut off, by the system clock. */
  deadline?: number;
  /** The service is slow, asked to slow down, or the run is ending: nothing more is downloaded. */
  halted: boolean;
}

export function chatFileBudget(filesPerLane: number, deadline?: number): ChatFileBudget {
  return {
    remaining: { voice: filesPerLane, file: filesPerLane },
    attempted: 0,
    timeouts: 0,
    halted: false,
    ...(deadline === undefined ? {} : { deadline }),
  };
}

export class ChatFileReader {
  private readonly log: Logger;

  constructor(private readonly deps: ChatFileReaderDeps) {
    this.log = createLogger(`source:${deps.source}`).child("media");
  }

  /** Whether anything here can be read with what the host offers. */
  get active(): boolean {
    return this.deps.transcribeAudio !== undefined || this.readsFiles;
  }

  private get readsFiles(): boolean {
    return this.deps.attachmentConfig.enabled && this.deps.extractAttachment !== undefined;
  }

  /**
   * Have the day's files read in their turn, without reading any now. For days
   * that were indexed before their files were.
   */
  async note(day: ChatDayFiles): Promise<void> {
    if (!this.active || day.files.length === 0) return;
    const record = await this.deps.store.read(day.chatId, day.day);
    const before = JSON.stringify(record);
    for (const file of day.files) if (this.reads(file)) enrol(record, file);
    if (JSON.stringify(record) !== before) await this.deps.store.write(record);
  }

  private reads(file: ChatFile): boolean {
    if (file.lane === "voice") return this.deps.transcribeAudio !== undefined;
    return (
      this.readsFiles &&
      shouldExtractAttachment(file.mimeType, file.size ?? 0, this.deps.attachmentConfig).extract
    );
  }

  /**
   * What the day's voice notes say, by file key, or the reason one has no
   * words. Transcribes the ones that are due while the budget lasts.
   */
  async transcribe(
    day: ChatDayFiles,
    budget: ChatFileBudget,
    signal: AbortSignal | undefined,
  ): Promise<Map<string, HeardVoice>> {
    const heard = new Map<string, HeardVoice>();
    if (!this.deps.transcribeAudio) return heard;
    const record = await this.deps.store.read(day.chatId, day.day);
    let before = JSON.stringify(record);
    for (const file of day.files) {
      if (file.lane !== "voice") continue;
      const item = enrol(record, file);
      if (this.due(item, budget)) {
        await this.transcribeOne(day.chatId, file, item, budget, signal);
        // Kept at once: a run cut off later in the day does not repeat it.
        await this.deps.store.write(record);
        before = JSON.stringify(record);
      }
      heard.set(
        file.key,
        item.transcript ? { transcript: item.transcript } : { placeholder: placeholderOf(item) },
      );
    }
    dropTakenBack(record, day, "voice");
    if (JSON.stringify(record) !== before) await this.deps.store.write(record);
    return heard;
  }

  /**
   * The attachment documents of a day whose first document is `parent`: one
   * for every file whose text is known, read now while the budget lasts, and
   * one for every picture, video or PDF the host keeps though it holds no text. Adds the
   * attachment markers and `extra.attachments` to `parent`.
   *
   * `retired` names the documents of files that were taken back: this read
   * {@link ChatDayFiles.knows} their message and no longer finds them on it.
   */
  async attachments(
    day: ChatDayFiles,
    parent: DocumentInput,
    budget: ChatFileBudget,
    signal: AbortSignal | undefined,
  ): Promise<{ documents: DocumentInput[]; retired: string[] }> {
    if (!this.readsFiles) return { documents: [], retired: [] };
    const record = await this.deps.store.read(day.chatId, day.day);
    let before = JSON.stringify(record);
    const infos: AttachmentInfo[] = [];
    const read: DocumentInput[] = [];
    const described: DocumentInput[] = [];
    const held = new Set<string>();

    for (const file of day.files) {
      if (file.lane !== "file") continue;
      const { filename, mimeType, size } = file;
      // The download stops at the limit, so a size the service left out is no
      // reason to pass the file over.
      const allowed = shouldExtractAttachment(mimeType, size ?? 0, this.deps.attachmentConfig);
      if (!allowed.extract && !record.items[file.key]) {
        infos.push({ filename, mimeType, size, extracted: false, reason: allowed.reason });
        continue;
      }

      const item = enrol(record, file);
      const seq = twinOf(record, item, deriveAttachmentStableId(filename, size, mimeType));
      const attachmentId = deriveAttachmentStableId(filename, size, mimeType, seq);
      const externalId = attachmentDocumentIds(parent.externalId, attachmentId)[0]!;
      held.add(externalId);
      if (!allowed.extract) {
        // Read before this kind was left out: its document stays, and it is
        // read again by the resync that follows letting the kind back in.
        if (item.state === "pending") finish(item, "unavailable", FILE_EXCLUDED);
        infos.push({ filename, mimeType, size, extracted: false, reason: allowed.reason });
        continue;
      }
      const meta = {
        mimeType,
        sizeBytes: size,
        seq,
        occurredAt: new Date(file.sentAt).toISOString(),
      };
      if (this.due(item, budget)) {
        await this.readOne(file, item, { externalId, mimeType }, budget, signal);
        await this.deps.store.write(record);
        before = JSON.stringify(record);
      }
      if (item.extraction) {
        const documents = buildAttachmentDocuments(parent, filename, item.extraction, meta);
        read.push(...documents);
        const incomplete = item.extraction.extra?.ocrIncomplete === true;
        infos.push({
          filename,
          mimeType,
          size,
          extracted: !incomplete,
          ...(incomplete ? { reason: "extraction-failed" as const } : {}),
        });
        publish(record, externalId, file.messageId, documents);
        continue;
      }
      // No text. A picture or video that has a document keeps it, even where the
      // host's own record of pictures is gone.
      const keeps =
        this.deps.pictures?.isDescribed(externalId) === true ||
        (record.published[externalId] !== undefined &&
          (isFileOfContent(mimeType, "pictures") || isVideoMimeType(mimeType)));
      if (keeps) {
        const document = buildMediaAttachmentDocument(parent, filename, {
          ...meta,
          description: file.describe(parent),
        });
        described.push(document);
        publish(record, externalId, file.messageId, [document]);
      }
      infos.push({
        filename,
        mimeType,
        size,
        extracted: false,
        reason: missingReason(item),
        ...(keeps ? { attachmentId } : {}),
      });
    }

    for (const [externalId, { messageId, ids }] of Object.entries(record.published)) {
      if (held.has(externalId) || !day.knows(messageId)) continue;
      delete record.published[externalId];
      record.retired = [...new Set([...record.retired, ...ids])];
    }
    dropTakenBack(record, day, "file");
    const documents = withDescribedPictures(read, described);
    const written = new Set(documents.map((document) => document.externalId));
    record.retired = record.retired.filter((id) => !written.has(id));
    if (JSON.stringify(record) !== before) await this.deps.store.write(record);

    if (infos.length > 0) {
      parent.content += formatAttachmentMarkers(infos);
      parent.contentHash = computeContentHash(parent.content);
      parent.metadata.extra = { ...parent.metadata.extra, attachments: infos };
    }
    return { documents, retired: record.retired };
  }

  /**
   * A day that has no document: forget the files whose messages were taken
   * back. Their documents went with the day's.
   */
  async forget(day: ChatDayFiles): Promise<void> {
    const record = await this.deps.store.read(day.chatId, day.day);
    const before = JSON.stringify(record);
    dropTakenBack(record, day, "voice");
    dropTakenBack(record, day, "file");
    const kept = new Set(Object.values(record.items).map((item) => item.messageId));
    for (const [externalId, { messageId }] of Object.entries(record.published)) {
      if (day.knows(messageId) && !kept.has(messageId)) delete record.published[externalId];
    }
    if (kept.size === 0) record.retired = [];
    if (JSON.stringify(record) !== before) await this.deps.store.write(record);
  }

  /**
   * After a day was looked at: drop the files waiting on it that are no
   * longer listed. When the day was not read `whole` they wait instead, so an
   * incomplete read is neither the end of them nor tried again at once. A file
   * that is still due though the budget had room for it was passed over, as
   * when reading attachments is switched off, and waits too.
   */
  async settle(day: ChatDayFiles, whole: boolean, budget: ChatFileBudget): Promise<void> {
    const record = await this.deps.store.read(day.chatId, day.day);
    const keys = new Set(day.files.map((file) => file.key));
    let changed = false;
    for (const [key, item] of Object.entries(record.items)) {
      if (item.state !== "pending") continue;
      if (whole && !keys.has(key)) delete record.items[key];
      else if (this.isDue(item) && !budget.halted && budget.remaining[item.lane] > 0) {
        this.retryLater(item, "not read");
      } else continue;
      changed = true;
    }
    if (changed) await this.deps.store.write(record);
  }

  /** Have every file waiting on these days wait for its next attempt. */
  async postpone(chatId: string, days: readonly string[], error: string): Promise<void> {
    for (const day of days) {
      const record = await this.deps.store.read(chatId, day);
      const due = Object.values(record.items).filter((item) => this.isDue(item));
      for (const item of due) this.retryLater(item, error);
      if (due.length > 0) await this.deps.store.write(record);
    }
  }

  /** The backlog, for the cycle's report. */
  issues(): SyncIssue[] {
    const counts = this.deps.store.counts();
    if (counts.voicePending + counts.filesPending > 0) {
      this.log.info(
        `Waiting to be read: ${counts.voicePending} voice notes, ${counts.filesPending} other files`,
      );
    }
    const issues: SyncIssue[] = [];
    if (this.deps.transcribeAudio) {
      const given = (error: string) => counts.voiceErrors.get(error) ?? 0;
      issues.push(
        ...transcriptionSyncIssues({
          awaiting: counts.voicePending,
          transcriberUnavailable: counts.pendingErrors.get(TRANSCRIBER_UNAVAILABLE) ?? 0,
          unavailable: given(FILE_GONE),
          unreadable: given(AUDIO_UNREADABLE),
          tooLarge: given(AUDIO_TOO_LARGE),
        }),
      );
    }
    const refused = counts.pendingErrors.get(FILE_REFUSED) ?? 0;
    if (refused > 0) issues.push(this.deps.refused(refused));
    return issues;
  }

  /** Whether a run cut off at `deadline` has no time left for one more file. */
  endsSoon(deadline: number): boolean {
    return deadline - Date.now() <= this.deps.downloadTimeoutMs;
  }

  private isDue(item: ChatFileRecord): boolean {
    return item.state === "pending" && (item.nextAttempt ?? 0) <= this.deps.now();
  }

  /** Whether to attempt `item` now, taking one file of its lane's allowance if so. */
  private due(item: ChatFileRecord, budget: ChatFileBudget): boolean {
    if (budget.halted || budget.remaining[item.lane] <= 0 || !this.isDue(item)) return false;
    if (budget.deadline !== undefined && this.endsSoon(budget.deadline)) {
      budget.halted = true;
      return false;
    }
    budget.remaining[item.lane]--;
    budget.attempted++;
    return true;
  }

  private async transcribeOne(
    chatId: string,
    file: ChatFile,
    item: ChatFileRecord,
    budget: ChatFileBudget,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const data = await this.download(file, item, MAX_TRANSCRIBE_AUDIO_BYTES, budget, signal);
    if (!data) return;
    try {
      const result = await this.deps.transcribeAudio!(data, file.mimeType, {
        context: {
          purpose: "source-audio",
          ...(file.speaker ? { speaker: file.speaker } : {}),
          conversation: { sourceId: this.deps.sourceId, threadId: chatId },
          recordedAt: new Date(file.sentAt).toISOString(),
        },
      });
      if (result === null) {
        this.retryLater(item, TRANSCRIBER_UNAVAILABLE);
        return;
      }
      // Hearing nothing where words were heard before says nothing about the
      // note: the words it has stay.
      item.transcript = result.text.trim() || (item.transcript ?? "");
      finish(item, item.transcript ? "done" : "empty");
    } catch (err) {
      if (signal?.aborted) throw err;
      if (err instanceof AudioRejectedError) {
        this.giveUp(item, err.reason === "too-large" ? AUDIO_TOO_LARGE : AUDIO_UNREADABLE);
        return;
      }
      this.log.warn(`A voice note was not transcribed: ${toErrorMessage(err)}`);
      this.retryLater(item, "transcription failed");
    }
  }

  private async readOne(
    file: ChatFile,
    item: ChatFileRecord,
    target: { externalId: string; mimeType: string },
    budget: ChatFileBudget,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const { maxSizeBytes, maxTextLength } = this.deps.attachmentConfig;
    const data = await this.download(file, item, maxSizeBytes, budget, signal);
    if (!data) return;
    try {
      const { result } = await readAttachmentWithPicture(
        { extractAttachment: this.deps.extractAttachment!, pictures: this.deps.pictures },
        { ...target, data, maxTextLength },
      );
      this.keepReading(item, result);
    } catch (err) {
      if (signal?.aborted) throw err;
      this.log.warn(`A file sent in a chat was not read: ${toErrorMessage(err)}`);
      this.retryLater(item, "extraction failed");
    }
  }

  /** Record one reading, unless the file was read better before. */
  private keepReading(item: ChatFileRecord, result: ExtractionResult | null): void {
    if (!result) {
      // Nothing here can read it yet, as with no OCR model assigned.
      this.retryLater(item, "no extractor");
      return;
    }
    const incomplete = result.extra?.ocrIncomplete === true;
    const keptWhole = item.extraction && item.extraction.extra?.ocrIncomplete !== true;
    if (item.extraction && (result.noText || (incomplete && keptWhole))) {
      finish(item, "done");
      return;
    }
    if (result.noText) {
      finish(item, "empty");
      return;
    }
    item.extraction = result;
    // Scanned pages that wait for OCR are read again later.
    if (incomplete) this.retryLater(item, "incomplete");
    else finish(item, "done");
  }

  /** The file's bytes; undefined when it could not be had, with `item` saying what comes next. */
  private async download(
    file: ChatFile,
    item: ChatFileRecord,
    maxBytes: number,
    budget: ChatFileBudget,
    signal: AbortSignal | undefined,
  ): Promise<Uint8Array | undefined> {
    if ((file.size ?? 0) > maxBytes) {
      this.giveUp(item, FILE_TOO_LARGE);
      return undefined;
    }
    const got = await file.download({ maxBytes, timeoutMs: this.deps.downloadTimeoutMs }, signal);
    if (got.kind !== "timed-out") budget.timeouts = 0;
    switch (got.kind) {
      case "data":
        delete item.failures;
        return got.data;
      case "gone":
        this.giveUp(item, FILE_GONE);
        return undefined;
      case "too-large":
        this.giveUp(item, FILE_TOO_LARGE);
        return undefined;
      case "refused":
        this.retryLater(item, FILE_REFUSED);
        return undefined;
      case "slow-down":
        budget.halted = true;
        this.retryLater(item, "rate limited", got.retryAfterMs);
        return undefined;
      case "timed-out":
        // One file may hang on its own. Several in a row mean the network or
        // the service is slow now, and every other file would wait as long.
        if (++budget.timeouts >= TIMEOUTS_TO_HALT) budget.halted = true;
        this.downloadFailed(item, "timed out");
        return undefined;
      case "failed":
        this.downloadFailed(item, got.error);
        return undefined;
    }
  }

  private downloadFailed(item: ChatFileRecord, error: string): void {
    item.failures = (item.failures ?? 0) + 1;
    if (item.failures >= MAX_DOWNLOAD_FAILURES) this.giveUp(item, FILE_GONE);
    else this.retryLater(item, error);
  }

  /** What was read from the file before, if anything, stands. */
  private giveUp(item: ChatFileRecord, error: string): void {
    if (item.extraction || item.transcript) finish(item, "done");
    else finish(item, "unavailable", error);
  }

  private retryLater(item: ChatFileRecord, error: string, waitMs = 0): void {
    const step = RETRY_BACKOFF_MS[Math.min(item.attempts, RETRY_BACKOFF_MS.length - 1)]!;
    item.state = "pending";
    item.attempts++;
    item.nextAttempt = this.deps.now() + Math.max(step, waitMs);
    item.error = error;
  }
}

function finish(
  item: ChatFileRecord,
  state: Exclude<ChatFileRecord["state"], "pending">,
  error?: string,
) {
  item.state = state;
  delete item.nextAttempt;
  if (error) item.error = error;
  else delete item.error;
}

function enrol(record: ChatFileDay, file: ChatFile): ChatFileRecord {
  return (record.items[file.key] ??= {
    lane: file.lane,
    state: "pending",
    attempts: 0,
    messageId: file.messageId,
  });
}

/** The place of a file among the day's files alike to it, given once and kept. */
function twinOf(record: ChatFileDay, item: ChatFileRecord, of: string): number {
  if (item.twin?.of !== of) {
    const taken = new Set(
      Object.values(record.items).flatMap(({ twin }) => (twin?.of === of ? [twin.seq] : [])),
    );
    let seq = 0;
    while (taken.has(seq)) seq++;
    item.twin = { of, seq };
  }
  return item.twin.seq;
}

/** Forget what was read from files that were taken back. */
function dropTakenBack(record: ChatFileDay, day: ChatDayFiles, lane: ChatFileLane): void {
  const sent = new Set(day.files.filter((file) => file.lane === lane).map((file) => file.key));
  for (const [key, item] of Object.entries(record.items)) {
    if (item.lane === lane && day.knows(item.messageId) && !sent.has(key)) delete record.items[key];
  }
}

function publish(
  record: ChatFileDay,
  externalId: string,
  messageId: string,
  documents: readonly DocumentInput[],
): void {
  const ids = documents.map((document) => document.externalId);
  const gone = (record.published[externalId]?.ids ?? []).filter((id) => !ids.includes(id));
  record.retired = [...new Set([...record.retired, ...gone])];
  record.published[externalId] = { messageId, ids };
}

function placeholderOf(item: ChatFileRecord): TranscriptionPlaceholderState {
  if (item.state === "empty") return "no-speech";
  if (item.state === "unavailable") {
    if (item.error === AUDIO_UNREADABLE) return "audio-unreadable";
    if (item.error === AUDIO_TOO_LARGE) return "audio-too-large";
    return "audio-unavailable";
  }
  return item.error === TRANSCRIBER_UNAVAILABLE ? "transcriber-unavailable" : "awaiting";
}

function missingReason(item: ChatFileRecord): AttachmentInfo["reason"] {
  if (item.state === "empty") return "no-text";
  if (item.state === "unavailable") {
    return item.error === FILE_TOO_LARGE ? "too-large" : "unavailable";
  }
  return "extraction-failed";
}
