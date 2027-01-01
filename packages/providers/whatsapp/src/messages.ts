// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  createLogger,
  resolveAttachmentConfig,
  shouldExtractAttachment,
  resolveEffectiveMimeType,
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  formatAttachmentMarkers,
  deriveAttachmentStableId,
  transcriptionSyncIssues,
  TRANSCRIBER_UNAVAILABLE,
  AUDIO_UNREADABLE,
  AudioUnreadableError,
  isFileOfContent,
} from "@omnesis/core";
import {
  canReadContent,
  makeCursorValidator,
  readAttachmentWithPicture,
  withDescribedPictures,
} from "@omnesis/source-sdk";
import {
  continuationExternalIds,
  SourceId,
  ProviderId,
  SyncError,
  isTransientSyncError,
} from "@omnesis/types";
import {
  describeWhatsAppPicture,
  normalizeDayChatParts,
  whatsappPersonIdentifiers,
} from "./normalizer.js";
import { buildContactIndex, type ContactIndex } from "./contact-identity.js";
import type {
  AttachmentInfo,
  AttachmentExtractionConfig,
  AttachmentExtractFn,
  AudioTranscribeFn,
  TranscriptionPerson,
} from "@omnesis/core";
import type {
  ContentPassPage,
  HistoryCoverage,
  SourcePictures,
  SyncCursor,
  SyncOptions,
  SyncResult,
  Unsubscribe,
} from "@omnesis/source-sdk";
import type {
  DocumentInput,
  SourceId as SourceIdType,
  ProviderId as ProviderIdType,
  ResyncContent,
  SyncIssue,
} from "@omnesis/types";
import type { ArchivedPosition, MessageStore } from "./message-store.js";
import type {
  WhatsAppConnectionFailure,
  WhatsAppSyncCursor,
  StoredChat,
  StoredContact,
  StoredMessage,
  MediaOutcome,
} from "./types.js";

const log = createLogger("source:whatsapp");

/**
 * Outcome of a media download from the WhatsApp CDN. A companion device often
 * 404/410s on a blob it never fetched while fresh; recovery via media re-upload
 * can fail in two distinct ways the caller must treat differently:
 *
 * - `transient` — retry later (CDN momentarily evicted, phone offline so no
 *   device re-uploaded yet, socket reconnecting, download timed out).
 * - `terminal`  — give up (the phone reports the media is gone / undecryptable;
 *   no amount of retrying will recover it).
 */
export type MediaDownloadResult =
  | { kind: "ok"; data: Uint8Array }
  /**
   * `offline`: the link to WhatsApp is down, so no file can be had for now.
   * `phoneSilent`: the phone was asked for the file and did not answer.
   */
  | { kind: "transient"; error: string; offline?: true; phoneSilent?: true }
  | { kind: "terminal"; error: string };

/**
 * Function to download media from the WhatsApp CDN (with re-upload retry).
 * `askPhone`: when the file's address has expired, ask the phone for a new one.
 */
export type MediaDownloadFn = (
  msg: StoredMessage,
  options?: { askPhone?: boolean },
) => Promise<MediaDownloadResult>;

function isWhatsAppSyncCursor(v: unknown): v is WhatsAppSyncCursor {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return c.phase === "bootstrap" || c.phase === "incremental";
}

const validateWhatsAppSyncCursor = makeCursorValidator(isWhatsAppSyncCursor);

/**
 * Bound optional durable-media enrichment per page so primary messages stay
 * fresh even when the retry backlog contains slow OCR or voice-note work. A
 * backlog is worked through page after page instead (see `sync`).
 */
const DEFAULT_MEDIA_ATTEMPTS_PER_PAGE = 1;

/**
 * Time a run must still have before its deadline for the source to ask for
 * another media page. One voice note or OCR call can take minutes on a slow
 * backend; a run that stops short leaves the rest to the retry wake.
 */
const MEDIA_CONTINUATION_MARGIN_MS = 15 * 60_000;

/** Archived messages one page of a resync limited to some content looks at, and files it downloads. */
const PASS_MESSAGES_PER_PAGE = 500;
const PASS_FILES_PER_PAGE = 5;
/** Files the phone does not answer for with none arriving in between, before the pass leaves the rest to a later sync. */
const PASS_SILENT_FILES = 3;

/** Where a resync limited to some content goes on, as its last page left it. */
function archivedPosition(cursor: SyncCursor | null): ArchivedPosition | undefined {
  const { chatJid, timestamp, id } = cursor ?? {};
  return typeof chatJid === "string" && typeof timestamp === "number" && typeof id === "string"
    ? { chatJid, timestamp, id }
    : undefined;
}

/** What naming the people and the chat of a day takes. */
interface DayNames {
  chats: Map<string, StoredChat>;
  contacts: Map<string, StoredContact>;
  lidPhoneMap: Map<string, string>;
  contactIndex: ContactIndex;
}

/** One file of a day and the document it has or would have. */
interface PassFile {
  msg: StoredMessage;
  filename: string;
  mimeType: string;
  externalId: string;
  childMeta: ReturnType<typeof childMetaOf>;
}

/** A day whose files a resync limited to some content is reading. */
interface PassDay {
  chatJid: string;
  date: string;
  parent: DocumentInput;
  /** Its pictures, or its PDFs, by message id. */
  wanted: ReadonlyMap<string, PassFile>;
  describe: (msg: StoredMessage) => string;
}

/**
 * Why a pass has nothing of a file. `gone`: no later read can bring it either.
 * `silent`: the phone did not answer for it.
 */
interface PassMiss {
  why: string;
  gone?: true;
  silent?: true;
}

interface MediaAttemptBudget {
  remaining: number;
  /** The durable media this page admitted. */
  attempted: { chatJid: string; id: string }[];
}

