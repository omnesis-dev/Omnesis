// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The files sent in a chat: voice notes become words in the conversation,
 * pictures and documents become attachment documents of their day.
 *
 * Each is downloaded through Beeper's own file endpoint, once, and what it
 * said is kept in the {@link MediaStore}. A file that cannot be had now is
 * tried again on a growing pause and never fails the page it is on. A voice
 * note Beeper transcribed itself is never downloaded.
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
  formatLid,
  isFileOfContent,
  isVideoMimeType,
  resolveEffectiveMimeType,
  shouldExtractAttachment,
  toErrorMessage,
  transcriptionSyncIssues,
} from "@omnesis/core";
import { readAttachmentWithPicture, withDescribedPictures } from "@omnesis/source-sdk";
import { BEEPER_LID_PLATFORM, describeBeeperPicture, isContent } from "./normalizer.js";
import { REAUTH_REMEDIATION } from "./client.js";
import { utcDay } from "./types.js";
import type {
  AttachmentExtractFn,
  AttachmentExtractionConfig,
  AttachmentInfo,
  AudioTranscribeFn,
  ExtractionResult,
  TranscriptionPlaceholderState,
} from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput, SourceId, SyncIssue } from "@omnesis/types";
import type { BeeperClient } from "./client.js";
import type { MediaDay, MediaLane, MediaRecord, MediaStore } from "./media-store.js";
import type { BeeperAttachment, BeeperChat, BeeperMessage } from "./types.js";

const log = createLogger("source:beeper").child("media");

const MINUTE_MS = 60_000;
/** The pause after each failed attempt; the last one repeats. */
const RETRY_BACKOFF_MS = [5, 15, 60, 6 * 60, 24 * 60].map((minutes) => minutes * MINUTE_MS);
/** Failed downloads after which a file is given up on until a resync: about a week. */
const MAX_DOWNLOAD_FAILURES = 12;
/** Downloads in a row that must time out before the rest are left for the next cycle. */
const TIMEOUTS_TO_HALT = 2;

/** Beeper no longer has the file. */
const FILE_GONE = "gone";
/** The file is larger than Omnesis reads. */
const FILE_TOO_LARGE = AUDIO_TOO_LARGE;
/** Beeper answered that this sign-in may not read files. */
const FILE_REFUSED = "refused";
/** The owner's settings leave this kind of file out. */
const FILE_EXCLUDED = "excluded";

export interface BeeperMediaDeps {
  client: BeeperClient;
  store: MediaStore;
  sourceId: SourceId;
  attachmentConfig: AttachmentExtractionConfig;
  /** Speech-to-text; without it a voice note Beeper did not transcribe stays a placeholder. */
  transcribeAudio?: AudioTranscribeFn;
  /** Text and OCR; without it no attachment gets a document. */
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies. */
  pictures?: SourcePictures;
  now: () => number;
  /** Longest one download may take. */
  downloadTimeoutMs: number;
}

/** What one `sync()` call may still download, each lane on its own. */
export interface MediaBudget {
  remaining: Record<MediaLane, number>;
  /** Files attempted. */
  attempted: number;
  /** Downloads that timed out since the last one that did not. */
  timeouts: number;
  /** When the run is cut off, by the system clock. */
  deadline?: number;
  /** Beeper is slow, asked to slow down, or the run is ending: nothing more is downloaded. */
  halted: boolean;
}

export function mediaBudget(filesPerLane: number, deadline?: number): MediaBudget {
  return {
    remaining: { voice: filesPerLane, file: filesPerLane },
    attempted: 0,
    timeouts: 0,
    halted: false,
    ...(deadline === undefined ? {} : { deadline }),
  };
}

/** One chat-day being rendered. */
interface DayFiles {
  chat: BeeperChat;
  day: string;
  /** The day's messages as Beeper listed them, deleted ones included. */
  messages: readonly BeeperMessage[];
}

/** An attachment with an address Beeper serves it at. */
interface SentFile {
  message: BeeperMessage;
  attachment: BeeperAttachment;
  url: string;
  key: string;
}

export class BeeperMedia {
  constructor(private readonly deps: BeeperMediaDeps) {}

  /** Whether anything here can be read with what the host offers. */
  get active(): boolean {
    return this.deps.transcribeAudio !== undefined || this.readsFiles;
  }

  private get readsFiles(): boolean {
    return this.deps.attachmentConfig.enabled && this.deps.extractAttachment !== undefined;
  }

