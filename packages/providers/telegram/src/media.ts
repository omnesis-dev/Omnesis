// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The media pass of one `sync()` page (`docs/telegram-source.md` §10).
 *
 * It runs on the days the page drains, never across the archive: voice notes
 * are transcribed into the day's text, photos and documents become attachment
 * documents. Every download is lazy and budgeted — at most
 * `MEDIA_ATTEMPTS_PER_PAGE` per page for voice notes and as many for
 * attachments, one at a time — so a bootstrap enrols
 * its media as `pending` and the retry sweep works through it page after
 * page while text keeps publishing. A failure is recorded in the media
 * lifecycle (`media-retry.ts`) and never fails the page.
 *
 * Results are kept in the archive: a transcript renders on every later render
 * of its day, and an extraction rebuilds its attachment document, so every
 * render emits the day's whole attachment set and the ledger can retire
 * exactly the attachments that are gone.
 *
 * The same rules as WhatsApp's (`packages/providers/whatsapp/src/messages.ts`):
 * the attachment settings are checked before any download, a missing
 * transcriber or extractor is a processing gap retried until one appears, and
 * the placeholder says why a voice note has no text.
 */

import {
  AUDIO_UNREADABLE,
  AudioUnreadableError,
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
  resolveEffectiveMimeType,
  shouldExtractAttachment,
  toErrorMessage,
} from "@omnesis/core";
import {
  canReadContent,
  readAttachmentWithPicture,
  withDescribedPictures,
} from "@omnesis/source-sdk";
import { TelegramError } from "./client/types.js";
import { VOICE_NOTE_MAX_BYTES } from "./limits.js";
import { classifyDownloadFailure, isVideoKind, type MediaOutcome } from "./media-retry.js";
import { describeTelegramPicture, telegramPersonIdentifiers } from "./normalizer.js";
import type {
  AttachmentExtractFn,
  AttachmentExtractionConfig,
  AttachmentInfo,
  AudioTranscribeFn,
  ExtractionResult,
  TranscriptionPerson,
} from "@omnesis/core";
import type { SourcePictures } from "@omnesis/source-sdk";
import type { DocumentInput, ResyncContent, SourceId } from "@omnesis/types";
import type { TelegramAdapter, TgDownloaded } from "./client/types.js";
import type { MediaScope, StoredUser, TelegramArchive } from "./message-store.js";
import type { StoredChat, StoredMessage } from "./types.js";

const log = createLogger("source:telegram-messages").child("media");

/** Participants a transcription request names at most. */
const MAX_TRANSCRIPTION_PARTICIPANTS = 32;

export interface MediaPassDeps {
  archive: TelegramArchive;
  adapter: TelegramAdapter;
  sourceId: SourceId;
  selfId: number;
  transcribeAudio?: AudioTranscribeFn;
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies; see `SourcePictures`. */
  pictures?: SourcePictures;
  /** Whether videos are downloaded for the still the host saves of each. */
  readsVideos?: boolean;
  attachmentConfig: AttachmentExtractionConfig;
}

/** Which media this page can process, from what the host offers. */
export function mediaScopeOf(deps: MediaPassDeps, minTs?: number): MediaScope {
  const attachments = deps.attachmentConfig.enabled && !!deps.extractAttachment;
  return {
    voiceNotes: !!deps.transcribeAudio,
    attachments,
    videos: attachments && deps.readsVideos === true,
    ...(minTs !== undefined ? { minTs } : {}),
  };
}

/** The two queues a page's downloads come from. */
export type MediaLane = "voice" | "attachment";

/**
 * What one page may still spend, and what it already tried. Voice notes and
 * attachments each have their own allowance, so a backlog of photos never
 * holds back a voice note waiting for its transcript.
 */
export interface MediaBudget {
  remaining: Record<MediaLane, number>;
  /** `chatId:msgId` of every attempt this page made. */
  attempted: Set<string>;
  /** A cancellation, revocation or flood wait stopped every further download. */
  halted: boolean;
}

export function newMediaBudget(attempts: number): MediaBudget {
  return {
    remaining: { voice: attempts, attachment: attempts },
    attempted: new Set(),
    halted: false,
  };
}

/** Whether a lane spent its allowance this page. */
export function spentLane(budget: MediaBudget): boolean {
  return budget.remaining.voice <= 0 || budget.remaining.attachment <= 0;
}

interface DayContext {
  chat: StoredChat;
  messages: StoredMessage[];
  /** Attachment documents the day was published with before. */
  ledger?: readonly string[];
  users: ReadonlyMap<number, StoredUser>;
  budget: MediaBudget;
  signal?: AbortSignal;
}