export interface WhatsAppMessagesSourceOptions {
  isTranscriptionVocabularyEnabled?: () => boolean;
  /** ISO 8601 date string. Documents with sourceCreatedAt older than this are filtered out. */
  dataCutoff?: string;
  attachmentConfig?: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies; see `SourcePictures`. */
  pictures?: SourcePictures;
  /** Whether videos are downloaded for the still the host saves of each. */
  readsVideos?: boolean;
  downloadMedia?: MediaDownloadFn;
  /**
   * Speech-to-text function (forwards bytes to the gateway). When set, voice
   * notes are downloaded and transcribed inline. Wired only when the `stt`
   * experimental feature is enabled on the collector.
   */
  transcribeAudio?: AudioTranscribeFn;
  /** Override the per-page durable-media attempt cap (primarily for tests). */
  mediaAttemptsPerPage?: number;
  /** Register for connection error events from the provider */
  onConnectionError?: (handler: (error: string) => void) => void;
  /** Stop reporting to `handler`, so a torn-down source goes quiet. */
  offConnectionError?: (handler: (error: string) => void) => void;
  /** Why the connection cannot deliver messages right now, or null while it can. */
  connectionFailure?: () => WhatsAppConnectionFailure | null;
  /**
   * Whether the link is up and has delivered what WhatsApp queued while it was
   * down. Until then a sync only drains what the store held already.
   */
  isCaughtUp?: () => boolean;
}

/**
 * The file of a message whose attachment gets documents, or null when it
 * carries none. A video counts while videos are read, and once it has been.
 */
function attachmentFile(
  msg: StoredMessage,
  readsVideos: boolean,
): { filename: string; fileLength: number; mimeType: string; stableId: string } | null {
  const video =
    msg.type === "video" &&
    msg.mediaState !== undefined &&
    (readsVideos || msg.mediaState !== "pending");
  if (!(video || msg.type === "document" || msg.type === "image") || !msg.media?.mimetype) {
    return null;
  }
  const fileLength = msg.media.fileLength ?? 0;
  // Images rarely carry a filename; default to "photo" to match the inline
  // placeholder the normalizer renders (`[Image: photo]`).
  const filename =
    msg.media.filename ?? (msg.type === "image" ? "photo" : video ? "video" : "document");
  // Recover the real type when the media carries a generic MIME for a
  // recognizable extension (e.g. a .pkpass sent as octet-stream).
  const mimeType = resolveEffectiveMimeType(filename, msg.media.mimetype);
  const stableId = deriveAttachmentStableId(filename, fileLength, mimeType);
  return { filename, fileLength, mimeType, stableId };
}

/**
 * Tells the files of a day apart when several share a name, a size and a type.
 * A message whose file already went out as a document keeps that document; any
 * other takes the first number no other message holds, so what a file is
 * called never depends on how far the reading of its twins got.
 */
function attachmentNumbering(
  parentExternalId: string,
  messages: readonly StoredMessage[],
  published: ReadonlyMap<string, ReadonlySet<string>>,
): (msg: StoredMessage, file: NonNullable<ReturnType<typeof attachmentFile>>) => number {
  const present = new Set(messages.map((msg) => msg.id));
  const taken = new Set<string>();
  return (msg, { filename, fileLength, mimeType }) => {
    const idFor = (seq: number): string =>
      attachmentDocumentIds(
        parentExternalId,
        deriveAttachmentStableId(filename, fileLength, mimeType, seq),
      )[0]!;
    let free: number | undefined;
    for (let seq = 0; seq < messages.length; seq++) {
      const id = idFor(seq);
      const owners = published.get(id);
      if (owners?.has(msg.id)) {
        free = seq;
        break;
      }
      if (!taken.has(id) && ![...(owners ?? [])].some((owner) => present.has(owner))) free ??= seq;
    }
    const seq = free ?? messages.length;
    taken.add(idFor(seq));
    return seq;
  };
}

/** What the document of a message's file is built with. */
function childMetaOf(
  msg: StoredMessage,
  { mimeType, fileLength }: { mimeType: string; fileLength: number },
  seq: number,
) {
  return {
    mimeType,
    sizeBytes: fileLength,
    seq,
    // The parent is a whole day of chat, so its timestamps bound the day
    // rather than dating this file. Stamp the message that carried it,
    // or every attachment sent that day sorts as if it arrived with the
    // first message — and evidence shared in the evening reads as older
    // than a document from that afternoon.
    occurredAt: new Date(msg.timestamp * 1000).toISOString(),
  };
}

/** Writes the line that stands for a picture of the day `parent` holds. */
function pictureDescriber(
  chatJid: string,
  date: string,
  parent: DocumentInput,
  { chats, contacts, lidPhoneMap, contactIndex }: DayNames,
): (msg: StoredMessage) => string {
  return (msg) =>
    describeWhatsAppPicture(
      msg,
      { title: parent.title, date },
      chats.get(chatJid),
      contacts,
      lidPhoneMap,
      contactIndex,
    );
}

/** Whether a message says how to fetch and decrypt its media. */
function hasDownloadKeys(msg: StoredMessage): boolean {
  return !!msg.media?.mediaKey && (!!msg.media.url || !!msg.media.directPath);
}

/**
 * WhatsApp Messages source.
 * Drains buffered messages from the MessageStore and produces
 * per-day-per-chat DocumentInputs.
 */
export class WhatsAppMessagesSource {
  readonly id: SourceIdType;
  readonly providerId: ProviderIdType;

  private isTranscriptionVocabularyEnabled?: () => boolean;
  /** Optional ISO 8601 cutoff — documents older than this are skipped */
  private dataCutoff: string | undefined;

  /** The cutoff in unix seconds, rounded up; 0 when there is none. */
  private cutoffTimestamp: number;

  private attachmentConfig: AttachmentExtractionConfig;
  private extractAttachment?: AttachmentExtractFn;
  private pictures?: SourcePictures;
  private readonly readsVideos: boolean;
  private downloadMedia?: MediaDownloadFn;
  private transcribeAudio?: AudioTranscribeFn;
  private mediaAttemptsPerPage: number;
  private registerConnectionError?: (handler: (error: string) => void) => void;
  private unregisterConnectionError?: (handler: (error: string) => void) => void;
  private connectionFailure?: () => WhatsAppConnectionFailure | null;
  private isCaughtUp?: () => boolean;
  /** How many files the pass under way has nothing of, by reason. */
  private readonly passMisses = new Map<string, number>();