  /**
   * The day's messages, each voice note with its words or the reason it has
   * none. Transcribes the ones that are due while the budget lasts.
   */
  async transcribe(
    { chat, day, messages }: DayFiles,
    budget: MediaBudget,
    signal: AbortSignal | undefined,
  ): Promise<BeeperMessage[]> {
    if (!this.deps.transcribeAudio) return [...messages];
    const record = await this.deps.store.read(chat.id, day);
    let before = JSON.stringify(record);
    const spoken = new Map<BeeperAttachment, BeeperAttachment>();
    for (const file of sentFiles(messages, "voice")) {
      if (file.attachment.transcription?.transcription.trim()) {
        // Beeper transcribed it, perhaps after it was queued here.
        delete record.items[file.key];
        continue;
      }
      const item = enrol(record, file, "voice");
      if (this.due(item, budget)) {
        await this.transcribeOne(chat, file, item, budget, signal);
        // Kept at once: a run cut off later in the day does not repeat it.
        await this.deps.store.write(record);
        before = JSON.stringify(record);
      }
      spoken.set(file.attachment, {
        ...file.attachment,
        ...(item.transcript ? { transcription: { transcription: item.transcript } } : {}),
        ...(item.transcript ? {} : { placeholder: placeholderOf(item) }),
      });
    }
    dropTakenBack(record, messages, "voice");
    if (JSON.stringify(record) !== before) await this.deps.store.write(record);
    if (spoken.size === 0) return [...messages];
    return messages.map((message) => ({
      ...message,
      attachments: message.attachments.map((a) => spoken.get(a) ?? a),
    }));
  }

  /**
   * The attachment documents of a day whose first document is `parent`: one
   * for every file whose text is known, read now while the budget lasts, and
   * one for every picture, video or PDF the host keeps though it holds no text. Adds the
   * attachment markers and `extra.attachments` to `parent`.
   *
   * `retired` names the documents of files that were taken back: their message
   * is marked deleted, or was edited and no longer carries them. A message
   * Beeper merely stopped listing retires nothing.
   */
  async attachments(
    { chat, day, messages }: DayFiles,
    parent: DocumentInput,
    budget: MediaBudget,
    signal: AbortSignal | undefined,
  ): Promise<{ documents: DocumentInput[]; retired: string[] }> {
    if (!this.readsFiles) return { documents: [], retired: [] };
    const record = await this.deps.store.read(chat.id, day);
    let before = JSON.stringify(record);
    const infos: AttachmentInfo[] = [];
    const read: DocumentInput[] = [];
    const described: DocumentInput[] = [];
    const held = new Set<string>();

    for (const file of sentFiles(messages, "file")) {
      const { filename, mimeType, size } = describeFile(file.attachment);
      // The download stops at the limit, so a size Beeper left out is no
      // reason to pass the file over.
      const allowed = shouldExtractAttachment(mimeType, size ?? 0, this.deps.attachmentConfig);
      if (!allowed.extract && !record.items[file.key]) {
        infos.push({ filename, mimeType, size, extracted: false, reason: allowed.reason });
        continue;
      }

      const item = enrol(record, file, "file");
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
        occurredAt: new Date(file.message.time).toISOString(),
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
        publish(record, externalId, file.message.id, documents);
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
          description: describeBeeperPicture(chat, parent, file.message, mimeType),
        });
        described.push(document);
        publish(record, externalId, file.message.id, [document]);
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

    const seen = new Set(messages.map((message) => message.id));
    for (const [externalId, { messageId, ids }] of Object.entries(record.published)) {
      if (held.has(externalId) || !seen.has(messageId)) continue;
      delete record.published[externalId];
      record.retired = [...new Set([...record.retired, ...ids])];
    }
    dropTakenBack(record, messages, "file");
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
  async forget({ chat, day, messages }: DayFiles): Promise<void> {
    const record = await this.deps.store.read(chat.id, day);
    const before = JSON.stringify(record);
    dropTakenBack(record, messages, "voice");
    dropTakenBack(record, messages, "file");
    const kept = new Set(Object.values(record.items).map((item) => item.messageId));
    const seen = new Set(messages.map((message) => message.id));
    for (const [externalId, { messageId }] of Object.entries(record.published)) {
      if (seen.has(messageId) && !kept.has(messageId)) delete record.published[externalId];
    }
    if (kept.size === 0) record.retired = [];
    if (JSON.stringify(record) !== before) await this.deps.store.write(record);
  }