/** What one attachment is called and which document it has or would have. */
interface AttachmentIdentity {
  filename: string;
  mimeType: string;
  size: number | null;
  seq: number;
  attachmentId: string;
  externalId: string;
}

/**
 * What the day document lists a message's file as, or null when it lists none.
 * A video counts while videos are read, and once it has been.
 */
function listedAs(m: StoredMessage, readsVideos: boolean) {
  if (!m.media?.fileId) return null;
  const { kind } = m.media;
  if (kind === "photo") return { filename: "photo.jpg", mimeType: "image/jpeg" };
  if (kind === "document") return { filename: "document", mimeType: "application/octet-stream" };
  if (!isVideoKind(kind) || m.mediaState === undefined) return null;
  return readsVideos || m.mediaState !== "pending"
    ? { filename: "video.mp4", mimeType: "video/mp4" }
    : null;
}

/** The day's photos, documents and videos, each with the document it has or would have. */
function* attachmentsOf(
  parentId: string,
  messages: readonly StoredMessage[],
  readsVideos: boolean,
): Generator<[StoredMessage, AttachmentIdentity]> {
  // Seqs depend only on which attachments the day holds, never on how far
  // their processing got, so an id changes only when an earlier twin is deleted.
  const seqByBase = new Map<string, number>();
  for (const m of messages) {
    const unnamed = listedAs(m, readsVideos);
    if (!unnamed) continue;
    const media = m.media!;
    const filename = media.fileName ?? unnamed.filename;
    const mimeType = resolveEffectiveMimeType(filename, media.mimeType ?? unnamed.mimeType);
    const size = media.size ?? null;
    const baseId = deriveAttachmentStableId(filename, size, mimeType);
    const seq = seqByBase.get(baseId) ?? 0;
    seqByBase.set(baseId, seq + 1);
    const attachmentId = deriveAttachmentStableId(filename, size, mimeType, seq);
    const externalId = attachmentDocumentIds(parentId, attachmentId)[0]!;
    yield [m, { filename, mimeType, size, seq, attachmentId, externalId }];
  }
}

/** The day spans hours; the file was sent with its message. */
function childMetaOf(m: StoredMessage, { mimeType, size, seq }: AttachmentIdentity) {
  return { mimeType, sizeBytes: size, seq, occurredAt: new Date(m.ts * 1000).toISOString() };
}

type Download = { ok: true; data: Uint8Array } | { ok: false; reason: "terminal" | "retry" };

export class MediaPass {
  constructor(private readonly deps: MediaPassDeps) {}

  private attachmentsOf(parentId: string, messages: readonly StoredMessage[]) {
    return attachmentsOf(parentId, messages, this.deps.readsVideos === true);
  }

  /**
   * Give every voice note of the day its transcript or the reason it has
   * none, transcribing those that are due while the budget lasts. Mutates
   * `messages` for the render that follows.
   */
  async transcribeVoiceNotes(day: DayContext): Promise<void> {
    const transcribe = this.deps.transcribeAudio;
    if (!transcribe) return;
    let participants: TranscriptionPerson[] | undefined;
    for (const m of day.messages) {
      if (m.media?.kind !== "voice") continue;
      m.transcription = placeholderState(m);
      if (!this.due(m, day.budget, "voice")) continue;
      const result = await this.download(m, VOICE_NOTE_MAX_BYTES, day, "voice");
      if (!result) continue;
      if (!result.ok) {
        m.transcription = result.reason === "terminal" ? "audio-unavailable" : "awaiting";
        continue;
      }
      participants ??= this.participants(day);
      try {
        const transcript = await transcribe(result.data, m.media.mimeType ?? "audio/ogg", {
          context: {
            purpose: "source-audio",
            speaker:
              m.outgoing || m.senderId === this.deps.selfId
                ? { isSelf: true }
                : { identifiers: telegramPersonIdentifiers(m.senderId ?? 0, day.users) },
            conversation: { sourceId: this.deps.sourceId, threadId: String(m.chatId) },
            participants,
            recordedAt: new Date(m.ts * 1000).toISOString(),
          },
        });
        if (transcript === null) {
          // The audio is fine; there is no transcriber yet. Retried until one appears.
          this.record(m, { kind: "process-failed", error: TRANSCRIBER_UNAVAILABLE });
          m.transcription = "transcriber-unavailable";
          continue;
        }
        // A transcriber that hears nothing where words were heard before says
        // nothing about the note: the words it already has stay.
        const text = transcript.text.trim() || (m.transcript ?? "");
        this.record(m, { kind: "transcribed", text });
        m.transcript = text;
        m.changedAt = this.deps.archive.clock();
        m.transcription = text === "" ? "no-speech" : undefined;
      } catch (err) {
        if (day.signal?.aborted) {
          day.budget.halted = true;
          continue;
        }
        // The same bytes decode the same way, so the note is given up on
        // until a resync.
        if (err instanceof AudioUnreadableError) {
          this.record(m, { kind: "terminal", error: AUDIO_UNREADABLE });
          m.transcription = "audio-unreadable";
          continue;
        }
        log.warn(
          `Telegram voice note ${m.chatId}/${m.msgId} not transcribed: ${toErrorMessage(err)}`,
        );
        this.record(m, { kind: "process-failed", error: toErrorMessage(err) });
        m.transcription = "awaiting";
      }
    }
  }