  constructor(
    private store: MessageStore,
    accountId?: string,
    options?: WhatsAppMessagesSourceOptions,
  ) {
    this.id = SourceId(accountId ? `whatsapp-messages:${accountId}` : "whatsapp-messages");
    this.providerId = ProviderId(accountId ? `whatsapp:${accountId}` : "whatsapp");
    // Normalize to full ISO 8601 with milliseconds for consistent string comparison
    this.dataCutoff = options?.dataCutoff ? new Date(options.dataCutoff).toISOString() : undefined;
    this.cutoffTimestamp = this.dataCutoff ? Math.ceil(Date.parse(this.dataCutoff) / 1000) : 0;
    this.attachmentConfig = options?.attachmentConfig ?? resolveAttachmentConfig();
    this.extractAttachment = options?.extractAttachment;
    this.pictures = options?.pictures;
    this.readsVideos = options?.readsVideos === true;
    this.downloadMedia = options?.downloadMedia;
    this.transcribeAudio = options?.transcribeAudio;
    this.isTranscriptionVocabularyEnabled = options?.isTranscriptionVocabularyEnabled;
    this.mediaAttemptsPerPage = options?.mediaAttemptsPerPage ?? DEFAULT_MEDIA_ATTEMPTS_PER_PAGE;
    if (!Number.isSafeInteger(this.mediaAttemptsPerPage) || this.mediaAttemptsPerPage <= 0) {
      throw new Error("mediaAttemptsPerPage must be a positive safe integer");
    }
    this.registerConnectionError = options?.onConnectionError;
    const readsAttachments =
      !!this.downloadMedia && this.attachmentConfig.enabled && !!this.extractAttachment;
    this.store.setMediaRetryScope({
      voiceNotes: !!this.downloadMedia && !!this.transcribeAudio,
      attachments: readsAttachments,
      videos: readsAttachments && this.readsVideos,
      minTimestamp: this.dataCutoff ? this.cutoffTimestamp : null,
    });
    this.unregisterConnectionError = options?.offConnectionError;
    this.connectionFailure = options?.connectionFailure;
    this.isCaughtUp = options?.isCaughtUp;
    if (this.dataCutoff) {
      log.info(`Data age cutoff: ${this.dataCutoff}`);
    }
  }

  /**
   * Register a callback for push-based sync.
   * Fires when new messages arrive in the store.
   */
  onPushEvent(handler: () => void): Unsubscribe {
    this.store.onChange(handler);
    return () => this.store.offChange(handler);
  }

  /**
   * Register a callback for connection errors.
   * Fires when the WhatsApp device is unlinked or the connection stops
   * reconnecting. The source stays wired: the provider wakes a sync through
   * the push path once the link is back, and that sync clears the error.
   */
  onSourceError(handler: (error: string) => void): Unsubscribe {
    this.registerConnectionError?.(handler);
    return () => this.unregisterConnectionError?.(handler);
  }

  /**
   * Called before a resync — re-mark all buffered messages as dirty so they get
   * drained again, and re-enroll every media message into the retry lifecycle
   * so the resync reprocesses voice notes (e.g. with a newly-switched Whisper
   * model) and re-extracts attachments. Reprocessing is in-place: a failed
   * re-download keeps the existing transcript rather than losing it.
   */
  onResync(): void {
    this.store.resetMediaForResync();
    this.store.markAllDirty();
  }

  /**
   * One page of a resync limited to pictures or PDFs, chat by chat and newest
   * first. The archive says which messages carry one, so WhatsApp is asked for
   * those files alone. The days themselves are not published again, and what
   * the retry lifecycle knows of a file changes only when a PDF's text was read.
   */
  async syncContent(
    cursor: SyncCursor | null,
    { content, signal }: { content: ResyncContent; signal: AbortSignal },
  ): Promise<ContentPassPage> {
    const page = {
      documents: [],
      cursor: {},
      hasMore: false,
      seen: 0,
      failed: 0,
      gone: 0,
    } as ContentPassPage & { failed: number; gone: number };
    if (cursor === null) this.passMisses.clear();
    const host = {
      attachmentConfig: this.attachmentConfig,
      extractAttachment: this.extractAttachment,
      pictures: this.pictures,
    };
    if (!this.downloadMedia || !canReadContent(content, host)) return page;
    const failure = this.connectionFailure?.();
    if (failure) throw new SyncError(failure.kind, failure.message);
    const read: StoredMessage[] = [];
    page.committed = () => {
      for (const msg of read) this.advanceMediaLifecycle(msg, { kind: "extracted" });
    };
    let at = archivedPosition(cursor);
    const goOnFrom = (wait: boolean): ContentPassPage => ({
      ...page,
      hasMore: true,
      ...(wait ? { wait: true } : {}),
      cursor: { ...at },
    });
    const messages = this.store.attachmentsAfter(at, {
      minTimestamp: this.cutoffTimestamp,
      limit: PASS_MESSAGES_PER_PAGE,
    });
    const { chats, contacts, lidPhoneMap } = this.store.names();
    const names: DayNames = {
      chats,
      contacts,
      lidPhoneMap,
      contactIndex: buildContactIndex(contacts, lidPhoneMap),
    };
    let open: PassDay | undefined;
    let silent = 0;
    for (const { chatJid, timestamp, id } of messages) {
      const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
      if (open?.date !== date || open.chatJid !== chatJid) {
        open = this.openPassDay(chatJid, date, content, names);
      }
      const file = open?.wanted.get(id);
      if (open && file) {
        if (page.seen >= PASS_FILES_PER_PAGE) return goOnFrom(false);
        signal.throwIfAborted();
        const documents = await this.readForPass(open, file, content);
        if (documents === "offline") return goOnFrom(true);
        page.seen++;
        if (Array.isArray(documents)) silent = 0;
        if (!Array.isArray(documents)) {
          page.failed++;
          if (documents.gone) page.gone++;
          this.passMisses.set(documents.why, (this.passMisses.get(documents.why) ?? 0) + 1);
          if (documents.silent && ++silent === PASS_SILENT_FILES) {
            at = { chatJid, timestamp, id };
            return goOnFrom(true);
          }
        } else if (documents.length > 0) {
          if (documents.every((doc) => doc.metadata.contentState === undefined))
            read.push(file.msg);
          this.store.recordAttachmentDocuments(
            chatJid,
            date,
            id,
            documents.map((doc) => doc.externalId),
          );
          page.documents.push(...documents);
        }
      }
      at = { chatJid, timestamp, id };
    }
    if (messages.length === PASS_MESSAGES_PER_PAGE) return goOnFrom(false);
    this.reportPassMisses(content);
    return page;
  }