  /**
   * After a day was looked at: drop the files waiting on it that Beeper no
   * longer lists. When the day was not read `whole` they wait instead, so an
   * incomplete read is neither the end of them nor tried again at once. A file
   * that is still due though the budget had room for it was passed over, as
   * when reading attachments is switched off, and waits too.
   */
  async settle(
    { chat, day, messages }: DayFiles,
    whole: boolean,
    budget: MediaBudget,
  ): Promise<void> {
    const record = await this.deps.store.read(chat.id, day);
    const keys = new Set(sentFiles(messages).map((file) => file.key));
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
      log.info(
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
    if (refused > 0) {
      issues.push({
        code: "beeper-files-refused",
        scope: "item",
        kind: "permission",
        count: refused,
        message: `Beeper did not let Omnesis read ${refused} ${refused === 1 ? "file" : "files"} sent in chats.`,
        remediation: REAUTH_REMEDIATION,
      });
    }
    return issues;
  }

  /** Whether a run cut off at `deadline` has no time left for one more file. */
  endsSoon(deadline: number): boolean {
    return deadline - Date.now() <= this.deps.downloadTimeoutMs;
  }

  private isDue(item: MediaRecord): boolean {
    return item.state === "pending" && (item.nextAttempt ?? 0) <= this.deps.now();
  }

  /** Whether to attempt `item` now, taking one file of its lane's allowance if so. */
  private due(item: MediaRecord, budget: MediaBudget): boolean {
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
    chat: BeeperChat,
    file: SentFile,
    item: MediaRecord,
    budget: MediaBudget,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const data = await this.download(file, item, MAX_TRANSCRIBE_AUDIO_BYTES, budget, signal);
    if (!data) return;
    const { message, attachment } = file;
    try {
      const result = await this.deps.transcribeAudio!(data, attachment.mimeType ?? "audio/ogg", {
        context: {
          purpose: "source-audio",
          ...(message.isSender
            ? { speaker: { isSelf: true } }
            : message.senderID
              ? {
                  speaker: {
                    identifiers: [
                      { kind: "lid", value: formatLid(BEEPER_LID_PLATFORM, message.senderID) },
                    ],
                  },
                }
              : {}),
          conversation: { sourceId: this.deps.sourceId, threadId: chat.id },
          recordedAt: new Date(message.time).toISOString(),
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
      log.warn(`A voice note was not transcribed: ${toErrorMessage(err)}`);
      this.retryLater(item, "transcription failed");
    }
  }

  private async readOne(
    file: SentFile,
    item: MediaRecord,
    target: { externalId: string; mimeType: string },
    budget: MediaBudget,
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
      log.warn(`A file sent in a chat was not read: ${toErrorMessage(err)}`);
      this.retryLater(item, "extraction failed");
    }
  }

  /** Record one reading, unless the file was read better before. */
  private keepReading(item: MediaRecord, result: ExtractionResult | null): void {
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
    file: SentFile,
    item: MediaRecord,
    maxBytes: number,
    budget: MediaBudget,
    signal: AbortSignal | undefined,
  ): Promise<Uint8Array | undefined> {
    if ((file.attachment.fileSize ?? 0) > maxBytes) {
      this.giveUp(item, FILE_TOO_LARGE);
      return undefined;
    }
    const got = await this.deps.client.downloadFile(
      file.url,
      { maxBytes, timeoutMs: this.deps.downloadTimeoutMs },
      signal,
    );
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
        // Beeper is slow now, and every other file would wait as long.
        if (++budget.timeouts >= TIMEOUTS_TO_HALT) budget.halted = true;
        this.downloadFailed(item, "timed out");
        return undefined;
      case "failed":
        this.downloadFailed(item, got.error);
        return undefined;
    }
  }

  private downloadFailed(item: MediaRecord, error: string): void {
    item.failures = (item.failures ?? 0) + 1;
    if (item.failures >= MAX_DOWNLOAD_FAILURES) this.giveUp(item, FILE_GONE);
    else this.retryLater(item, error);
  }

  /** What was read from the file before, if anything, stands. */
  private giveUp(item: MediaRecord, error: string): void {
    if (item.extraction || item.transcript) finish(item, "done");
    else finish(item, "unavailable", error);
  }

  private retryLater(item: MediaRecord, error: string, waitMs = 0): void {
    const step = RETRY_BACKOFF_MS[Math.min(item.attempts, RETRY_BACKOFF_MS.length - 1)]!;
    item.state = "pending";
    item.attempts++;
    item.nextAttempt = this.deps.now() + Math.max(step, waitMs);
    item.error = error;
  }
}

function finish(
  item: MediaRecord,
  state: Exclude<MediaRecord["state"], "pending">,
  error?: string,
) {
  item.state = state;
  delete item.nextAttempt;
  if (error) item.error = error;
  else delete item.error;
}

function enrol(record: MediaDay, file: SentFile, lane: MediaLane): MediaRecord {
  return (record.items[file.key] ??= {
    lane,
    state: "pending",
    attempts: 0,
    messageId: file.message.id,
  });
}

/** The place of a file among the day's files alike to it, given once and kept. */
function twinOf(record: MediaDay, item: MediaRecord, of: string): number {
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

/**
 * Forget what was read from files that were taken back: their message is
 * listed, deleted or without them. A message no longer listed keeps its files.
 */
function dropTakenBack(
  record: MediaDay,
  messages: readonly BeeperMessage[],
  lane: MediaLane,
): void {
  const seen = new Set(messages.map((message) => message.id));
  const sent = new Set(sentFiles(messages, lane).map((file) => file.key));
  for (const [key, item] of Object.entries(record.items)) {
    if (item.lane === lane && seen.has(item.messageId) && !sent.has(key)) delete record.items[key];
  }
}

function publish(
  record: MediaDay,
  externalId: string,
  messageId: string,
  documents: readonly DocumentInput[],
): void {
  const ids = documents.map((document) => document.externalId);
  const gone = (record.published[externalId]?.ids ?? []).filter((id) => !ids.includes(id));
  record.retired = [...new Set([...record.retired, ...gone])];
  record.published[externalId] = { messageId, ids };
}

/** Whether an attachment is a recording to transcribe rather than a file to read. */
function isAudio(a: BeeperAttachment): boolean {
  return a.isVoiceNote === true || a.type === "audio" || /^audio\//i.test(a.mimeType ?? "");
}

/**
 * Where Beeper serves the file. Its own addresses only: a public web address
 * would have Omnesis contact a server the chat's sender may have chosen.
 */
function fileUrl(a: BeeperAttachment): string | undefined {
  return [a.id, a.srcURL].find((url): url is string =>
    /^(mxc|localmxc|file):\/\//i.test(url ?? ""),
  );
}

/** The files of the messages still there to read; stickers are decoration. */
function sentFiles(messages: readonly BeeperMessage[], lane?: MediaLane): SentFile[] {
  return messages.filter(isContent).flatMap((message) =>
    message.attachments.flatMap((attachment, index) => {
      const url = fileUrl(attachment);
      if (!url || attachment.isSticker) return [];
      if (lane && (lane === "voice") !== isAudio(attachment)) return [];
      // `srcURL` may change between reads; an id does not.
      const key = `${message.id}#${attachment.id ?? index}`;
      return [{ message, attachment, url, key }];
    }),
  );
}

/** What a file Beeper gives no name or type for is taken to be, by the kind it names. */
const UNNAMED_FILES: Record<string, { filename: string; mimeType: string }> = {
  img: { filename: "photo.jpg", mimeType: "image/jpeg" },
  video: { filename: "video.mp4", mimeType: "video/mp4" },
};

function describeFile(a: BeeperAttachment): {
  filename: string;
  mimeType: string;
  size: number | null;
} {
  const unnamed = UNNAMED_FILES[a.type ?? ""] ?? {
    filename: "file",
    mimeType: "application/octet-stream",
  };
  const filename = a.fileName?.trim() || unnamed.filename;
  return {
    filename,
    mimeType: resolveEffectiveMimeType(filename, a.mimeType || unnamed.mimeType),
    size: a.fileSize ?? null,
  };
}

function placeholderOf(item: MediaRecord): TranscriptionPlaceholderState {
  if (item.state === "empty") return "no-speech";
  if (item.state === "unavailable") {
    if (item.error === AUDIO_UNREADABLE) return "audio-unreadable";
    if (item.error === AUDIO_TOO_LARGE) return "audio-too-large";
    return "audio-unavailable";
  }
  return item.error === TRANSCRIBER_UNAVAILABLE ? "transcriber-unavailable" : "awaiting";
}

function missingReason(item: MediaRecord): AttachmentInfo["reason"] {
  if (item.state === "empty") return "no-text";
  if (item.state === "unavailable") {
    return item.error === FILE_TOO_LARGE ? "too-large" : "unavailable";
  }
  return "extraction-failed";
}

/** The day's messages, by day, from `fromDay` on. */
export function messagesByDay(
  messages: readonly BeeperMessage[],
  fromDay: string,
): Map<string, BeeperMessage[]> {
  const days = new Map<string, BeeperMessage[]>();
  for (const message of new Map(messages.map((m) => [m.id, m])).values()) {
    const day = utcDay(message.time);
    if (day < fromDay) continue;
    const bucket = days.get(day);
    if (bucket) bucket.push(message);
    else days.set(day, [message]);
  }
  for (const bucket of days.values())
    bucket.sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1));
  return days;
}