  /**
   * The day's attachment documents: every photo and document with a kept
   * extraction, plus the ones extracted now while the budget lasts, and every
   * picture, video or PDF the host keeps though it held no text. Adds the attachment markers
   * and `extra.attachments` to `parent`.
   */
  async extractAttachments(parent: DocumentInput, day: DayContext): Promise<DocumentInput[]> {
    const extract = this.deps.extractAttachment;
    const config = this.deps.attachmentConfig;
    if (!config.enabled || !extract) return [];
    const infos: AttachmentInfo[] = [];
    const docs: DocumentInput[] = [];
    const described: DocumentInput[] = [];
    const published = new Set(day.ledger);
    for (const [m, identity] of this.attachmentsOf(parent.externalId, day.messages)) {
      const { filename, mimeType, size, attachmentId, externalId } = identity;
      const childMeta = childMetaOf(m, identity);
      const info = (reason?: AttachmentInfo["reason"], ownDocument = false): void => {
        infos.push({
          filename,
          mimeType,
          size,
          extracted: !reason,
          ...(reason ? { reason } : {}),
          // A picture's own document holds no text, so its marker names it.
          ...(ownDocument ? { attachmentId } : {}),
        });
      };
      const emit = (extraction: ExtractionResult): void => {
        docs.push(...buildAttachmentDocuments(parent, filename, extraction, childMeta));
      };
      // No text to show: the picture keeps the document it has without any.
      const withoutText = (reason: AttachmentInfo["reason"]): void => {
        // The host's record of pictures can be lost, or no longer lent; a
        // picture or video the day was published with and holds no text for
        // was described too.
        const keeps =
          this.deps.pictures?.isDescribed(externalId) === true ||
          (published.has(externalId) &&
            (isFileOfContent(mimeType, "pictures") || isVideoMimeType(mimeType)));
        if (keeps) {
          described.push(
            buildMediaAttachmentDocument(parent, filename, {
              ...childMeta,
              description: describeTelegramPicture(
                m,
                day.chat,
                day.users,
                this.deps.selfId,
                mimeType,
              ),
            }),
          );
        }
        info(reason, keeps);
      };

      const check = shouldExtractAttachment(mimeType, size, config);
      if (!check.extract) {
        // Never downloaded, and not emitted: the settings exclude it. Terminal
        // until a resync looks at it again.
        info(check.reason);
        if (m.mediaState === "pending") this.record(m, { kind: "skipped", reason: check.reason! });
        continue;
      }
      // What the day shows when nothing new is extracted now: the extraction
      // already kept (a resync that cannot fetch the file again keeps it), or
      // why there is none.
      const fallback = (reason: AttachmentInfo["reason"]): void => {
        if (m.extraction) {
          emit(m.extraction);
          info();
        } else {
          withoutText(reason);
        }
      };
      if (m.mediaState === "empty") {
        withoutText("no-text");
        continue;
      }
      if (m.mediaState !== "pending" && m.mediaState !== "skipped") {
        fallback("unavailable");
        continue;
      }
      // Pending, or skipped under settings that now admit it.
      if (!this.due(m, day.budget, "attachment", m.mediaState === "skipped")) {
        fallback("extraction-failed");
        continue;
      }
      const result = await this.download(m, config.maxSizeBytes, day, "attachment");
      if (!result || !result.ok) {
        fallback(result?.reason === "terminal" ? "unavailable" : "download-failed");
        continue;
      }
      try {
        const { result: extraction } = await readAttachmentWithPicture(
          { extractAttachment: extract, pictures: this.deps.pictures },
          { externalId, data: result.data, mimeType, maxTextLength: config.maxTextLength },
        );
        if (!extraction) {
          // No extractor could run (no OCR model yet): retried until one can.
          this.record(m, { kind: "process-failed", error: "extraction-failed" });
          fallback("extraction-failed");
          continue;
        }
        const complete = extraction.extra?.ocrIncomplete !== true;
        const kept = m.extraction;
        if (kept && (extraction.noText || (!complete && kept.extra?.ocrIncomplete !== true))) {
          // The same file read less well than before: the better reading stays.
          this.record(m, { kind: "extracted", extraction: JSON.stringify(kept), complete: true });
          emit(kept);
          info();
          continue;
        }
        if (extraction.noText) {
          this.record(m, { kind: "empty" });
          withoutText("no-text");
          continue;
        }
        this.record(m, { kind: "extracted", extraction: JSON.stringify(extraction), complete });
        emit(extraction);
        info(complete ? undefined : "extraction-failed");
      } catch (err) {
        if (day.signal?.aborted) {
          day.budget.halted = true;
        } else {
          log.warn(
            `Telegram attachment ${m.chatId}/${m.msgId} not extracted: ${toErrorMessage(err)}`,
          );
          this.record(m, { kind: "process-failed", error: toErrorMessage(err) });
        }
        fallback("extraction-failed");
      }
    }
    if (infos.length > 0) {
      parent.content += formatAttachmentMarkers(infos);
      parent.contentHash = computeContentHash(parent.content);
      parent.metadata.extra = { ...parent.metadata.extra, attachments: infos };
    }
    return withDescribedPictures(docs, described);
  }