  /** Say why files are missing at the end of a pass, as far as this process read it. */
  private reportPassMisses(content: ResyncContent): void {
    if (this.passMisses.size === 0) return;
    const reasons = [...this.passMisses].sort(([, a], [, b]) => b - a).slice(0, 10);
    log.info(
      `${this.id}: ${content} not read, by reason: ${reasons.map(([why, count]) => `${why} (${count})`).join(", ")}`,
    );
    this.passMisses.clear();
  }

  /** What reading a day's files for a pass needs; undefined for a day that shows nothing. */
  private openPassDay(
    chatJid: string,
    date: string,
    content: ResyncContent,
    names: DayNames,
  ): PassDay | undefined {
    const messages = this.store
      .readDay(chatJid, date)
      .filter((msg) => msg.timestamp >= this.cutoffTimestamp);
    if (messages.length === 0) return undefined;
    const parent = this.dayDocuments(chatJid, date, messages, names, false)[0]!;
    const numberOf = attachmentNumbering(
      parent.externalId,
      messages,
      this.store.attachmentDocuments(chatJid, date),
    );
    const wanted = new Map<string, PassFile>();
    for (const msg of messages) {
      const file = attachmentFile(msg, this.readsVideos);
      if (!file) continue;
      // Every file takes its number, so the ones wanted get those a render gives them.
      const seq = numberOf(msg, file);
      const { filename, fileLength, mimeType } = file;
      if (!isFileOfContent(mimeType, content)) continue;
      const stableId = deriveAttachmentStableId(filename, fileLength, mimeType, seq);
      wanted.set(msg.id, {
        msg,
        filename,
        mimeType,
        externalId: attachmentDocumentIds(parent.externalId, stableId)[0]!,
        childMeta: childMetaOf(msg, file, seq),
      });
    }
    const describe = pictureDescriber(chatJid, date, parent, names);
    return { chatJid, date, parent, wanted, describe };
  }

  /**
   * One file for a resync limited to its kind: the documents it becomes, none
   * when it adds none, why when it cannot be had, `"offline"` when no
   * file can be for now. A picture is downloaded for its small copy and its
   * text is not read. A PDF the ordinary syncs still have to read is left to them.
   * One they marked unavailable is asked for once more: they also give up on a
   * file whose address had expired or whose phone was off.
   */
  private async readForPass(
    day: PassDay,
    { msg, filename, mimeType, externalId, childMeta }: PassFile,
    content: ResyncContent,
  ): Promise<DocumentInput[] | PassMiss | "offline"> {
    if (content === "pdfs" && msg.mediaState === "pending") return [];
    if (!hasDownloadKeys(msg)) return { why: "no download key", gone: true };
    if (!shouldExtractAttachment(mimeType, childMeta.sizeBytes, this.attachmentConfig).extract)
      return { why: "excluded by the attachment settings" };
    const download = await this.downloadMedia!(msg, { askPhone: true });
    if (download.kind !== "ok") {
      if (download.kind === "terminal") return { why: "no longer available", gone: true };
      if (download.offline) return "offline";
      return {
        why: download.error
          .replaceAll(msg.id, "a file")
          .replace(/https?:\S+/g, "its address")
          .slice(0, 120),
        ...(download.phoneSilent ? { silent: true } : {}),
      };
    }
    const { result, describe } = await readAttachmentWithPicture(
      { extractAttachment: this.extractAttachment!, pictures: this.pictures },
      {
        externalId,
        data: download.data,
        mimeType,
        maxTextLength: this.attachmentConfig.maxTextLength,
        copyOnly: content === "pictures",
      },
    );
    if (describe) {
      const description = day.describe(msg);
      return [buildMediaAttachmentDocument(day.parent, filename, { ...childMeta, description })];
    }
    if (content === "pictures") return [];
    if (!result) return { why: "unreadable" };
    if (result.noText) return [];
    return buildAttachmentDocuments(day.parent, filename, result, childMeta);
  }

  /** The documents of a day's conversation. */
  private dayDocuments(
    chatJid: string,
    date: string,
    messages: StoredMessage[],
    { chats, contacts, lidPhoneMap, contactIndex }: DayNames,
    vocabularyEnabled: boolean,
  ): DocumentInput[] {
    // Quoted messages that are not among the day's own are looked up in
    // the archive, so a reply can name the day its parent sits in. A parent
    // older than the cutoff has no document to point at.
    const dayIds = new Set(messages.map((message) => message.id));
    const quotedIds = [
      ...new Set(
        messages.flatMap((message) =>
          message.quotedId && !dayIds.has(message.quotedId) ? [message.quotedId] : [],
        ),
      ),
    ];
    const quotedElsewhere = new Map(
      [...this.store.locateMessages(chatJid, quotedIds)].filter(
        ([, location]) => location.timestamp >= this.cutoffTimestamp,
      ),
    );
    return normalizeDayChatParts(
      chatJid,
      date,
      messages,
      chats.get(chatJid),
      contacts,
      this.providerId,
      this.id,
      lidPhoneMap,
      contactIndex,
      vocabularyEnabled,
      quotedElsewhere,
    );
  }

  async sync(cursor: SyncCursor | null, opts?: SyncOptions): Promise<SyncResult> {
    // Fail while the link is down so a scheduled sync cannot report the source
    // healthy from what the store buffered before the outage. The buffered
    // messages stay dirty and drain on the first sync after recovery.
    const failure = this.connectionFailure?.();
    if (failure) throw new SyncError(failure.kind, failure.message);
    // Asked before the store is drained: what arrives later is the next sync's.
    const caughtUp = this.isCaughtUp?.() ?? true;
    const vocabularyEnabled = this.isTranscriptionVocabularyEnabled?.() === true;
    const state: WhatsAppSyncCursor = validateWhatsAppSyncCursor(cursor) ?? {
      phase: "bootstrap",
      lastTimestamp: 0,
      committedSeq: 0,
    };
    const committedSeq = state.storeId === this.store.storeId ? (state.committedSeq ?? 0) : 0;
    this.store.reconcileSelfAuthoredTextNormalization(committedSeq, vocabularyEnabled);
    const vocabularyBackfillPending = vocabularyEnabled
      ? this.store.enrollSelfAuthoredTextNormalization()
      : false;

    // Media retry sweep (before draining): re-dirty eligible media days whose
    // backoff window has elapsed, so they re-render and the download is retried.
    // This decouples retries from chat activity — a voice note that failed to
    // download on a now-past day still gets retried on schedule, rather than
    // only if someone happens to message that day again.
    //
    // Only as many days as this page can process are re-armed, so a backlog
    // never crowds out primary messages; the rest follow on later pages.
    if (this.downloadMedia) {
      const rearmed = this.store.markDueMediaDirty(undefined, this.mediaAttemptsPerPage);
      if (rearmed > 0) log.debug(`Re-armed ${rearmed} day(s) with media due for retry`);
    }

    // Drain one bounded page. `committedSeq` proves which days the gateway
    // accepted on the prior page (the engine persists the cursor atomically
    // with the docs), so the store clears those dirty rows; a failed POST
    // leaves the cursor un-advanced and the days re-emit. The store never
    // GCs messages — re-emission is always recoverable.
    const { dirtyKeys, messagesByKey, chats, contacts, lidPhoneMap, emitSeq, morePending } =
      this.store.drain({
        committedSeq,
      });

    log.debug("Draining message store", {
      dirtyKeys: dirtyKeys.size,
      historySyncState: this.store.historySyncState,
      phase: state.phase,
    });

    const documents: DocumentInput[] = [];
    let maxTimestamp = state.lastTimestamp;
    let skippedKeys = 0;
    let messagesProcessed = 0;

    // Build the contact index once for this whole page — it depends only on
    // `contacts` and `lidPhoneMap` (invariant across the page), so rebuilding it
    // per day-chat is wasted O(totalContacts) work, especially on resync /
    // backfill re-renders.
    const contactIndex = buildContactIndex(contacts, lidPhoneMap);
    // Only durable `pending` rows consume this page-wide budget. Legacy media
    // has no independent retry wakeup, so it retains its uncapped opportunistic
    // behavior until a resync enrolls it in the lifecycle.
    const mediaBudget: MediaAttemptBudget = { remaining: this.mediaAttemptsPerPage, attempted: [] };

    for (const [key, messages] of messagesByKey) {
      if (messages.length === 0) continue;

      // Pre-filter: skip messages older than the cutoff before normalization
      const filtered = messages.filter((m) => m.timestamp >= this.cutoffTimestamp);

      if (filtered.length === 0) {
        skippedKeys++;
        continue;
      }

      messagesProcessed += filtered.length;

      const chatJid = key.slice(0, -11); // remove ":YYYY-MM-DD"
      const date = key.slice(-10);

      // Transcribe voice notes before rendering, so the transcript lands inline
      // in the day-chat document (and thus in the indexed/searchable content).
      const chat = chats.get(chatJid);
      const participantJids = [
        ...new Set([
          ...(chat?.participants ?? []),
          ...filtered
            .filter((message) => !message.fromMe && message.type !== "system")
            .map((message) => message.senderJid),
          ...(!chat?.isGroup ? [chatJid] : []),
        ]),
      ].slice(0, 31);
      const participants: TranscriptionPerson[] = [
        { isSelf: true },
        ...participantJids.map((jid) => ({
          identifiers: whatsappPersonIdentifiers(jid, this.id, lidPhoneMap, contactIndex),
        })),
      ];
      await this.transcribeVoiceNotes(
        filtered,
        mediaBudget,
        participants,
        lidPhoneMap,
        contactIndex,
      );

      // One document, or several parts for a day too long for one. Attachments
      // hang under the day's first document, whose id is the day's own.
      const dayDocs = this.dayDocuments(
        chatJid,
        date,
        filtered,
        { chats, contacts, lidPhoneMap, contactIndex },
        vocabularyEnabled,
      );
      const doc = dayDocs[0];

      // Post-filter safety: skip documents whose sourceCreatedAt is before the cutoff
      if (this.dataCutoff && doc.sourceCreatedAt < this.dataCutoff) {
        skippedKeys++;
        continue;
      }

      // Extract text from document and image attachments if enabled
      const attachmentDocs = await this.extractMediaAttachments(
        doc,
        filtered,
        mediaBudget,
        pictureDescriber(chatJid, date, doc, { chats, contacts, lidPhoneMap, contactIndex }),
        this.store.attachmentDocuments(chatJid, date),
        (msg, docs) =>
          this.store.recordAttachmentDocuments(
            chatJid,
            date,
            msg.id,
            docs.map((attachment) => attachment.externalId),
          ),
      );

      this.store.recordDayParts(chatJid, date, dayDocs.length);
      documents.push(...dayDocs);
      documents.push(...attachmentDocs);

      // Track latest timestamp
      const lastMsg = filtered[filtered.length - 1];
      if (lastMsg.timestamp > maxTimestamp) {
        maxTimestamp = lastMsg.timestamp;
      }
    }

    if (skippedKeys > 0) {
      log.debug("Skipped day-chat keys older than cutoff", {
        skipped: skippedKeys,
        cutoff: this.dataCutoff,
      });
    }

    // No GC: the durable store keeps every message. Dirty rows for this page
    // were stamped with `emitSeq` and are cleared only once a later sync()
    // observes the gateway-confirmed `committedSeq` (see store.drain()).

    // A dirty day that rendered to zero surviving messages (every message in it
    // was deleted) produces no document — tombstone its day-doc so a previously
    // emitted version is removed rather than left orphaned in the gateway.
    // Cutoff-skipped days still have rows in messagesByKey, so they are excluded.
    // A day that ever went out in parts is removed part by part.
    // A day that goes takes its attachments with it; a day that stays names the
    // ones whose message was deleted, including days too old to render.
    const deletedExternalIds = [...dirtyKeys].flatMap((k) => {
      const chatJid = k.slice(0, -11);
      const date = k.slice(-10);
      return messagesByKey.has(k)
        ? this.retireAttachments(k, chatJid, date, emitSeq, committedSeq)
        : continuationExternalIds(k, this.store.dayParts(chatJid, date));
    });

    // `streaming` keeps the sync alive so the engine re-polls as history
    // batches land; `complete`/`interrupted` only continue while pages remain.
    // An interrupted bootstrap drains what it has and exits — recovery is
    // re-pair / a one-time backup import, not an endless sync loop.
    const historyState = this.store.historySyncState;
    const historyComplete = historyState === "complete";
    // A media backlog keeps the run going page after page while this page used
    // its budget, other media is due, and the run has time left; otherwise the
    // store's retry wake picks it up in a later run. Media this page already
    // tried does not count, so an item due again at once cannot spin the run.
    const deadline = opts?.run?.deadline;
    const mediaContinues =
      mediaBudget.remaining === 0 &&
      (deadline === undefined || deadline - Date.now() > MEDIA_CONTINUATION_MARGIN_MS) &&
      this.store.hasDueMedia(mediaBudget.attempted);
    const hasMore =
      morePending || vocabularyBackfillPending || historyState === "streaming" || mediaContinues;

    const phase = historyComplete ? "incremental" : "bootstrap";
    // Coverage reports whether the synced corpus is whole. WhatsApp only serves
    // a companion the recent (~90-day) window; "complete" means that window is
    // fully synced, "partial" means the bootstrap stalled, and
    // "unknown" is a bootstrap still in flight — the phone may yet finish the
    // window or stall partway through, and until the quiet-gap resolves the
    // sync neither claim is honest. The full archive beyond the window is
    // recovered via the backup import, which this signal does not track.
    const coverage: HistoryCoverage = historyComplete
      ? "complete"
      : historyState === "interrupted"
        ? "partial"
        : "unknown";
    const detail =
      historyState === "interrupted"
        ? "history sync interrupted — re-pair to refresh, or import full history from a phone backup"
        : undefined;

    log.info(
      `Sync produced ${documents.length} docs (${phase}, coverage: ${coverage}, processed: ${messagesProcessed}, hasMore: ${hasMore})`,
    );

    // Media that isn't processing is reported, not hidden behind a blank: the
    // voice-note backlog goes to the operator as sync issues on the page that
    // ends the run (the host sums issues across a run's pages, so a count must
    // be stated once), and the whole picture goes to the log.
    let issues: SyncIssue[] | undefined;
    if (this.downloadMedia) {
      const media = this.store.mediaHealthStats();
      const pending = media.voiceNotes.pending + media.attachments.pending;
      const unavailable = media.voiceNotes.unavailable + media.attachments.unavailable;
      if (pending > 0 || unavailable > 0) {
        log.info(
          `Media health: ${pending} awaiting download/retry, ${unavailable} unavailable (gone from CDN/phone)`,
        );
      }
      if (!hasMore && this.transcribeAudio) {
        issues = transcriptionSyncIssues({
          awaiting: media.voiceNotes.pending,
          transcriberUnavailable: media.voiceNotes.transcriberUnavailable,
          unavailable: media.voiceNotes.unavailable,
          unreadable: media.voiceNotes.unreadable,
        });
      }
    }

    if (vocabularyEnabled)
      this.store.recordSelfAuthoredTextNormalizationEmission(
        emitSeq,
        !vocabularyBackfillPending && !morePending,
      );

    return {
      documents,
      deletedExternalIds,
      ...(issues ? { issues } : {}),
      cursor: {
        phase,
        lastTimestamp: maxTimestamp,
        committedSeq: emitSeq,
        storeId: this.store.storeId,
      } satisfies WhatsAppSyncCursor,
      hasMore,
      ...(caughtUp ? {} : { frontier: { upstreamRead: false } }),
      // Every page states the coverage, including the page that has nothing to
      // report. The seal that settles history fires on a quiet timer — no
      // batches for two minutes, or a settle window for an account that
      // received none at all — so by construction the page that first knows
      // the history is complete is a page that drained nothing. Gating the
      // claim on having processed something withholds exactly the all-clear,
      // and leaves a sealed account describing itself as unable to tell.
      progress: {
        phase,
        processed: messagesProcessed,
        coverage,
        // One subject, whose claims are a time series over it: "still
        // arriving" on every page until the page that says "finished". Naming
        // it is what tells the host these are one claim revised rather than
        // several held, so the seal is believed instead of being outranked by
        // the pages that preceded it.
        coverageSubject: "history",
        ...(detail ? { detail } : {}),
      },
    };
  }