  /** Whether a resync limited to `content` can bring anything with what the host offers. */
  canRead(content: ResyncContent): boolean {
    return canReadContent(content, this.deps);
  }

  /** The messages of a day whose attachment is a picture, or a PDF. */
  wanted(parentId: string, messages: readonly StoredMessage[], content: ResyncContent) {
    return [...this.attachmentsOf(parentId, messages)].filter(([, { mimeType }]) =>
      isFileOfContent(mimeType, content),
    );
  }

  /**
   * One attachment for a resync limited to its kind: the document it becomes,
   * none when it adds none, or `"failed"` when it cannot be had. A picture is
   * downloaded for its small copy, whatever became of it before, and its text
   * is not read. A PDF whose text the archive holds is not downloaded again,
   * and one the ordinary syncs still have to read is left to them.
   *
   * What the lifecycle records of the attachment changes only when a PDF's
   * text was read. A failure that is not about this file is thrown.
   */
  async readForPass(
    parent: DocumentInput,
    [m, identity]: [StoredMessage, AttachmentIdentity],
    content: ResyncContent,
    day: Pick<DayContext, "chat" | "users" | "signal">,
  ): Promise<DocumentInput[] | "failed"> {
    const { filename, mimeType, size, externalId } = identity;
    const childMeta = childMetaOf(m, identity);
    const config = this.deps.attachmentConfig;
    if (content === "pdfs") {
      if (m.extraction) return buildAttachmentDocuments(parent, filename, m.extraction, childMeta);
      if (m.mediaState === "pending") return [];
    }
    if (!shouldExtractAttachment(mimeType, size, config).extract) return "failed";
    let downloaded: TgDownloaded;
    try {
      downloaded = await this.fetch(m, config.maxSizeBytes, day.signal);
    } catch (err) {
      const failure = classifyDownloadFailure(err, day.signal);
      if (failure.kind === "flood") this.deps.archive.recordMediaFlood(failure.seconds);
      const aboutTheFile =
        failure.kind === "terminal" ||
        (failure.kind === "transient" && !(err instanceof TelegramError && err.code === "network"));
      if (!aboutTheFile) throw err;
      return "failed";
    }
    const { result, describe } = await readAttachmentWithPicture(
      { extractAttachment: this.deps.extractAttachment!, pictures: this.deps.pictures },
      {
        externalId,
        data: downloaded.data,
        mimeType,
        maxTextLength: config.maxTextLength,
        copyOnly: content === "pictures",
      },
    );
    if (describe) {
      const description = describeTelegramPicture(
        m,
        day.chat,
        day.users,
        this.deps.selfId,
        mimeType,
      );
      return [buildMediaAttachmentDocument(parent, filename, { ...childMeta, description })];
    }
    if (content === "pictures") return [];
    if (!result) return "failed";
    if (result.noText) return [];
    this.record(m, {
      kind: "extracted",
      extraction: JSON.stringify(result),
      complete: result.extra?.ocrIncomplete !== true,
    });
    return buildAttachmentDocuments(parent, filename, result, childMeta);
  }