  /**
   * The attachment documents of a day that its deleted messages leave behind.
   *
   * An archive can hold files read before their documents were recorded. Those
   * get the first document they would have, so it goes with a message already
   * deleted and stays with one that is still there.
   */
  private retireAttachments(
    dayId: string,
    chatJid: string,
    date: string,
    emitSeq: number,
    committedSeq: number,
  ): string[] {
    for (const msg of this.store.unrecordedAttachments(chatJid, date)) {
      const file = attachmentFile(msg, this.readsVideos);
      if (!file) continue;
      const ids = attachmentDocumentIds(dayId, file.stableId);
      this.store.recordAttachmentDocuments(chatJid, date, msg.id, ids);
    }
    return this.store.retireAttachmentDocuments(chatJid, date, emitSeq, committedSeq);
  }

  /**
   * Extract text from document and image attachments in a day-chat, via the
   * shared attachment extractor: documents are parsed (PDF/DOCX/…) and images
   * are OCR'd into a child attachment doc. Mutates the parent doc to add
   * attachment markers and metadata.
   *
   * Audio is handled separately by `transcribeVoiceNotes` (rendered inline as
   * the message transcript, not as a child doc), so it is excluded here. A video
   * has no text, and is downloaded only for its still. Whether an `image/*` is admitted, and whether OCR
   * actually runs, is governed by the resolved attachment config and the
   * gateway's OCR backend availability — the same path Gmail/Outlook/Drive use.
   *
   * A picture no text was read from becomes a child of its own too, holding
   * the line `describe` writes, when the host's `pictures` finds it worth
   * keeping. It has the id its text would have, so text read on a later retry
   * replaces the line in place.
   *
   * `published` holds the documents the day's files went out as before, and
   * `record` is told which documents each message's file went out as, so they
   * can be deleted with the message.
   */
  private async extractMediaAttachments(
    parentDoc: DocumentInput,
    messages: StoredMessage[],
    mediaBudget: MediaAttemptBudget,
    describe: (msg: StoredMessage) => string,
    published: ReadonlyMap<string, ReadonlySet<string>>,
    record: (msg: StoredMessage, documents: DocumentInput[]) => void,
  ): Promise<DocumentInput[]> {
    if (!this.attachmentConfig.enabled || !this.extractAttachment || !this.downloadMedia) {
      return [];
    }

    const attachmentInfos: AttachmentInfo[] = [];
    const attachmentDocs: DocumentInput[] = [];
    const describedDocs: DocumentInput[] = [];
    const now = Math.floor(Date.now() / 1000);
    const numberOf = attachmentNumbering(parentDoc.externalId, messages, published);

    for (const msg of messages) {
      const file = attachmentFile(msg, this.readsVideos);
      if (!file) continue;
      const { filename, fileLength, mimeType } = file;
      const seq = numberOf(msg, file);
      const attachmentId = deriveAttachmentStableId(filename, fileLength, mimeType, seq);
      const externalId = attachmentDocumentIds(parentDoc.externalId, attachmentId)[0]!;
      const childMeta = childMetaOf(msg, file, seq);
      const info = (reason?: AttachmentInfo["reason"]): void => {
        attachmentInfos.push({
          filename,
          mimeType,
          size: fileLength,
          extracted: !reason,
          reason,
          // A picture's own document holds no text, so its marker names it.
          ...(reason && this.pictures?.isDescribed(externalId) ? { attachmentId } : {}),
        });
      };

      // Terminal: the media is gone / never extractable. Render the placeholder
      // without re-downloading on every re-render of the day.
      if (msg.mediaState === "unavailable") {
        info("unavailable");
        continue;
      }
      if (msg.mediaState === "empty") {
        info("no-text");
        continue;
      }

      const check = shouldExtractAttachment(mimeType, fileLength, this.attachmentConfig);
      if (!check.extract) {
        // We will never extract this type/size → terminal so the retry sweep
        // stops re-arming it; the specific reason is still surfaced.
        info(check.reason);
        this.advanceMediaLifecycle(msg, {
          kind: "terminal",
          error: check.reason ?? "not-extractable",
        });
        continue;
      }

      // No decryption descriptors → unfetchable; terminal.
      if (!hasDownloadKeys(msg)) {
        info("download-failed");
        this.advanceMediaLifecycle(msg, { kind: "terminal", error: "no-decryption-keys" });
        continue;
      }

      if (!this.shouldAttemptAttachment(msg, now)) {
        info(msg.mediaState === "pending" ? "extraction-failed" : undefined);
        continue;
      }

      if (!this.acquireMediaAttempt(msg, mediaBudget)) {
        info("extraction-failed");
        continue;
      }

      try {
        const dl = await this.downloadMedia(msg);
        if (dl.kind !== "ok") {
          // Terminal CDN/phone failure renders an explicit `unavailable`; a
          // transient one keeps the retriable `download-failed` and backs off.
          info(dl.kind === "terminal" ? "unavailable" : "download-failed");
          this.advanceMediaLifecycle(msg, { kind: dl.kind, error: dl.error });
          continue;
        }

        const { result, describe: worthDescribing } = await readAttachmentWithPicture(
          { extractAttachment: this.extractAttachment, pictures: this.pictures },
          {
            externalId,
            data: dl.data,
            mimeType,
            maxTextLength: this.attachmentConfig.maxTextLength,
          },
        );
        if (worthDescribing) {
          const described = buildMediaAttachmentDocument(parentDoc, filename, {
            ...childMeta,
            description: describe(msg),
          });
          record(msg, [described]);
          describedDocs.push(described);
        }
        if (!result) {
          // Downloaded but the extractor produced nothing (e.g. no OCR model
          // assigned yet, or the backend was down) — processing gap, not a lost
          // blob: retry indefinitely until the capability is present.
          info("extraction-failed");
          this.advanceMediaLifecycle(msg, { kind: "process-failed", error: "extraction-failed" });
          continue;
        }
        if (result.noText) {
          info("no-text");
          this.advanceMediaLifecycle(msg, { kind: "empty" });
          continue;
        }

        const read = buildAttachmentDocuments(parentDoc, filename, result, childMeta);
        record(msg, read);
        attachmentDocs.push(...read);
        if (result.extra?.ocrIncomplete === true) {
          // Keep the useful native PDF text, but leave the media enrolled for
          // retry so its scanned pages can be filled in after OCR recovers.
          info("extraction-failed");
          this.advanceMediaLifecycle(msg, {
            kind: "process-failed",
            error: "ocr-incomplete",
          });
        } else {
          info();
          this.advanceMediaLifecycle(msg, { kind: "extracted" });
        }
      } catch (err) {
        // Durable media retries independently of the page cursor, so a
        // transient processor outage must not hold primary messages hostage.
        // Legacy rows lack that lifecycle and retain the old page retry.
        if (isTransientSyncError(err)) {
          if (msg.mediaState === undefined) throw err;
          info("extraction-failed");
          this.advanceMediaLifecycle(msg, {
            kind: "process-failed",
            error: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
        log.warn(
          `Failed to extract WhatsApp attachment ${filename}: ${err instanceof Error ? err.message : String(err)}`,
        );
        info("extraction-failed");
        this.advanceMediaLifecycle(msg, {
          kind: "process-failed",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (attachmentInfos.length > 0) {
      parentDoc.content += formatAttachmentMarkers(attachmentInfos);
      parentDoc.metadata.extra = { ...parentDoc.metadata.extra, attachments: attachmentInfos };
    }

    return withDescribedPictures(attachmentDocs, describedDocs);
  }

  /**
   * Transcribe the voice notes in a day-chat, mutating each message's
   * `transcript` in place (so the normalizer can render it inline) and
   * persisting the outcome via the media lifecycle (so re-emits don't
   * re-transcribe and failures retry on a backoff — see {@link MediaState}).
   *
   * - `pending` notes are transcribed once their backoff window has elapsed.
   * - `done`/`empty`/`unavailable` notes are skipped (the cached transcript, or
   *   the `unavailable` placeholder, renders without re-downloading).
   * - Legacy notes (no `mediaState`) keep the prior opportunistic behavior:
   *   transcribed when their day is drained if never transcribed, and not
   *   enrolled into active retry by a single drained failure.
   * - A failed re-download keeps any existing transcript rather than losing it.
   */
  private async transcribeVoiceNotes(
    messages: StoredMessage[],
    mediaBudget: MediaAttemptBudget,
    participants: TranscriptionPerson[],
    lidPhoneMap: Map<string, string>,
    contactIndex: ContactIndex,
  ): Promise<void> {
    if (!this.transcribeAudio || !this.downloadMedia) return;
    const now = Math.floor(Date.now() / 1000);

    for (const msg of messages) {
      if (msg.type !== "audio" || !msg.media?.isVoiceNote) continue;
      // Every voice note the pass does not transcribe renders with the reason
      // from what the store already knows; an attempt below revises it.
      msg.transcription = placeholderStateFor(msg);
      if (!this.shouldAttemptVoiceNote(msg, now)) continue;
      // Can't fetch without decryption descriptors (e.g. an imported message
      // that only carries metadata) — terminal for enrolled notes.
      if (!msg.media.mediaKey || (!msg.media.url && !msg.media.directPath)) {
        this.advanceMediaLifecycle(msg, { kind: "terminal", error: "no-decryption-keys" });
        msg.transcription = "audio-unavailable";
        continue;
      }

      if (!this.acquireMediaAttempt(msg, mediaBudget)) continue;

      try {
        const dl = await this.downloadMedia(msg);
        if (dl.kind !== "ok") {
          // Keep any existing transcript; back off (transient) or give up
          // (terminal) per the CDN/phone signal.
          this.advanceMediaLifecycle(msg, { kind: dl.kind, error: dl.error });
          msg.transcription = dl.kind === "terminal" ? "audio-unavailable" : "awaiting";
          continue;
        }
        const result = await this.transcribeAudio(dl.data, msg.media.mimetype ?? "audio/ogg", {
          context: {
            purpose: "source-audio",
            speaker: msg.fromMe
              ? { isSelf: true }
              : {
                  identifiers: whatsappPersonIdentifiers(
                    msg.senderJid,
                    this.id,
                    lidPhoneMap,
                    contactIndex,
                  ),
                },
            conversation: { sourceId: this.id, threadId: msg.chatJid },
            participants,
            recordedAt: new Date(msg.timestamp * 1000).toISOString(),
          },
        });
        // `null` = no transcriber assigned yet, or the gateway model was down.
        // The audio downloaded fine, so this is a processing gap, not a lost
        // blob — retry indefinitely (it'll transcribe once a model is present),
        // never give up; don't clobber an existing transcript.
        if (result === null) {
          this.advanceMediaLifecycle(msg, {
            kind: "process-failed",
            error: TRANSCRIBER_UNAVAILABLE,
          });
          msg.transcription = "transcriber-unavailable";
          continue;
        }
        // A transcriber that hears nothing where words were heard before says
        // nothing about the note: the words it already has stay.
        const text = result.text.trim() || (msg.transcript ?? "");
        msg.transcript = text;
        msg.mediaState = text === "" ? "empty" : "done";
        msg.transcription = text === "" ? "no-speech" : undefined;
        this.advanceMediaLifecycle(msg, { kind: "transcribed", text });
      } catch (err) {
        // The same bytes decode the same way, so the note is given up on
        // until a resync.
        if (err instanceof AudioUnreadableError) {
          this.advanceMediaLifecycle(msg, { kind: "terminal", error: AUDIO_UNREADABLE });
          msg.transcription = "audio-unreadable";
          continue;
        }
        // Durable media retries independently of the page cursor, so a
        // transient processor outage must not hold primary messages hostage.
        // Legacy rows lack that lifecycle and retain the old page retry.
        msg.transcription = "awaiting";
        if (isTransientSyncError(err)) {
          if (msg.mediaState === undefined) throw err;
          this.advanceMediaLifecycle(msg, {
            kind: "process-failed",
            error: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
        log.warn(
          `Failed to transcribe voice note ${msg.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
        this.advanceMediaLifecycle(msg, {
          kind: "process-failed",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /**
   * Whether to attempt a voice note this drain. `pending` notes are gated by the
   * backoff clock so an unrelated re-render of the day doesn't bypass it; legacy
   * notes (no `mediaState`) are attempted only if never transcribed.
   */
  private shouldAttemptVoiceNote(msg: StoredMessage, now: number): boolean {
    switch (msg.mediaState) {
      case "done":
      case "empty":
      case "unavailable":
        return false;
      case "pending":
        return (msg.mediaNextAttempt ?? 0) <= now;
      default: // legacy row, no lifecycle yet
        return msg.transcript === undefined;
    }
  }

  /** Honor attachment retry backoff while still allowing legacy one-shot work. */
  private shouldAttemptAttachment(msg: StoredMessage, now: number): boolean {
    switch (msg.mediaState) {
      case "done":
      case "empty":
      case "unavailable":
        return false;
      case "pending":
        return (msg.mediaNextAttempt ?? 0) <= now;
      default:
        return true;
    }
  }

  /**
   * Admit one expensive download+processing pipeline. Media left out stays
   * due, untouched, for a later page.
   */
  private acquireMediaAttempt(msg: StoredMessage, budget: MediaAttemptBudget): boolean {
    if (msg.mediaState !== "pending") return true;
    if (budget.remaining <= 0) return false;
    budget.remaining -= 1;
    budget.attempted.push({ chatJid: msg.chatJid, id: msg.id });
    return true;
  }

  /**
   * Persist a media attempt's outcome. Successes always persist (they cache the
   * result); failures advance the lifecycle only for media already enrolled in
   * it (`mediaState` set), so legacy rows keep their pre-existing behavior and a
   * single drained failure doesn't enroll the whole archive after an upgrade.
   */
  private advanceMediaLifecycle(msg: StoredMessage, outcome: MediaOutcome): void {
    const isFailure =
      outcome.kind === "transient" ||
      outcome.kind === "process-failed" ||
      outcome.kind === "terminal";
    if (isFailure && msg.mediaState === undefined) return;
    this.store.recordMediaOutcome(msg.chatJid, msg.id, outcome);
  }
}

/**
 * Why a voice note has no spoken text to render, from what the store holds
 * before this drain attempts it. A transcribed note has nothing to explain;
 * a note that is gone is explained by the normalizer from its state; the
 * rest is a transcript still to come, either because no attempt has succeeded
 * yet or because the last attempt found no transcriber.
 */
function placeholderStateFor(msg: StoredMessage): StoredMessage["transcription"] {
  if (msg.transcript !== undefined) return msg.transcript.trim() === "" ? "no-speech" : undefined;
  if (msg.mediaState === "unavailable") return undefined;
  return msg.mediaLastError === TRANSCRIBER_UNAVAILABLE ? "transcriber-unavailable" : "awaiting";
}