  /**
   * Whether `m` may be attempted now, taking one unit of its lane's budget if so.
   * `force` attempts media whose state is not `pending` (a skipped
   * attachment the settings now admit).
   */
  private due(m: StoredMessage, budget: MediaBudget, lane: MediaLane, force = false): boolean {
    if (budget.halted || budget.remaining[lane] <= 0) return false;
    if (m.mediaState !== "pending" && !force) return false;
    if (!m.media?.fileId) return false;
    const now = Math.floor(Date.now() / 1000);
    if (!force && (m.mediaNextAttempt ?? 0) > now) return false;
    if (this.deps.archive.mediaFloodUntil() !== undefined) return false;
    budget.remaining[lane] -= 1;
    budget.attempted.add(`${m.chatId}:${m.msgId}`);
    return true;
  }

  /**
   * Download `m`'s media, recording a failure in its lifecycle. `null` means
   * nothing was recorded: the sync was cancelled or the session is gone, and
   * no further download is started this page. A voice note's failed download
   * is retried until Telegram says the file is gone: its conversation shows a
   * gap until it is transcribed.
   */
  private async download(
    m: StoredMessage,
    maxBytes: number,
    day: DayContext,
    lane: MediaLane,
  ): Promise<Download | null> {
    const keepTrying = lane === "voice" ? { keepTrying: true } : {};
    let downloaded: TgDownloaded;
    try {
      downloaded = await this.fetch(m, maxBytes, day.signal);
    } catch (err) {
      const failure = classifyDownloadFailure(err, day.signal);
      switch (failure.kind) {
        case "cancelled":
        case "halt":
          day.budget.halted = true;
          return null;
        case "flood":
          // Telegram's wait covers every download, not only this one.
          day.budget.halted = true;
          this.deps.archive.recordMediaFlood(failure.seconds);
          this.record(m, {
            kind: "transient",
            error: failure.error,
            retryAfterSec: failure.seconds,
            ...keepTrying,
          });
          log.info(`Telegram asked to wait ${failure.seconds}s before the next media download`);
          return { ok: false, reason: "retry" };
        case "terminal":
          this.record(m, { kind: "terminal", error: failure.error });
          return { ok: false, reason: "terminal" };
        case "transient":
          this.record(m, { kind: "transient", error: failure.error, ...keepTrying });
          return { ok: false, reason: "retry" };
      }
    }
    return { ok: true, data: downloaded.data };
  }

  /** Ask Telegram for `m`'s media, keeping the reference it answers with when it gives a new one. */
  private async fetch(
    m: StoredMessage,
    maxBytes: number,
    signal: AbortSignal | undefined,
  ): Promise<TgDownloaded> {
    const downloaded = await this.deps.adapter.downloadMedia(
      { chatId: m.chatId, msgId: m.msgId, fileId: m.media!.fileId!, ...sizeOf(m) },
      { maxBytes, ...(signal ? { signal } : {}) },
    );
    if (downloaded.refreshed) {
      const { isViewOnce: _viewOnce, ...media } = downloaded.refreshed;
      this.deps.archive.updateMediaDescriptor(m.chatId, m.msgId, media);
      m.media = media;
    }
    return downloaded;
  }

  private record(m: StoredMessage, outcome: MediaOutcome): void {
    this.deps.archive.recordMediaOutcome(m.chatId, m.msgId, outcome);
  }

  /** The day's people, for a transcriber that knows names. */
  private participants(day: DayContext): TranscriptionPerson[] {
    const ids = new Set<number>();
    if (day.chat.kind === "private") ids.add(day.chat.chatId);
    for (const m of day.messages) {
      if (m.senderId !== undefined && m.senderId > 0 && !m.outgoing && !m.service) {
        ids.add(m.senderId);
      }
    }
    ids.delete(this.deps.selfId);
    return [
      { isSelf: true },
      ...[...ids]
        .slice(0, MAX_TRANSCRIPTION_PARTICIPANTS - 1)
        .map((id) => ({ identifiers: telegramPersonIdentifiers(id, day.users) })),
    ];
  }
}

function sizeOf(m: StoredMessage): { size?: number } {
  return m.media?.size !== undefined ? { size: m.media.size } : {};
}

/**
 * Why a voice note shows no transcript, from what the archive holds before
 * this render attempts it.
 */
function placeholderState(m: StoredMessage): StoredMessage["transcription"] {
  if (m.transcript !== undefined) return m.transcript === "" ? "no-speech" : undefined;
  if (m.mediaState === "unavailable" && m.mediaLastError === AUDIO_UNREADABLE) {
    return "audio-unreadable";
  }
  if (m.mediaState === "unavailable" || m.mediaState === undefined) return "audio-unavailable";
  return m.mediaLastError === TRANSCRIBER_UNAVAILABLE ? "transcriber-unavailable" : "awaiting";
}
