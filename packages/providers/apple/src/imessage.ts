// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, statSync } from "node:fs";
import { setImmediate as nextTurn } from "node:timers/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createLogger,
  resolveAttachmentConfig,
  shouldExtractAttachment,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  formatAttachmentMarkers,
  deriveAttachmentStableId,
  assignAttachmentSeqs,
  computeContentHash,
  transcriptionSyncIssues,
  isFileOfContent,
  AUDIO_TOO_LARGE,
  AUDIO_UNREADABLE,
  MAX_TRANSCRIBE_AUDIO_BYTES,
  TRANSCRIBER_UNAVAILABLE,
  AudioRejectedError,
  assertNever,
} from "@omnesis/core";
import {
  SourceId,
  ProviderId,
  continuationExternalIds,
  isTransientSyncError,
} from "@omnesis/types";
import { readIMessageAttachment } from "./imessage-attachment-file.js";
import { unavailableStorePage } from "./store-unavailable.js";
import { parseAttributedBody } from "./imessage-attributed-body.js";
import {
  AUDIO_NOT_DOWNLOADED,
  IMessageTranscriptCache,
  type RejectedClipReason,
} from "./imessage-transcript-cache.js";
import { ContactNameDirectory, HandleNameIndex } from "./contact-names.js";
import {
  imessageDateToDate,
  isoToImessageNs,
  formatDateKey,
  getTapbackLabel,
  isTapback,
  isTapbackRemoval,
  normalizeDayChatParts,
  imessagePersonIdentifiers,
  buildIMessageSourceUrl,
  describeMediaAttachment,
  mediaAttachmentNoun,
  replyTargetGuid,
} from "./imessage-normalizer.js";
import { validateAppleIMessageSyncCursor } from "./imessage-types.js";
import { listIMessageChats } from "./imessage-chat-list.js";
import {
  DAY_SIGNATURE_NAMES_SEPARATOR,
  DAY_SIGNATURE_STATE_SEPARATOR,
  DayIndex,
  NO_LINKS,
  addLinkCounts,
  compareRecords,
  dayRecord,
  planVerification,
  readDayIndex,
  sameLinkCounts,
  type DayChange,
  type IMessageDayCoverage,
  type IMessageDayIndexData,
  type LinkCounts,
} from "./imessage-day-index.js";
import {
  MONTH_KEY,
  dayDateRange,
  dayOfMessage,
  dayOfCutoff,
  mergeDateRanges,
  messageDateCondition,
  messageAtOrAfterCutoff,
  messageCutoffCondition,
  monthDateRange,
  recentDateRange,
  shiftDate,
  type DateRange,
} from "./imessage-dates.js";
import { linkCounts, monthlyLinkCounts } from "./imessage-link-counts.js";
import {
  imessageAttachmentFilename,
  resolveIMessageAttachment,
  type IMessageAttachmentRow,
} from "./imessage-attachment-type.js";
import { throwOnOpenFailure } from "./db-helpers/internal.js";
import { cycleProcessedAfter, cycleProcessedBefore } from "./cycle-progress.js";
import { IMessagePreviewLedger, type PreviewLedgerEntry } from "./imessage-preview-ledger.js";
import { renderNativeThumbnail } from "./imessage-native-thumbnails.js";
import { renderIMessageThumbnail } from "./imessage-thumbnails.js";
import type { IMessageReplyTarget } from "./imessage-normalizer.js";
import type {
  AttachmentInfo,
  AttachmentExtractionConfig,
  AttachmentExtractFn,
  AudioTranscribeFn,
  ExtractionResult,
} from "@omnesis/core";
import type {
  ContentPassPage,
  PictureRenderFn,
  RenderedDocumentPreview,
  SourcePreviewSink,
  SyncCursor,
  SyncProgress,
  SyncResult,
} from "@omnesis/source-sdk";
import type { DocumentInput, FilterListItem, SyncIssue, ResyncContent } from "@omnesis/types";
import type { AppleProvider } from "./provider.js";
import type {
  AppleIMessageSyncCursor,
  IMessageMediaBackfill,
  RawIMessage,
  RawIMessageAttachment,
  ParsedIMessage,
  IMessageChatInfo,
} from "./imessage-types.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

const log = createLogger("source:apple-imessage");

const PAGE_SIZE = 500;
/**
 * Day-chats re-rendered per run for voice clips due another transcription
 * attempt. One backoff step brings every clip that failed together due at
 * once; the rest follow on later runs so one run never renders them all.
 */
const MAX_DUE_TRANSCRIPTION_DAYS_PER_RUN = 25;
/**
 * Day-chats the snapshot re-renders per run. Many days can change at once:
 * Messages downloading or offloading attachment files touches every day that
 * holds one, granting Contacts access renames every named conversation, and
 * the first sync of a cursor whose day signatures carry no message state finds
 * every day's state new. Days whose messages or files changed go first, then
 * days only restated, newest first within each; the rest follow on later runs,
 * so one run never renders them all and the collector stays responsive.
 */
const MAX_REBUILT_DAYS_PER_RUN = 200;
/**
 * Days back from today the snapshot signs again on every run, whatever else
 * it reads: Messages lets a message be edited for 15 minutes and unsent for
 * 2, and read and delivery state settle within days.
 */
const RECENT_DAYS = 7;
/**
 * Messages in older months the snapshot signs again per run, walking back
 * through the history (see `reconcileSnapshot`). A history this size or
 * smaller is signed whole on every run.
 */
const VERIFIED_MESSAGES_PER_RUN = 5000;
/** Message ROWIDs read per step when the snapshot signs the whole history. */
const FULL_PASS_ROWS_PER_STEP = 20_000;
/** Reaction ROWIDs per query reading their rows. */
const TAPBACK_LOOKUP_BATCH = 5000;
/**
 * The version of how day signatures are made. A cursor whose index was made
 * under another version is signed whole once; bump it when a signature
 * change must reach days already recorded.
 */
const DAY_INDEX_VERSION = 4;
/**
 * The version of how a voice clip renders in its day. Part of the signature of
 * every day holding one, so bumping it with `DAY_INDEX_VERSION` renders those
 * days again and no others.
 */
const VOICE_CLIP_RENDER_VERSION = 2;
/**
 * How often the ids are sent after a change and while quiet. The gateway
 * deletes a document only once several snapshots corroborate its absence,
 * so confirmations must continue after an offline gap as well.
 */
const RELIST_INTERVAL_MS = 60 * 60_000;
const RELIST_WINDOW_MS = 3 * 24 * 60 * 60_000;
const QUIET_RELIST_INTERVAL_MS = 24 * 60 * 60_000;
/**
 * Thumbnails offered per sync pass, newest first. A first sync of a long
 * history finds thousands; the rest wait in the preview ledger, due at once,
 * and later passes take the next share.
 */
const MAX_PREVIEW_OFFERS_PER_PASS = 100;
/**
 * The version of how a day-chat renders its photos, videos and PDFs. Days an
 * existing cursor rendered under an earlier version are re-rendered by the
 * media backfill (see `backfillMediaDays`); bump it when a rendering change
 * must reach days already synced.
 */
export const IMESSAGE_MEDIA_RENDER_VERSION = 1;
/**
 * Day-chats the media backfill re-renders per sync pass, newest first. Over
 * twelve thousand day-chats on a long-used Mac, so the rest follow on later
 * passes.
 */
export const MAX_MEDIA_BACKFILL_DAYS_PER_PASS = 25;
/**
 * The media backfill also stops taking days once those it took hold this many
 * photos, videos and PDFs: a file never read before costs an OCR call of most
 * of a second, and one trip's day can hold hundreds. The first day is always
 * taken, so a large day cannot stall the walk.
 */
export const MAX_MEDIA_BACKFILL_ATTACHMENTS_PER_PASS = 50;

// Messages' "Keep Messages" setting (30 Days / 1 Year / Forever, under
// Settings > Messages) prunes chat.db locally and silently once it is set to
// anything but Forever. That preference lives outside chat.db, in a plist
// this source does not read, so it can never tell whether history predating
// this install was already gone before the first sync — or whether more of
// it will vanish between syncs. The honest claim is "unknown", permanently:
// nothing observed at sync time can turn it into "complete".
const IMESSAGE_COVERAGE_DETAIL =
  "Messages can delete old conversations on its own (Settings → Messages → Keep Messages), and Omnesis removes what Messages removes, so older messages may not be here.";

/** Sync progress for a page, carrying the permanent coverage caveat above. */
function imessageProgress(
  phase: SyncProgress["phase"],
  processed: number,
  total?: number,
): SyncProgress {
  return { phase, processed, total, coverage: "unknown", detail: IMESSAGE_COVERAGE_DETAIL };
}

interface IMessageSchemaColumns {
  cacheHasAttachments: boolean;
  associatedMessageEmoji: boolean;
  replyToGuid: boolean;
  threadOriginatorGuid: boolean;
  groupTitle: boolean;
  isRead: boolean;
  isDelivered: boolean;
  dateRead: boolean;
  dateEdited: boolean;
  dateRetracted: boolean;
  chatGuid: boolean;
}

interface IMessageSnapshotReconciliation {
  documents: DocumentInput[];
  presentExternalIds?: string[];
  dayIndex: IMessageDayIndexData;
  mediaBackfill?: IMessageMediaBackfill;
}

/** A day-chat whose signature no longer matches its record. */
interface DueDay {
  key: string;
  record: string;
  change: Exclude<DayChange, "same">;
}

/** What a run of the snapshot signs: see `planSnapshot`. */
type SnapshotPlan = { months: Record<string, LinkCounts> } & (
  { full: true } | { full: false; dates: DateRange[]; verified: string | undefined }
);

/** Signature material gathered per day, finished into signatures by `signDays`. */
interface DayMaterial {
  parts: Map<string, string[]>;
  stateParts: Map<string, string[]>;
  /** Every handle a day's document names: its chat's, and its senders'. */
  handles: Map<string, Set<string>>;
}

/**
 * What reading one attachment came to: its text; a settled answer that there
 * is none to read, which a photo, video or PDF is described in place of; or a
 * failed read, which emits nothing so an earlier child survives.
 */
type AttachmentReadOutcome =
  | { kind: "text"; result: ExtractionResult }
  | { kind: "nothing-to-read"; reason: AttachmentInfo["reason"] }
  | { kind: "read-failed"; reason: AttachmentInfo["reason"] };

interface IMessageAttachmentEntry {
  raw: RawIMessageAttachment;
  filename: string;
  mimeType: string;
}

/** One day-chat as it renders: its documents, and the messages and files behind them. */
interface RenderedDay {
  parts: [DocumentInput, ...DocumentInput[]];
  dayParsed: ParsedIMessage[];
  attMap: Map<number, RawIMessageAttachment[]>;
  info: IMessageChatInfo;
}

/** A photo, video or PDF document this pass wrote, whose thumbnail may be offered. */
interface PreviewCandidate {
  key: string;
  externalId: string;
  dayKey: string;
  /** The attachment's path as chat.db stores it. */
  storedPath: string | null;
  mimeType: string;
  sentAtMs: number;
}

export interface AppleIMessageSourceOptions {
  isTranscriptionVocabularyEnabled?: () => boolean;
  sourceId: string;
  providerId: string;
  dataCutoff?: string;
  attachmentConfig?: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  /**
   * Injected speech-to-text fn (forwards to the gateway). Wired only when the
   * `stt` feature is on. When present, audio attachments are transcribed and
   * rendered inline in the conversation; when absent, audio keeps the plain
   * `[Audio: filename]` placeholder and no audio bytes are read.
   */
  transcribeAudio?: AudioTranscribeFn;
  /**
   * Collector config dir — the transcript sidecar (`transcripts.db`) is rooted
   * here so re-syncs reuse transcripts instead of re-transcribing. Undefined
   * falls back to an in-memory cache (de-dupes within a run only).
   */
  configDir?: string;
  /**
   * The collector's phone region, the last hint for normalizing a contact's
   * national-format number when matching handles to contact names.
   */
  phoneRegion?: string;
  /**
   * Where thumbnails of photos, videos and PDFs are offered (`host.previews`).
   * Without it no thumbnail is made.
   */
  previews?: SourcePreviewSink;
  /**
   * The preview ledger's file (`<stateDir>/imessage-previews.db`); in memory
   * when undefined.
   */
  previewLedgerPath?: string;
  /**
   * Thumbnails are switched off in the source's settings
   * (`documentPreviews: false`), so no `previews` sink was lent. Recorded on
   * the cursor so the pass that finds them back on fills in the thumbnails
   * written without one meanwhile.
   */
  thumbnailsSwitchedOff?: boolean;
  /** The host's small-copy maker (`host.renderPicture`); without it macOS' own tools make them. */
  renderPicture?: PictureRenderFn;
  /** Makes one thumbnail; `renderIMessageThumbnail` unless a test supplies one. */
  renderPreview?: (filePath: string, mimeType: string) => Promise<RenderedDocumentPreview | null>;
  /**
   * Messages in older months a sync signs again (see `reconcileSnapshot`);
   * `VERIFIED_MESSAGES_PER_RUN` unless a test lowers it to exercise a long
   * history with a short one.
   */
  verifiedMessagesPerRun?: number;
}

/**
 * Expand ~ in file paths to the user's home directory.
 */
function expandPath(path: string): string {
  if (path.startsWith("~/")) {
    return homedir() + path.slice(1);
  }
  return path;
}

function resolveAttachmentPath(path: string | null): string | null {
  if (!path) return null;
  if (path.startsWith("file://")) {
    try {
      return fileURLToPath(path);
    } catch {
      return path;
    }
  }
  const expanded = expandPath(path);
  if (isAbsolute(expanded)) return expanded;
  if (expanded.startsWith("Library/Messages/Attachments/")) {
    return join(homedir(), expanded);
  }
  return expanded;
}

function attachmentFileSignature(path: string | null): string {
  const resolved = resolveAttachmentPath(path);
  if (!resolved) return "no-path";
  try {
    const stat = statSync(resolved);
    return `file:${stat.size}:${stat.mtimeMs}`;
  } catch {
    return "missing";
  }
}

/**
 * Apple iMessage source.
 * Reads from ~/Library/Messages/chat.db and produces per-day-per-chat documents.
 *
 * Incremental pulls are ROWID-based, but iMessage rows are mutable and deletes
 * are physical. The source therefore also builds a full day-key snapshot at
 * the end of each cycle: the gateway prunes missing IDs, and days whose
 * content signature changed without a new ROWID are re-emitted.
 */
export class AppleIMessageSource {
  readonly id: SourceId;
  readonly providerId: ProviderId;

  readonly watchPaths: string[];

  /** Optional ISO 8601 cutoff — messages sent before this date are excluded. */
  readonly dataCutoff?: string;

  private isTranscriptionVocabularyEnabled?: () => boolean;
  private attachmentConfig: AttachmentExtractionConfig;
  private extractAttachment?: AttachmentExtractFn;
  private transcribeAudio?: AudioTranscribeFn;
  private configDir?: string;
  /** Lazily opened on first audio transcription, so a no-audio sync opens no DB. */
  private transcriptCache?: IMessageTranscriptCache;
  private schemaColumns?: IMessageSchemaColumns;
  private schemaColumnsDb?: Db;
  /** The Mac's Contacts as handle → name, rebuilt only when they change. */
  private readonly contactNames: ContactNameDirectory;
  /** This sync pass's contact names, read once at its start. */
  private names: HandleNameIndex = HandleNameIndex.empty;
  private readonly previews?: SourcePreviewSink;
  private readonly previewLedgerPath?: string;
  private readonly thumbnailsSwitchedOff: boolean;
  private readonly renderPreview: (
    filePath: string,
    mimeType: string,
  ) => Promise<RenderedDocumentPreview | null>;
  /** Opened on the first offer, so a source without previews opens nothing. */
  private previewLedger?: IMessagePreviewLedger;
  private previewLedgerFailed = false;
  /** Thumbnails offered and not answered yet. */
  private readonly unansweredPreviews = new Set<PreviewLedgerEntry>();
  /** Set once the sidecar would not open for the extraction cache; reads go uncached. */
  private extractionCacheFailed = false;
  /** The media documents this sync pass wrote, collected as its days are built. */
  private previewCandidates: PreviewCandidate[] = [];
  /**
   * Every reaction in a conversation, by the guid of the message it targets,
   * read once per conversation per sync run: a run can render hundreds of a
   * long conversation's days, and reading its reactions again for each day
   * made that cost grow with the conversation's whole history.
   */
  private readonly tapbacksByChat = new Map<string, Map<string, RawIMessage[]>>();
  private readonly verifiedMessagesPerRun: number;
  /** See `reactionIdsByTarget`. */
  private reactions:
    | { db: Db; upTo: number; byTarget: Map<string, number[]>; targetByRow: Map<number, string> }
    | undefined;

  constructor(
    private provider: AppleProvider,
    opts: AppleIMessageSourceOptions,
  ) {
    this.id = SourceId(opts.sourceId);
    this.providerId = ProviderId(opts.providerId);
    const dbPath = provider.imessageDbFilePath;
    this.watchPaths = [dbPath, `${dbPath}-wal`];
    this.dataCutoff = opts.dataCutoff;
    this.attachmentConfig = opts.attachmentConfig ?? resolveAttachmentConfig();
    this.extractAttachment = opts.extractAttachment;
    this.transcribeAudio = opts.transcribeAudio;
    this.isTranscriptionVocabularyEnabled = opts.isTranscriptionVocabularyEnabled;
    this.configDir = opts.configDir;
    this.contactNames = new ContactNameDirectory(
      () => provider.getContactsStores(),
      opts.phoneRegion,
    );
    const { renderPicture } = opts;
    const renderPreview =
      opts.renderPreview ??
      ((filePath: string, mimeType: string) =>
        renderPicture
          ? renderIMessageThumbnail(filePath, mimeType, renderPicture)
          : renderNativeThumbnail(filePath, mimeType));
    this.previews = opts.previews;
    this.renderPreview = renderPreview;
    this.previewLedgerPath = opts.previewLedgerPath;
    this.thumbnailsSwitchedOff = opts.thumbnailsSwitchedOff === true && !opts.previews;
    this.verifiedMessagesPerRun = opts.verifiedMessagesPerRun ?? VERIFIED_MESSAGES_PER_RUN;
  }

  async sync(cursor: SyncCursor | null): Promise<SyncResult> {
    try {
      return await this.syncPage(cursor);
    } finally {
      this.tapbacksByChat.clear();
    }
  }

  private async syncPage(cursor: SyncCursor | null): Promise<SyncResult> {
    const db = this.provider.getIMessageDb();
    if (!db) {
      throwOnOpenFailure(this.provider.getIMessageOpenFailure());
      return unavailableStorePage(cursor ?? { lastRowId: 0 });
    }
    this.names = this.contactNames.current();

    let state: AppleIMessageSyncCursor | null = validateAppleIMessageSyncCursor(cursor);
    const highWater = messageHighWater(db);
    if (state && state.lastRowId > highWater) {
      log.warn(
        `iMessage ROWID watermark ${state.lastRowId} exceeds database max ${highWater} — re-bootstrapping`,
      );
      state = null;
    }
    const lastRowId = state?.lastRowId ?? 0;
    const isBootstrap = lastRowId === 0;
    // A sync from no cursor is a bootstrap or a resync: clips the gateway
    // would not take before are sent again, in case it now reads them.
    if (state === null && this.transcribeAudio && this.hasTranscriptSidecar()) {
      this.getTranscriptCache().forgetRejected();
    }
    // A resync may follow a wiped source, so every thumbnail is offered again.
    this.previewCandidates = [];
    if (state === null && this.previews) this.getPreviewLedger()?.clear();

    // A sync from no cursor renders every day as this version does, so it has
    // nothing to backfill. Thumbnails switched back on after a pass that made
    // none restart the walk, so the media written meanwhile gets them.
    const mediaBackfill: IMessageMediaBackfill | undefined =
      state === null
        ? { version: IMESSAGE_MEDIA_RENDER_VERSION }
        : state.thumbnailsOff === true && this.previews
          ? undefined
          : state.mediaBackfill;
    const thumbnailsOff = this.thumbnailsSwitchedOff ? { thumbnailsOff: true } : {};

    // Convert dataCutoff to iMessage nanosecond timestamp for filtering
    const cutoffNs = this.dataCutoff ? isoToImessageNs(this.dataCutoff) : null;

    // At bootstrap with a cutoff, jump only to the row immediately before the
    // earliest post-cutoff message. This is safe even when ROWID and message
    // date are not monotonic (backup restores can append old messages with
    // high ROWIDs). If no post-cutoff messages exist, jump to the current tail.
    let effectiveLastRowId = lastRowId;
    if (lastRowId === 0 && cutoffNs !== null) {
      const cutoff = messageCutoffCondition(cutoffNs);
      const row = db
        .prepare(
          `SELECT MIN(CASE WHEN ${cutoff.sql} THEN m.ROWID END) as minRecentRowId,
                  COALESCE(MAX(m.ROWID), 0) as maxRowId
             FROM message m`,
        )
        .get(...cutoff.params) as { minRecentRowId: number | null; maxRowId: number };
      effectiveLastRowId =
        row.minRecentRowId === null ? row.maxRowId : Math.max(0, row.minRecentRowId - 1);
      if (effectiveLastRowId > 0) {
        log.debug(`Cutoff bump: safely skipping ROWIDs 1..${effectiveLastRowId}`);
      }
    }

    // Fetch new messages since last sync (no date filter — the bump above
    // handles the bulk skip; the post-fetch affectedDays filter catches
    // any anomalous high-ROWID-old-date rows from a backup restore).
    // The page is counted in rows as read, before a message read through two
    // chats of one conversation is taken once, so a page cut short by that
    // still reports that more follow.
    const rows = this.fetchMessageRows(
      db,
      "WHERE m.ROWID > ? ORDER BY m.ROWID ASC LIMIT ?",
      [effectiveLastRowId, PAGE_SIZE + 1],
      { asRead: true },
    );

    const hasMore = rows.length > PAGE_SIZE;
    const pageRows = oncePerConversation(hasMore ? rows.slice(0, PAGE_SIZE) : rows);

    // The days rendered so far and what tells where chat.db changed; a cursor
    // a release before it wrote carries full signatures instead, read once.
    const stored = readDayIndex(state?.dayIndex);
    const index = stored.days
      ? DayIndex.decode(stored)
      : DayIndex.fromSignatures(state?.lastDaySignatures ?? {});

    if (pageRows.length === 0) {
      // Only a pass that read no new message takes a share of the media
      // backfill, so a pass carrying new messages is never held up by it.
      const reconciled = await this.reconcileSnapshot(
        db,
        cutoffNs,
        index,
        stored.coverage,
        new Set<string>(),
        effectiveLastRowId,
        { progress: mediaBackfill },
      );
      const { documents, presentExternalIds } = reconciled;
      this.offerPreviews(db, true);
      return {
        documents,
        deletedExternalIds: [],
        presentExternalIds,
        issues: this.transcriptionIssues(),
        // Persist the cutoff bump so subsequent syncs don't re-scan the
        // pre-cutoff range — once we've jumped past it, we never want
        // to look back.
        cursor: {
          lastRowId: effectiveLastRowId,
          dayIndex: reconciled.dayIndex,
          mediaBackfill: reconciled.mediaBackfill,
          ...thumbnailsOff,
        } satisfies AppleIMessageSyncCursor,
        hasMore: false,
        progress: imessageProgress(isBootstrap ? "bootstrap" : "incremental", 0),
      };
    }

    const maxRowId = pageRows[pageRows.length - 1].rowId;

    // Fetch attachments from the join table for every page row. The
    // `cache_has_attachments` flag is a cache hint and can lag reality.
    const attachmentMap = this.fetchAttachmentsForMessages(
      db,
      pageRows.map((r) => r.rowId),
    );

    // Parse raw rows into ParsedIMessage
    const parsed: ParsedIMessage[] = [];
    for (const row of pageRows) {
      // Skip messages without a chat (orphaned)
      if (!row.chatIdentifier) continue;

      // Extract text
      let text = row.text ?? "";
      if (!text && row.attributedBody) {
        text = parseAttributedBody(row.attributedBody) ?? "";
      }

      const date = imessageDateToDate(row.date);
      const sender = row.isFromMe ? "You" : (row.contactId ?? "Unknown");

      // Build attachment info
      const attachments = (attachmentMap.get(row.rowId) ?? []).map((a) => ({
        guid: a.guid ?? undefined,
        filename: imessageAttachmentFilename(a),
        mimeType: a.mimeType,
        filePath: a.filename,
        totalBytes: a.totalBytes,
      }));

      // Check if this is a tapback
      let tapback: ParsedIMessage["tapback"];
      if (
        (isTapback(row.associatedMessageType) || isTapbackRemoval(row.associatedMessageType)) &&
        row.associatedMessageGuid
      ) {
        // Extract the target message guid from associated_message_guid
        // Format is "p:0/GUID" or "bp:GUID" — extract the GUID part
        const targetGuid = row.associatedMessageGuid.replace(/^(p:\d+\/|bp:)/, "");
        const label = getTapbackLabel(row.associatedMessageType, row.associatedMessageEmoji);
        if (label) {
          tapback = {
            type: label,
            targetGuid,
            emoji: row.associatedMessageEmoji ?? undefined,
            action: isTapbackRemoval(row.associatedMessageType) ? "remove" : "add",
          };
        }
      }

      parsed.push({
        rowId: row.rowId,
        guid: row.guid,
        text,
        date,
        isFromMe: !!row.isFromMe,
        isSystemMessage: !!row.isSystemMessage,
        sender,
        service: row.service ?? "iMessage",
        attachments,
        tapback,
        replyToGuid: row.replyToGuid ?? undefined,
        threadOriginatorGuid: row.threadOriginatorGuid ?? undefined,
        contactId: row.contactId ?? undefined,
        senderName: row.isFromMe ? undefined : this.names.nameFor(row.contactId),
      });
    }

    // Group by affected parent day-doc. Ordinary messages affect their own
    // day; tapback add/remove rows affect the day of their target message,
    // which may be different from the reaction row's timestamp.
    const affectedDays = new Map<string, { chatIdentifier: string; date: string }>();
    for (const row of pageRows) {
      if (!row.chatIdentifier) continue;
      const affected = this.resolveAffectedDayForRow(db, row, cutoffNs);
      if (!affected) continue;
      if (!affectedDays.has(affected.key)) {
        affectedDays.set(affected.key, {
          chatIdentifier: affected.chatIdentifier,
          date: affected.date,
        });
      }
    }

    // For each affected day+chat, get all renderable messages for that day
    // plus every tapback row targeting those messages, then rebuild the full
    // parent document and attachment child docs.
    //
    // Each day's signature is read before it is rendered and recorded as what
    // was rendered, so the snapshot at the end of the cycle renders it again
    // only if it changed since. A change in between leaves the record older
    // than the document, and the next comparison renders the day again.
    const documents: DocumentInput[] = [];
    const emittedDayKeys = new Set<string>();
    const rendered = await this.signDays(db, cutoffNs, {
      dates: [...affectedDays.values()].map(({ date }) => dayDateRange(date)),
    });
    for (const [key, { chatIdentifier, date }] of affectedDays) {
      documents.push(...(await this.buildDayDocuments(db, chatIdentifier, date, cutoffNs)));
      emittedDayKeys.add(key);
      const signature = rendered.get(key);
      if (signature !== undefined) index.set(key, dayRecord(signature));
    }

    // Queue size for this cycle: messages with ROWID > cursor at cycle
    // start. Pinned in cursor across pages so the progress bar's `total`
    // stays stable. Bootstrap counts everything (queue = all messages);
    // incremental counts just the rows added since last cursor.
    let totalMessages: number | undefined = state?.cycleQueueTotal;
    const processedBefore = cycleProcessedBefore(
      totalMessages !== undefined,
      state?.cycleProcessed,
    );
    if (totalMessages === undefined) {
      try {
        if (cutoffNs !== null) {
          const cutoff = messageCutoffCondition(cutoffNs);
          const countRow = db
            .prepare(`SELECT COUNT(*) as count FROM message m WHERE m.ROWID > ? AND ${cutoff.sql}`)
            .get(lastRowId, ...cutoff.params) as { count: number };
          totalMessages = countRow.count;
        } else {
          const countRow = db
            .prepare("SELECT COUNT(*) as count FROM message WHERE ROWID > ?")
            .get(lastRowId) as { count: number };
          totalMessages = countRow.count;
        }
      } catch {
        // ignore
      }
    }

    // Snapshot reconciliation once the cursor has caught up to the tail: find
    // the days that changed without a new ROWID (an edit, an unsend, a
    // deletion, an attachment file arriving, a contact renamed in the Mac's
    // Contacts), re-emit them, and list every current id for the gateway.
    let presentExternalIds: string[] | undefined;
    this.recordRenderedDayParts(index);
    let dayIndex: IMessageDayIndexData = {
      ...index.encode(),
      ...(stored.coverage && { coverage: { ...stored.coverage, unsent: true } }),
    };
    if (!hasMore) {
      const reconciled = await this.reconcileSnapshot(
        db,
        cutoffNs,
        index,
        stored.coverage,
        emittedDayKeys,
        maxRowId,
      );
      documents.push(...reconciled.documents);
      ({ presentExternalIds, dayIndex } = reconciled);
    }

    // Counted in messages, the unit of the total: a message read through
    // several chats is one row read.
    const messagesRead = new Set(pageRows.map((row) => row.rowId)).size;
    const processed =
      totalMessages !== undefined
        ? cycleProcessedAfter(processedBefore, messagesRead, totalMessages)
        : messagesRead;

    log.info(
      `Sync produced ${documents.length} docs from ${pageRows.length} messages (${isBootstrap ? "bootstrap" : "incremental"}, hasMore: ${hasMore}, snapshot: ${presentExternalIds?.length ?? "unchanged"})`,
    );
    this.offerPreviews(db, !hasMore);

    return {
      documents,
      deletedExternalIds: [], // iMessage hard-deletes rows; snapshot path catches them gateway-side
      presentExternalIds,
      issues: hasMore ? undefined : this.transcriptionIssues(),
      cursor: {
        lastRowId: maxRowId,
        cycleQueueTotal: hasMore ? totalMessages : undefined,
        cycleProcessed: hasMore && totalMessages !== undefined ? processed : undefined,
        dayIndex,
        mediaBackfill,
        ...thumbnailsOff,
      } satisfies AppleIMessageSyncCursor,
      hasMore,
      progress: imessageProgress(
        isBootstrap ? "bootstrap" : "incremental",
        processed,
        totalMessages !== undefined && totalMessages > 0 ? totalMessages : undefined,
      ),
    };
  }

  /**
   * Every chat Messages holds, with its members, for the list a filter reads.
   * Throws while `chat.db` cannot be opened: an empty list would read as an
   * account that has no chats.
   */
  listChats(): FilterListItem[] {
    const db = this.provider.getIMessageDb();
    if (!db) {
      throwOnOpenFailure(this.provider.getIMessageOpenFailure());
      throw new Error("The Messages database is not available");
    }
    return listIMessageChats(db, this.id);
  }

  /**
   * Fetch the participant roster (handle id strings — phones/emails) for a
   * chat, keyed by `chat.chat_identifier`, memoised per sync run via
   * `cache`. Lists every member of a group chat as a participant, including
   * those who sent nothing that day. Self is naturally excluded — `handle`
   * rows are the other parties; the local account is `message.is_from_me`,
   * never a handle row. Ordered for a deterministic participant list.
   */
  private fetchChatRoster(db: Db, chatIdentifier: string, cache: Map<string, string[]>): string[] {
    const cached = cache.get(chatIdentifier);
    if (cached) return cached;
    const rows = db
      .prepare(
        `SELECT DISTINCT h.id as handle
           FROM chat c
           JOIN chat_handle_join chj ON chj.chat_id = c.ROWID
           JOIN handle h ON h.ROWID = chj.handle_id
          WHERE c.chat_identifier = ? AND h.id IS NOT NULL
          ORDER BY h.id ASC`,
      )
      .all(chatIdentifier) as { handle: string }[];
    const handles = rows.map((r) => r.handle).filter((h) => h.length > 0);
    cache.set(chatIdentifier, handles);
    return handles;
  }

  private getSchemaColumns(db: Db): IMessageSchemaColumns {
    if (this.schemaColumns && this.schemaColumnsDb === db) return this.schemaColumns;
    const rows = db.prepare("PRAGMA table_info(message)").all() as { name: string }[];
    const names = new Set(rows.map((r) => r.name));
    // chat.guid has been in chat.db since the first release, but introspect it
    // like the rest so a stripped fixture or an odd schema never fails the query.
    const chatNames = new Set(
      (db.prepare("PRAGMA table_info(chat)").all() as { name: string }[]).map((r) => r.name),
    );
    this.schemaColumns = {
      isRead: names.has("is_read"),
      isDelivered: names.has("is_delivered"),
      dateRead: names.has("date_read"),
      dateEdited: names.has("date_edited"),
      dateRetracted: names.has("date_retracted"),
      chatGuid: chatNames.has("guid"),
      cacheHasAttachments: names.has("cache_has_attachments"),
      associatedMessageEmoji: names.has("associated_message_emoji"),
      replyToGuid: names.has("reply_to_guid"),
      threadOriginatorGuid: names.has("thread_originator_guid"),
      groupTitle: names.has("group_title"),
    };
    this.schemaColumnsDb = db;
    return this.schemaColumns;
  }

  /**
   * Message rows joined to their chat, once per message and conversation
   * (`oncePerConversation`), or every joined row with `asRead`.
   */
  private fetchMessageRows(
    db: Db,
    whereClause: string,
    params: ReadonlyArray<number | string>,
    opts: { asRead?: boolean } = {},
  ): RawIMessage[] {
    const columns = this.getSchemaColumns(db);
    const sql = `SELECT
        m.ROWID as rowId,
        m.guid,
        m.text,
        m.attributedBody,
        m.date,
        m.is_from_me as isFromMe,
        m.is_system_message as isSystemMessage,
        m.handle_id as handleId,
        m.service,
        ${
          columns.cacheHasAttachments
            ? "m.cache_has_attachments"
            : "EXISTS (SELECT 1 FROM message_attachment_join maj2 WHERE maj2.message_id = m.ROWID)"
        } as cacheHasAttachments,
        m.associated_message_guid as associatedMessageGuid,
        m.associated_message_type as associatedMessageType,
        ${
          columns.associatedMessageEmoji ? "m.associated_message_emoji" : "NULL"
        } as associatedMessageEmoji,
        ${columns.replyToGuid ? "m.reply_to_guid" : "NULL"} as replyToGuid,
        ${
          columns.threadOriginatorGuid ? "m.thread_originator_guid" : "NULL"
        } as threadOriginatorGuid,
        ${columns.groupTitle ? "m.group_title" : "NULL"} as groupTitle,
        c.ROWID as chatRowId,
        ${columns.isRead ? "m.is_read" : "NULL"} as isRead,
        ${columns.isDelivered ? "m.is_delivered" : "NULL"} as isDelivered,
        ${columns.dateRead ? "m.date_read" : "NULL"} as dateRead,
        ${columns.dateEdited ? "m.date_edited" : "NULL"} as dateEdited,
        ${columns.dateRetracted ? "m.date_retracted" : "NULL"} as dateRetracted,
        ${columns.chatGuid ? "c.guid" : "NULL"} as chatGuid,
        c.chat_identifier as chatIdentifier,
        c.display_name as chatDisplayName,
        c.style as chatStyle,
        COALESCE(hc.handleCount, 0) as chatHandleCount,
        h.id as contactId
      FROM message m
      LEFT JOIN handle h ON m.handle_id = h.ROWID
      LEFT JOIN chat_message_join cmj ON m.ROWID = cmj.message_id
      LEFT JOIN chat c ON cmj.chat_id = c.ROWID
      LEFT JOIN (
        SELECT chat_id, COUNT(DISTINCT handle_id) AS handleCount
        FROM chat_handle_join
        GROUP BY chat_id
      ) hc ON hc.chat_id = c.ROWID
      ${whereClause}`;
    const rows = db.prepare(sql).all(...params) as RawIMessage[];
    return opts.asRead ? rows : oncePerConversation(rows);
  }

  /**
   * Fetch attachment rows for a batch of message ROWIDs and group them by
   * `messageRowId`. Returns an empty map when `rowIds` is empty (avoids
   * binding an empty IN list).
   */
  private fetchAttachmentsForMessages(
    db: Db,
    rowIds: ReadonlyArray<number>,
  ): Map<number, RawIMessageAttachment[]> {
    const result = new Map<number, RawIMessageAttachment[]>();
    if (rowIds.length === 0) return result;
    for (let offset = 0; offset < rowIds.length; offset += PAGE_SIZE) {
      const batch = rowIds.slice(offset, offset + PAGE_SIZE);
      const placeholders = batch.map(() => "?").join(",");
      const attRows = db
        .prepare(
          `SELECT
             a.ROWID as attachmentRowId,
             a.guid as guid,
             maj.message_id as messageRowId,
             a.filename,
             a.mime_type as mimeType,
             a.uti as uti,
             a.transfer_name as transferName,
             a.total_bytes as totalBytes
           FROM message_attachment_join maj
           JOIN attachment a ON maj.attachment_id = a.ROWID
           WHERE maj.message_id IN (${placeholders})
           ORDER BY maj.message_id ASC, a.ROWID ASC`,
        )
        .all(...batch) as IMessageAttachmentRow[];
      for (const row of attRows) {
        const att = resolveIMessageAttachment(row);
        if (!result.has(att.messageRowId)) result.set(att.messageRowId, []);
        result.get(att.messageRowId)!.push(att);
      }
    }
    return result;
  }

  private resolveAffectedDayForRow(
    db: Db,
    row: RawIMessage,
    cutoffNs: number | null,
  ): { key: string; chatIdentifier: string; date: string } | null {
    let docRow = row;
    if (isTapback(row.associatedMessageType) || isTapbackRemoval(row.associatedMessageType)) {
      const targetGuid = normalizeAssociatedMessageGuid(row.associatedMessageGuid);
      if (!targetGuid) return null;
      const targetRows = this.fetchMessageRows(
        db,
        "WHERE m.guid = ? AND c.chat_identifier IS NOT NULL LIMIT 1",
        [targetGuid],
      );
      const target = targetRows[0];
      if (!target || !isRenderableMessageRow(target)) return null;
      docRow = target;
    }

    if (cutoffNs !== null && !messageAtOrAfterCutoff(docRow.date, cutoffNs)) return null;

    const date = formatDateKey(imessageDateToDate(docRow.date));
    const key = `${docRow.chatIdentifier}:${date}`;
    return { key, chatIdentifier: docRow.chatIdentifier, date };
  }

  private chatInfoFromRow(
    db: Db,
    row: RawIMessage,
    rosterCache: Map<string, string[]>,
  ): IMessageChatInfo {
    // Derive isGroup from `COUNT(DISTINCT handle_id)` rather than chat.style —
    // Apple's style constants flipped meaning across macOS versions.
    const isGroup = row.chatHandleCount > 1;
    const participantHandles = isGroup
      ? this.fetchChatRoster(db, row.chatIdentifier, rosterCache)
      : undefined;
    return {
      chatIdentifier: row.chatIdentifier,
      displayName: row.chatDisplayName,
      isGroup,
      service: row.service ?? "iMessage",
      chatGuid: row.chatGuid ?? undefined,
      participantHandles,
      handleNames: this.handleNames(participantHandles ?? [row.chatIdentifier]),
    };
  }

  /** The contact names of these handles, for the ones a single card names. */
  private handleNames(handles: readonly string[]): Record<string, string> | undefined {
    let names: Record<string, string> | undefined;
    for (const handle of handles) {
      const name = this.names.nameFor(handle);
      if (name) (names ??= {})[handle] = name;
    }
    return names;
  }

  /**
   * The contact-names part of a day signature: every handle the day renders
   * or mentions that a contact names, with that name. `undefined` when none
   * is named, so a Mac without Contacts keeps the signatures it had.
   */
  private namesSignature(handles: ReadonlySet<string> | undefined): string | undefined {
    if (!handles) return undefined;
    const named: string[] = [];
    for (const handle of handles) {
      const name = this.names.nameFor(handle);
      if (name) named.push(`${handle}\u0000${name}`);
    }
    return named.length > 0 ? computeContentHash(named.sort().join("\n")) : undefined;
  }

  /**
   * How many documents each day rendered since the index last took them, and
   * each attachment child made for it, was written as, by the `externalId`
   * of the first. An attachment whose read failed made no child and is not
   * named, so the index keeps the count of the child an earlier read left.
   */
  private readonly renderedDayParts = new Map<string, number>();

  /** Record in the index how many documents each day and attachment just rendered takes. */
  private recordRenderedDayParts(index: DayIndex): void {
    for (const [key, parts] of this.renderedDayParts) index.setParts(key, parts);
    this.renderedDayParts.clear();
  }

  /**
   * A day's documents: the conversation, as one document or as the parts of
   * a day too long for one, then its attachments.
   */
  private async buildDayDocuments(
    db: Db,
    chatIdentifier: string,
    date: string,
    cutoffNs: number | null,
  ): Promise<DocumentInput[]> {
    const day = await this.renderDay(db, chatIdentifier, date, cutoffNs, { transcribe: true });
    if (!day) return [];
    this.renderedDayParts.set(day.parts[0].externalId, day.parts.length);
    // Every attachment of the day hangs from its first document.
    const attachmentDocs = await this.extractAttachments(
      day.parts[0],
      day.dayParsed,
      day.attMap,
      day.info,
    );
    return [...day.parts, ...attachmentDocs];
  }

  /**
   * One day's conversation documents and the messages behind them, or null
   * when nothing of the day renders. Without `transcribe`, a voice clip is
   * left as a mention: only for a caller that does not store the documents.
   */
  private async renderDay(
    db: Db,
    chatIdentifier: string,
    date: string,
    cutoffNs: number | null,
    { transcribe }: { transcribe: boolean },
  ): Promise<RenderedDay | null> {
    // Reading chat.db is synchronous; giving the event loop a turn before each
    // day keeps the collector answering the gateway through a long run.
    await nextTurn();
    const rosterCache = new Map<string, string[]>();
    const { rows, attMap } = this.fetchRenderableRowsForDay(db, chatIdentifier, date, cutoffNs);
    if (rows.length === 0) return null;

    // The chat the day's first message was read through, whichever path
    // renders the day, so a conversation split over two chat rows renders the
    // same each time.
    const info = this.chatInfoFromRow(db, rows[0], rosterCache);
    const tapbackRows = this.fetchTapbacksForTargets(
      db,
      chatIdentifier,
      rows.map((r) => r.guid),
    );
    const dayParsed = [...rows, ...tapbackRows]
      .map((row) => this.parseMessageRow(row, attMap))
      .filter((msg): msg is ParsedIMessage => msg !== null);

    if (dayParsed.length === 0) return null;

    // Transcribe voice clips inline before rendering, so the spoken text lands
    // in the conversation document and is searchable.
    if (transcribe) await this.transcribeDayAudio(dayParsed, info, `${chatIdentifier}:${date}`);

    const parts = normalizeDayChatParts(
      date,
      dayParsed,
      info,
      this.providerId,
      this.id,
      this.isTranscriptionVocabularyEnabled?.() === true,
      this.fetchReplyTargets(db, chatIdentifier, dayParsed, cutoffNs),
    );
    const [first, ...rest] = parts;
    return first ? { parts: [first, ...rest], dayParsed, attMap, info } : null;
  }

  /**
   * The messages of other days that this day's replies answer, by guid: when
   * each was written and by whom. A target that is gone, in another
   * conversation or older than the cutoff is left out, since no document
   * holds it.
   */
  private fetchReplyTargets(
    db: Db,
    chatIdentifier: string,
    dayMessages: readonly ParsedIMessage[],
    cutoffNs: number | null,
  ): Map<string, IMessageReplyTarget> {
    const onDay = new Set(dayMessages.map((msg) => msg.guid));
    const wanted = new Set<string>();
    for (const msg of dayMessages) {
      const guid = msg.tapback ? undefined : replyTargetGuid(msg);
      if (guid && !onDay.has(guid)) wanted.add(guid);
    }
    const targets = new Map<string, IMessageReplyTarget>();
    for (const row of this.fetchReplyTargetRows(db, [...wanted], cutoffNs).values()) {
      if (row.chatIdentifier !== chatIdentifier) continue;
      targets.set(row.guid, { date: imessageDateToDate(row.date), isFromMe: !!row.isFromMe });
    }
    return targets;
  }

  private fetchRenderableRowsForDay(
    db: Db,
    chatIdentifier: string,
    date: string,
    cutoffNs: number | null,
  ): { rows: RawIMessage[]; attMap: Map<number, RawIMessageAttachment[]> } {
    const rows = this.fetchRowsDated(
      db,
      dayDateRange(date),
      "ORDER BY m.ROWID ASC",
      chatIdentifier,
    ).filter(
      (row) =>
        isRenderableMessageRow(row) &&
        (cutoffNs === null || messageAtOrAfterCutoff(row.date, cutoffNs)),
    );
    return {
      rows,
      attMap: this.fetchAttachmentsForMessages(
        db,
        rows.map((r) => r.rowId),
      ),
    };
  }

  /**
   * The reactions targeting these messages of one conversation, in the order
   * Messages recorded them.
   */
  private fetchTapbacksForTargets(
    db: Db,
    chatIdentifier: string,
    targetGuids: ReadonlyArray<string>,
  ): RawIMessage[] {
    if (targetGuids.length === 0) return [];
    const byTarget = this.tapbacksInChat(db, chatIdentifier);
    const rows: RawIMessage[] = [];
    for (const guid of new Set(targetGuids)) rows.push(...(byTarget.get(guid) ?? []));
    return rows.sort((a, b) => a.date - b.date || a.rowId - b.rowId);
  }

  private tapbacksInChat(db: Db, chatIdentifier: string): Map<string, RawIMessage[]> {
    const cached = this.tapbacksByChat.get(chatIdentifier);
    if (cached) return cached;
    const byTarget = new Map<string, RawIMessage[]>();
    const rows = this.fetchMessageRows(
      db,
      `WHERE c.chat_identifier = ?
         AND (
           (m.associated_message_type >= 2000 AND m.associated_message_type <= 2006)
           OR (m.associated_message_type >= 3000 AND m.associated_message_type <= 3006)
         )
       ORDER BY m.date ASC, m.ROWID ASC`,
      [chatIdentifier],
    );
    for (const row of rows) {
      const targetGuid = normalizeAssociatedMessageGuid(row.associatedMessageGuid);
      if (targetGuid === null) continue;
      const forTarget = byTarget.get(targetGuid);
      if (forTarget) forTarget.push(row);
      else byTarget.set(targetGuid, [row]);
    }
    this.tapbacksByChat.set(chatIdentifier, byTarget);
    return byTarget;
  }

  private parseMessageRow(
    row: RawIMessage,
    attMap: Map<number, RawIMessageAttachment[]>,
  ): ParsedIMessage | null {
    if (!row.chatIdentifier) return null;

    let text = row.text ?? "";
    if (!text && row.attributedBody) {
      text = parseAttributedBody(row.attributedBody) ?? "";
    }

    const attachments = (attMap.get(row.rowId) ?? []).map((a) => ({
      guid: a.guid ?? undefined,
      filename: imessageAttachmentFilename(a),
      mimeType: a.mimeType,
      filePath: a.filename,
      totalBytes: a.totalBytes,
    }));

    let tapback: ParsedIMessage["tapback"];
    if (isTapback(row.associatedMessageType) || isTapbackRemoval(row.associatedMessageType)) {
      const targetGuid = normalizeAssociatedMessageGuid(row.associatedMessageGuid);
      const label = getTapbackLabel(row.associatedMessageType, row.associatedMessageEmoji);
      if (targetGuid && label) {
        tapback = {
          type: label,
          targetGuid,
          emoji: row.associatedMessageEmoji ?? undefined,
          action: isTapbackRemoval(row.associatedMessageType) ? "remove" : "add",
        };
      }
    }

    return {
      rowId: row.rowId,
      guid: row.guid,
      text,
      date: imessageDateToDate(row.date),
      isFromMe: !!row.isFromMe,
      isSystemMessage: !!row.isSystemMessage,
      sender: row.isFromMe ? "You" : (row.contactId ?? "Unknown"),
      service: row.service ?? "iMessage",
      attachments,
      tapback,
      replyToGuid: row.replyToGuid ?? undefined,
      threadOriginatorGuid: row.threadOriginatorGuid ?? undefined,
      contactId: row.contactId ?? undefined,
      senderName: row.isFromMe ? undefined : this.names.nameFor(row.contactId),
      ...messageStateFields(row),
    };
  }

  /**
   * The full signature of each day-chat in `scope`: every day-chat in the
   * database, or every one dated within the given UTC date ranges. A day's
   * signature is `content[~state][+names]`:
   *
   * - content: its messages (text, sender, chat name and members), the
   *   reactions to them wherever and whenever they were sent, and its
   *   attachments, down to each file's size and modification time on disk;
   * - state: its messages' read, delivery, edit and unsend state;
   * - names: the contact names of the handles it shows.
   *
   * The whole database is read a slice of ROWIDs at a time and ranges one at
   * a time, with a turn for the event loop before each, so a long history
   * does not hold the collector up.
   */
  private async signDays(
    db: Db,
    cutoffNs: number | null,
    scope: "all" | { dates: DateRange[] },
  ): Promise<Map<string, string>> {
    const material: DayMaterial = { parts: new Map(), stateParts: new Map(), handles: new Map() };
    const rosterCache = new Map<string, string[]>();
    if (scope === "all") {
      const maxRowId = getMaxMessageRowId(db);
      const batchEnd = db.prepare(`
        SELECT MAX(ROWID) AS rowId FROM (
          SELECT ROWID FROM message WHERE ROWID > ? AND ROWID <= ?
          ORDER BY ROWID LIMIT ?
        )
      `);
      // Pruning and restores can leave large ROWID gaps. Step over actual
      // messages, keeping every chat link of the boundary message together.
      for (let from = 0; from < maxRowId;) {
        await nextTurn();
        const end = batchEnd.get(from, maxRowId, FULL_PASS_ROWS_PER_STEP) as {
          rowId: number | null;
        };
        if (end.rowId === null) break;
        const rows = this.fetchMessageRows(
          db,
          `WHERE c.chat_identifier IS NOT NULL AND m.ROWID > ? AND m.ROWID <= ?
           ORDER BY c.chat_identifier ASC, m.date ASC, m.ROWID ASC`,
          [from, end.rowId],
        );
        this.addDayMaterial(db, material, rows, cutoffNs, rosterCache);
        from = end.rowId;
      }
    } else {
      for (const range of mergeDateRanges(scope.dates)) {
        await nextTurn();
        const rows = this.fetchRowsDated(db, range, "ORDER BY c.chat_identifier ASC, m.date ASC");
        this.addDayMaterial(db, material, rows, cutoffNs, rosterCache);
      }
    }
    const signatures = new Map<string, string>();
    for (const [key, parts] of material.parts) {
      const content = computeContentHash(parts.sort().join("\n"));
      const stateParts = material.stateParts.get(key);
      const state = stateParts ? computeContentHash(stateParts.sort().join("\n")) : undefined;
      const names = this.namesSignature(material.handles.get(key));
      signatures.set(
        key,
        content +
          (state ? `${DAY_SIGNATURE_STATE_SEPARATOR}${state}` : "") +
          (names ? `${DAY_SIGNATURE_NAMES_SEPARATOR}${names}` : ""),
      );
    }
    return signatures;
  }

  /**
   * Add what a set of rows contributes to their days' signatures. Every row
   * of each day the rows reach must be among them; the reactions to them and
   * their attachments are looked up here.
   */
  private addDayMaterial(
    db: Db,
    material: DayMaterial,
    rows: RawIMessage[],
    cutoffNs: number | null,
    rosterCache: Map<string, string[]>,
  ): void {
    // Verification can encounter a reaction whose target was rewritten below
    // the watermark. Keep the index current so its destination day finds it.
    const reactions = this.reactions?.db === db ? this.reactions : undefined;
    if (reactions) {
      for (const row of rows) {
        this.rememberReaction(
          reactions,
          row.rowId,
          row.associatedMessageGuid,
          row.associatedMessageType,
        );
      }
    }
    const renderable = rows.filter(
      (row) =>
        isRenderableMessageRow(row) &&
        (cutoffNs === null || messageAtOrAfterCutoff(row.date, cutoffNs)),
    );
    for (const row of renderable) {
      const key = dayKeyForRow(row);
      pushTo(material.parts, key, messageSignaturePart(row));
      const state = messageStateSignaturePart(row);
      if (state) pushTo(material.stateParts, key, state);
      const roster =
        row.chatHandleCount > 1
          ? this.fetchChatRoster(db, row.chatIdentifier, rosterCache)
          : undefined;
      if (roster) pushTo(material.parts, key, `roster:${roster.join("\u0000")}`);
      let handles = material.handles.get(key);
      if (!handles) {
        handles = new Set(roster ?? [row.chatIdentifier]);
        material.handles.set(key, handles);
      }
      if (!row.isFromMe && row.contactId) handles.add(row.contactId);
    }

    const byGuid = new Map(renderable.map((row) => [row.guid, row]));
    for (const row of this.fetchTapbacksTargeting(db, [...byGuid.keys()])) {
      const target = byGuid.get(normalizeAssociatedMessageGuid(row.associatedMessageGuid) ?? "");
      if (!target) continue;
      const key = dayKeyForRow(target);
      pushTo(material.parts, key, tapbackSignaturePart(row));
      if (!row.isFromMe && row.contactId) material.handles.get(key)?.add(row.contactId);
    }

    const attachments = this.fetchAttachmentsForMessages(
      db,
      renderable.map((row) => row.rowId),
    );
    for (const row of renderable) {
      for (const att of attachments.get(row.rowId) ?? []) {
        pushTo(material.parts, dayKeyForRow(row), attachmentSignaturePart(att));
      }
    }

    // A reply names the message it answers when that message is on another
    // day of the chat (see `fetchReplyTargets`), so where that message is and
    // who wrote it is part of the replying day.
    const replies = renderable.filter(
      (row) => row.threadOriginatorGuid && row.threadOriginatorGuid !== row.guid,
    );
    const targets = this.fetchReplyTargetRows(
      db,
      replies.map((row) => row.threadOriginatorGuid ?? ""),
      cutoffNs,
    );
    for (const row of replies) {
      const target = targets.get(`${row.chatIdentifier}\u0000${row.threadOriginatorGuid}`);
      if (!target) continue;
      const key = dayKeyForRow(row);
      const targetKey = dayKeyForRow(target);
      if (targetKey === key) continue;
      pushTo(
        material.parts,
        key,
        ["reply", row.guid, target.guid, targetKey.slice(-10), target.isFromMe].join("\u0000"),
      );
    }
  }

  /**
   * The renderable messages with these guids, at or after the cutoff, by
   * conversation and guid (`<chat>\u0000<guid>`).
   */
  private fetchReplyTargetRows(
    db: Db,
    guids: readonly string[],
    cutoffNs: number | null,
  ): Map<string, RawIMessage> {
    const wanted = [...new Set(guids)];
    const targets = new Map<string, RawIMessage>();
    for (let at = 0; at < wanted.length; at += PAGE_SIZE) {
      const batch = wanted.slice(at, at + PAGE_SIZE);
      const rows = this.fetchMessageRows(
        db,
        `WHERE c.chat_identifier IS NOT NULL AND m.guid IN (${batch.map(() => "?").join(",")})`,
        batch,
      );
      for (const row of rows) {
        if (!isRenderableMessageRow(row)) continue;
        if (cutoffNs !== null && !messageAtOrAfterCutoff(row.date, cutoffNs)) continue;
        targets.set(`${row.chatIdentifier}\u0000${row.guid}`, row);
      }
    }
    return targets;
  }

  /**
   * The reactions, and reaction removals, targeting any of these messages,
   * through any chat.
   */
  private fetchTapbacksTargeting(db: Db, guids: readonly string[]): RawIMessage[] {
    const byTarget = this.reactionIdsByTarget(db);
    const ids = guids.flatMap((guid) => byTarget.get(guid) ?? []);
    const rows: RawIMessage[] = [];
    const seen = new Set<string>();
    for (let at = 0; at < ids.length; at += TAPBACK_LOOKUP_BATCH) {
      const found = this.fetchMessageRows(
        db,
        "WHERE c.chat_identifier IS NOT NULL AND m.ROWID IN (SELECT value FROM json_each(?))",
        [JSON.stringify(ids.slice(at, at + TAPBACK_LOOKUP_BATCH))],
      );
      for (const row of found) {
        const key = `${row.rowId}\u0000${row.chatIdentifier}`;
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(row);
      }
    }
    return rows;
  }

  /**
   * Every reaction's ROWID by the guid of the message it targets. Read once
   * from the index on `associated_message_guid`, then kept across syncs and
   * extended with the reactions added since: matching a target's guid in SQL
   * would read every reaction for each lookup. A reaction deleted since is
   * still listed and simply reads as no row.
   */
  private reactionIdsByTarget(db: Db): Map<string, number[]> {
    const newest = messageHighWater(db);
    let reactions = this.reactions;
    if (!reactions || reactions.db !== db || reactions.upTo > newest) {
      reactions = this.reactions = { db, upTo: 0, byTarget: new Map(), targetByRow: new Map() };
    }
    if (reactions.upTo < newest) {
      const rows = db
        .prepare(
          `SELECT ROWID, associated_message_guid, associated_message_type FROM message
            WHERE associated_message_guid IS NOT NULL AND ROWID > ? AND ROWID <= ?`,
        )
        .raw()
        .all(reactions.upTo, newest) as Array<[number, string, number]>;
      for (const [rowId, guid, type] of rows) {
        this.rememberReaction(reactions, rowId, guid, type);
      }
      reactions.upTo = newest;
    }
    return reactions.byTarget;
  }

  /** Keep one reaction row under its current target, including in-place rewrites. */
  private rememberReaction(
    reactions: NonNullable<AppleIMessageSource["reactions"]>,
    rowId: number,
    guid: string | null,
    type: number,
  ): void {
    const target =
      isTapback(type) || isTapbackRemoval(type) ? normalizeAssociatedMessageGuid(guid) : null;
    const previous = reactions.targetByRow.get(rowId);
    if (previous === (target ?? undefined)) return;
    if (previous !== undefined) {
      const ids = reactions.byTarget.get(previous)!;
      const at = ids.indexOf(rowId);
      if (at >= 0) ids.splice(at, 1);
      if (ids.length === 0) reactions.byTarget.delete(previous);
      reactions.targetByRow.delete(rowId);
    }
    if (target !== null) {
      pushTo(reactions.byTarget, target, rowId);
      reactions.targetByRow.set(rowId, target);
    }
  }

  /**
   * The messages whose day (UTC, as their day keys read it) falls within
   * `range`, through any chat. The query reaches a day either side, and each
   * row's day is read as `dayKeyForRow` reads it, so a message near midnight,
   * or one an older macOS stored in seconds, lands on the same day here as
   * everywhere else.
   */
  private fetchRowsDated(
    db: Db,
    range: DateRange,
    order: string,
    chatIdentifier?: string,
  ): RawIMessage[] {
    const dates = messageDateCondition(
      shiftDate(range.from, -1),
      range.to === undefined ? undefined : shiftDate(range.to, 1),
    );
    const rows = this.fetchMessageRows(
      db,
      `WHERE c.chat_identifier ${chatIdentifier === undefined ? "IS NOT NULL" : "= ?"}
         AND ${dates.sql} ${order}`,
      [...(chatIdentifier === undefined ? [] : [chatIdentifier]), ...dates.params],
    );
    return rows.filter((row) => {
      const day = dayOfMessage(row.date);
      return day >= range.from && (range.to === undefined || day < range.to);
    });
  }

  /**
   * Every day-chat's attachments that become child documents, in the order
   * the day's render numbers them, read without the messages themselves:
   * what the snapshot's id list and the media backfill need.
   */
  private attachmentInventory(
    db: Db,
    cutoffNs: number | null,
  ): Map<string, IMessageAttachmentEntry[]> {
    const byDay = new Map<string, IMessageAttachmentEntry[]>();
    if (!this.attachmentConfig.enabled) return byDay;
    const cutoff = cutoffNs === null ? undefined : messageCutoffCondition(cutoffNs);
    const rows = db
      .prepare(
        `SELECT m.date AS date, c.chat_identifier AS chatIdentifier,
                a.ROWID AS attachmentRowId, a.guid AS guid, maj.message_id AS messageRowId,
                a.filename, a.mime_type AS mimeType, a.uti AS uti,
                a.transfer_name AS transferName, a.total_bytes AS totalBytes
           FROM message_attachment_join maj
           JOIN attachment a ON maj.attachment_id = a.ROWID
           JOIN message m ON m.ROWID = maj.message_id
           JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
           JOIN chat c ON c.ROWID = cmj.chat_id
          WHERE c.chat_identifier IS NOT NULL
            AND NOT (COALESCE(m.associated_message_type, 0) BETWEEN 2000 AND 2006
              OR COALESCE(m.associated_message_type, 0) BETWEEN 3000 AND 3006)
            ${cutoff === undefined ? "" : `AND ${cutoff.sql}`}
          ORDER BY c.chat_identifier ASC, m.date ASC, m.ROWID ASC, a.ROWID ASC`,
      )
      .all(...(cutoff?.params ?? [])) as Array<
      IMessageAttachmentRow & { date: number; chatIdentifier: string }
    >;
    // Each attachment once per day, with the first message that carries it,
    // as `eachAttachmentOnce` takes it when the day renders.
    const taken = new Map<string, Set<number>>();
    for (const row of rows) {
      const key = `${row.chatIdentifier}:${dayOfMessage(row.date)}`;
      let attachments = taken.get(key);
      if (!attachments) taken.set(key, (attachments = new Set()));
      if (attachments.has(row.attachmentRowId)) continue;
      attachments.add(row.attachmentRowId);
      const entry = this.attachmentChildEntry(resolveIMessageAttachment(row));
      if (entry) pushTo(byDay, key, entry);
    }
    return byDay;
  }

  /**
   * Per conversation, a digest of what its days take from its chat rows:
   * each chat's guid and name, how many members it has, and who they are.
   */
  private chatDigests(db: Db): Record<string, string> {
    const columns = this.getSchemaColumns(db);
    const rows = db
      .prepare(
        `SELECT c.ROWID AS rowId, ${columns.chatGuid ? "c.guid" : "NULL"} AS guid,
                c.chat_identifier AS chatIdentifier, c.display_name AS displayName,
                (SELECT COUNT(DISTINCT chj.handle_id) FROM chat_handle_join chj
                  WHERE chj.chat_id = c.ROWID) AS handleCount
           FROM chat c WHERE c.chat_identifier IS NOT NULL ORDER BY c.ROWID`,
      )
      .all() as Array<{
      rowId: number;
      guid: string | null;
      chatIdentifier: string;
      displayName: string | null;
      handleCount: number;
    }>;
    const parts = new Map<string, string[]>();
    for (const row of rows) {
      pushTo(
        parts,
        row.chatIdentifier,
        [row.rowId, row.guid ?? "", row.displayName ?? "", row.handleCount].join("\u0000"),
      );
    }
    const rosterCache = new Map<string, string[]>();
    const digests: Record<string, string> = {};
    for (const [chat, chatParts] of parts) {
      const roster = this.fetchChatRoster(db, chat, rosterCache).join("\u0000");
      digests[chat] = computeContentHash([...chatParts, `roster:${roster}`].join("\n")).slice(
        0,
        16,
      );
    }
    return digests;
  }

  /**
   * A digest of what a day's signature depends on besides chat.db, the files
   * it names and the data cutoff: the attachment settings, the contact names,
   * which newer columns the database has, and how signatures are made.
   */
  private snapshotContext(db: Db): string {
    return computeContentHash(
      JSON.stringify([
        DAY_INDEX_VERSION,
        this.attachmentConfig,
        this.names.fingerprint,
        this.getSchemaColumns(db),
      ]),
    );
  }

  /**
   * What the snapshot signs this run (see `reconcileSnapshot`), and the link
   * counts it leaves in the cursor.
   */
  private planSnapshot(
    db: Db,
    index: DayIndex,
    coverage: IMessageDayCoverage | undefined,
    context: string,
    cutoffNs: number | null,
    chats: Record<string, string>,
    upTo: number,
  ): SnapshotPlan {
    if (
      !coverage ||
      coverage.context !== context ||
      coverage.upTo > upTo ||
      (coverage.cutoff === null) !== (cutoffNs === null)
    ) {
      return { full: true, months: monthlyLinkCounts(db, 0, upTo) };
    }

    const reread = new Set<string>();
    let months = { ...coverage.months };
    const counted = Object.values(months).reduce<LinkCounts>(addLinkCounts, NO_LINKS);
    if (!sameLinkCounts(linkCounts(db, coverage.upTo), counted)) {
      const actual = monthlyLinkCounts(db, 0, coverage.upTo);
      for (const month of new Set([...Object.keys(months), ...Object.keys(actual)])) {
        if (!sameLinkCounts(months[month], actual[month])) reread.add(month);
      }
      months = actual;
    }
    for (const [month, added] of Object.entries(monthlyLinkCounts(db, coverage.upTo, upTo))) {
      months[month] = addLinkCounts(months[month] ?? NO_LINKS, added);
    }
    for (const chat of new Set([...Object.keys(chats), ...Object.keys(coverage.chats)])) {
      if (chats[chat] === coverage.chats[chat]) continue;
      for (const month of index.monthsOf(chat)) reread.add(month);
    }

    // A history that fits in one share is read whole, as every run read it
    // before the index existed.
    const messages = Object.values(months).reduce((sum, counts) => sum + counts[0], 0);
    if (messages <= this.verifiedMessagesPerRun) return { full: true, months };

    // A moved cutoff changes the days between the old and the new one.
    const dates: DateRange[] = [recentDateRange(RECENT_DAYS)];
    if (cutoffNs !== null && coverage.cutoff !== null && coverage.cutoff !== cutoffNs) {
      const [from, to] = [coverage.cutoff, cutoffNs].sort((a, b) => a - b).map(dayOfCutoff);
      dates.push({ from: from!, to: shiftDate(to!, 1) });
    }
    const firstMonth = cutoffNs === null ? "" : dayOfCutoff(cutoffNs).slice(0, 7);
    const walked = Object.fromEntries(
      Object.entries(months).filter(([month]) => MONTH_KEY.test(month) && month >= firstMonth),
    );
    const verification = planVerification(walked, coverage.verified, this.verifiedMessagesPerRun);
    for (const month of new Set([...reread, ...verification.months])) {
      if (MONTH_KEY.test(month)) dates.push(monthDateRange(month));
    }
    // The days an earlier run left for later, newest first, one run's share.
    for (const key of index
      .pending()
      .sort(compareDayKeysNewestFirst)
      .slice(0, MAX_REBUILT_DAYS_PER_RUN)) {
      dates.push(dayDateRange(key.slice(-10)));
    }
    return { full: false, months, dates, verified: verification.next };
  }

  /**
   * Snapshot reconciliation, run once the cursor has caught up to the tail:
   * find the day-chats that changed since they were rendered, re-emit them,
   * list every current id for the gateway when anything changed, and retry
   * the voice clips that are due.
   *
   * Reading the whole history on every sync costs a long-used Mac seconds
   * each time, so a run reads it whole only when it has nothing to compare
   * with — the first sync, a cursor from an earlier release, a change to what
   * signatures depend on besides chat.db (see `snapshotContext`) — or when
   * the history fits in one share. Otherwise it signs again:
   *
   * - the last `RECENT_DAYS` days, where edits, unsends and read state land;
   * - every month whose message or attachment links changed below the last
   *   run's newest message — a deletion, Messages pruning old conversations,
   *   an attachment changed in place — and every month of a conversation
   *   whose name or members changed;
   * - the days between the old and the new data cutoff, when it moved;
   * - the days an earlier run found changed but left for later, a share at a
   *   time;
   * - and a share of the older months, walking back from the newest a run at
   *   a time and starting over after the oldest, which catches what the link
   *   counts cannot see, such as an attachment file downloaded or offloaded.
   *
   * At most `MAX_REBUILT_DAYS_PER_RUN` changed days are rendered per run;
   * the rest keep their previous record and are marked pending, and later
   * runs take them up.
   *
   * The gateway deletes a document only once several snapshots, some time
   * apart, have left it out, so after a run that changed anything the ids go
   * again every `RELIST_INTERVAL_MS` until `RELIST_WINDOW_MS` has passed,
   * then every `QUIET_RELIST_INTERVAL_MS`. A collector offline during the
   * initial burst must still corroborate omissions when it comes back.
   *
   * With `mediaBackfill`, the run also takes a share of the media backfill
   * from where its `progress` left off and returns where it got to; without
   * it, it returns no progress, for the caller to carry what it had.
   */
  private async reconcileSnapshot(
    db: Db,
    cutoffNs: number | null,
    index: DayIndex,
    coverage: IMessageDayCoverage | undefined,
    emittedDayKeys: Set<string>,
    upTo: number,
    mediaBackfill?: { progress: IMessageMediaBackfill | undefined },
  ): Promise<IMessageSnapshotReconciliation> {
    const now = Date.now();
    const context = this.snapshotContext(db);
    const chats = this.chatDigests(db);
    const plan = this.planSnapshot(db, index, coverage, context, cutoffNs, chats, upTo);
    const signatures = await this.signDays(db, cutoffNs, plan.full ? "all" : { dates: plan.dates });

    const covered = plan.full ? index.keys() : index.keysWithin(mergeDateRanges(plan.dates));
    const vanished = covered.filter((key) => !signatures.has(key));
    const due: DueDay[] = [];
    for (const [key, signature] of signatures) {
      // A day rendered this run keeps the record it was rendered under; a
      // change since shows up on the next run.
      if (emittedDayKeys.has(key)) continue;
      const record = dayRecord(signature);
      const change = compareRecords(index.get(key), record);
      if (change !== "same") due.push({ key, record, change });
    }

    const rendered = emittedDayKeys.size;
    const rebuilt = await this.rebuildDays(db, cutoffNs, due, emittedDayKeys);
    for (const day of rebuilt.rendered) index.set(day.key, day.record);
    for (const key of vanished) index.delete(key);
    this.forgetDays(vanished);
    if (rebuilt.deferred.length > 0) {
      log.info(
        `${rebuilt.deferred.length} more day-chats changed than one run re-renders; they follow on the next syncs`,
      );
    }
    // A day signed this run is pending only if it was deferred again.
    for (const key of signatures.keys()) index.setPending(key, false);
    for (const key of rebuilt.deferred) index.setPending(key, true);

    const documents = [...rebuilt.documents];
    documents.push(...(await this.rebuildDueTranscriptionDays(db, cutoffNs, emittedDayKeys)));

    // Without a record to compare with, the gateway may hold days this
    // source can no longer tell it about, so the ids go whatever was found.
    const changed =
      coverage === undefined ||
      coverage.context !== context ||
      coverage.unsent === true ||
      (coverage.cutoff !== null && cutoffNs === null) ||
      rendered > 0 ||
      rebuilt.rendered.length > 0 ||
      vanished.length > 0;
    const changedAt = changed ? now : coverage?.changedAt;
    const relistInterval =
      changedAt !== undefined && now - changedAt <= RELIST_WINDOW_MS
        ? RELIST_INTERVAL_MS
        : QUIET_RELIST_INTERVAL_MS;
    const previouslyListedAt = coverage?.listedAt;
    const relist =
      changed ||
      previouslyListedAt === undefined ||
      now < previouslyListedAt ||
      now - previouslyListedAt >= relistInterval;
    let inventory: Map<string, IMessageAttachmentEntry[]> | undefined;
    const readInventory = () => (inventory ??= this.attachmentInventory(db, cutoffNs));

    let presentExternalIds: string[] | undefined;
    // A content cutoff makes this inventory incomplete for older indexed history.
    // Older gateways cannot distinguish that omission from deletion, so withhold
    // absence evidence for limited imports while continuing ordinary live sync.
    if (relist && cutoffNs === null) {
      // Every day known, pending ones included: they are current documents,
      // and a day written as several is every one of them.
      this.recordRenderedDayParts(index);
      const days = new Set(index.keys());
      const ids = [...days].flatMap((key) => continuationExternalIds(key, index.partsOf(key)));
      await nextTurn();
      let expanded = 0;
      for (const [key, entries] of readInventory()) {
        if (expanded >= PAGE_SIZE) {
          await nextTurn();
          expanded = 0;
        }
        if (days.has(key)) {
          // A file whose text took several documents is every one of them.
          for (const id of enumerateAttachmentExternalIdsForDay(key, entries)) {
            ids.push(...continuationExternalIds(id, index.partsOf(id)));
          }
        }
        expanded += entries.length;
      }
      presentExternalIds = ids.sort();
    }

    const backfill = mediaBackfill
      ? await this.backfillMediaDays(
          db,
          cutoffNs,
          () => mediaDayCounts(readInventory()),
          mediaBackfill.progress,
          emittedDayKeys,
        )
      : undefined;
    if (backfill) documents.push(...backfill.documents);

    const listedAt = relist ? now : coverage?.listedAt;
    this.recordRenderedDayParts(index);
    return {
      documents,
      presentExternalIds,
      dayIndex: {
        ...index.encode(),
        coverage: {
          context,
          cutoff: cutoffNs,
          upTo,
          months: plan.months,
          chats,
          ...(!plan.full && plan.verified !== undefined && { verified: plan.verified }),
          ...(listedAt !== undefined && { listedAt }),
          ...(changedAt !== undefined && { changedAt }),
        },
      },
      mediaBackfill: backfill?.mediaBackfill,
    };
  }

  /**
   * Re-render a share of the day-chats holding a photo, video or PDF that an
   * earlier rendering version left without what this one adds — their media
   * children, and through those the thumbnails the normal offer path makes —
   * newest first, resuming after `progress.before`. A share is at most
   * `MAX_MEDIA_BACKFILL_DAYS_PER_PASS` days and stops early once its days hold
   * `MAX_MEDIA_BACKFILL_ATTACHMENTS_PER_PASS` attachments. A day this pass
   * already wrote counts as walked without being rendered again. Text a file
   * gave before is reused from the sidecar, so only a file never read is read.
   *
   * The days are rendered exactly as any changed day is: the snapshot and the
   * day signatures are left as they are.
   */
  private async backfillMediaDays(
    db: Db,
    cutoffNs: number | null,
    readMediaDays: () => ReadonlyMap<string, number>,
    progress: IMessageMediaBackfill | undefined,
    alreadyEmitted: Set<string>,
  ): Promise<{ documents: DocumentInput[]; mediaBackfill?: IMessageMediaBackfill }> {
    // Nothing becomes a child while extraction is off, so nothing is owed yet.
    if (!this.attachmentConfig.enabled) return { documents: [], mediaBackfill: progress };
    const resuming = progress?.version === IMESSAGE_MEDIA_RENDER_VERSION ? progress : undefined;
    if (resuming && resuming.before === undefined)
      return { documents: [], mediaBackfill: resuming };
    const before = resuming?.before;
    const mediaDays = readMediaDays();
    const remaining = [...mediaDays.keys()]
      .filter((key) => before === undefined || compareDayKeysNewestFirst(key, before) > 0)
      .sort(compareDayKeysNewestFirst);

    const documents: DocumentInput[] = [];
    let days = 0;
    let attachments = 0;
    let walked = 0;
    for (const key of remaining) {
      if (days >= MAX_MEDIA_BACKFILL_DAYS_PER_PASS) break;
      if (attachments >= MAX_MEDIA_BACKFILL_ATTACHMENTS_PER_PASS) break;
      walked++;
      if (alreadyEmitted.has(key)) continue;
      const parsed = parseDayExternalId(key);
      if (!parsed) continue;
      documents.push(
        ...(await this.buildDayDocuments(db, parsed.chatIdentifier, parsed.date, cutoffNs)),
      );
      alreadyEmitted.add(key);
      days++;
      attachments += mediaDays.get(key) ?? 0;
    }
    const left = remaining.length - walked;
    if (days > 0 || left === 0) {
      log.info(
        `Re-rendered ${days} older day-chats with photos, videos or PDFs; ${left === 0 ? "none left" : `${left} to go`}`,
      );
    }
    return {
      documents,
      mediaBackfill:
        left === 0
          ? { version: IMESSAGE_MEDIA_RENDER_VERSION }
          : { version: IMESSAGE_MEDIA_RENDER_VERSION, before: remaining[walked - 1] },
    };
  }

  /**
   * Re-render the days that changed: first the days whose messages or files
   * changed, then the days only restated (their contact names or message
   * state differ), newest first within each. At most
   * `MAX_REBUILT_DAYS_PER_RUN` are rendered; the rest come back as
   * `deferred`.
   */
  private async rebuildDays(
    db: Db,
    cutoffNs: number | null,
    due: readonly DueDay[],
    alreadyEmitted: Set<string>,
  ): Promise<{ documents: DocumentInput[]; rendered: DueDay[]; deferred: string[] }> {
    const ordered = [...due].sort(
      (a, b) =>
        Number(a.change === "restated") - Number(b.change === "restated") ||
        compareDayKeysNewestFirst(a.key, b.key),
    );
    const documents: DocumentInput[] = [];
    const rendered: DueDay[] = [];
    for (const day of ordered.slice(0, MAX_REBUILT_DAYS_PER_RUN)) {
      const parsed = parseDayExternalId(day.key);
      if (!parsed) continue;
      documents.push(
        ...(await this.buildDayDocuments(db, parsed.chatIdentifier, parsed.date, cutoffNs)),
      );
      alreadyEmitted.add(day.key);
      rendered.push(day);
    }
    return {
      documents,
      rendered,
      deferred: ordered.slice(MAX_REBUILT_DAYS_PER_RUN).map((day) => day.key),
    };
  }

  /**
   * Drop what the sidecar keeps for day-chats that no longer exist — their
   * messages deleted, or now older than the data cutoff — so neither a
   * clip's retry nor a file's text outlives the day that held it.
   */
  private forgetDays(keys: readonly string[]): void {
    if (keys.length === 0 || !this.hasTranscriptSidecar()) return;
    const cache = this.extractionCache();
    for (const key of keys) cache?.forgetDay(key);
  }

  /**
   * Re-render the day-chats holding a voice clip whose next transcription
   * attempt is due, so a clip is retried on its schedule rather than when its
   * day happens to change. A day that no longer renders, its messages gone,
   * has nothing left to retry.
   */
  private async rebuildDueTranscriptionDays(
    db: Db,
    cutoffNs: number | null,
    alreadyEmitted: Set<string>,
  ): Promise<DocumentInput[]> {
    if (!this.transcribeAudio || !this.hasTranscriptSidecar()) return [];
    const cache = this.getTranscriptCache();
    const documents: DocumentInput[] = [];
    for (const key of cache.dueDayKeys(Date.now(), MAX_DUE_TRANSCRIPTION_DAYS_PER_RUN)) {
      if (alreadyEmitted.has(key)) continue;
      const parsed = parseDayExternalId(key);
      const dayDocuments = parsed
        ? await this.buildDayDocuments(db, parsed.chatIdentifier, parsed.date, cutoffNs)
        : [];
      // A day that renders nothing has no clip left to retry.
      if (dayDocuments.length === 0) {
        cache.forgetDay(key);
        continue;
      }
      documents.push(...dayDocuments);
      alreadyEmitted.add(key);
    }
    return documents;
  }

  /** The voice-clip backlog as the sync issues a completed run reports. */
  private transcriptionIssues(): SyncIssue[] {
    if (!this.transcribeAudio || !this.hasTranscriptSidecar()) return [];
    const backlog = this.getTranscriptCache().backlog();
    return transcriptionSyncIssues({ ...backlog, unavailable: 0 }, "voice clips");
  }

  /**
   * Whether a transcript sidecar exists to consult: opened by this instance,
   * or left on disk by an earlier run. A source that has never met a voice
   * clip has neither, and so has nothing pending and no sidecar to create.
   */
  private hasTranscriptSidecar(): boolean {
    if (this.transcriptCache) return true;
    return (
      this.configDir !== undefined &&
      existsSync(join(this.configDir, "apple-imessage", "transcripts.db"))
    );
  }

  /**
   * The attachment as a child document, or null when it does not become one:
   * a file whose text can be extracted, and every photo, video and PDF
   * whether or not it has text (see `extractAttachments`). The one test both
   * the documents and the snapshot's id list use, so `seq` — numbered within
   * this set — agrees between them, and a media child is never pruned for
   * being missing from the snapshot.
   *
   * Widening the set to media keeps every earlier child's `seq`: a tie group
   * shares its filename, size and MIME type, and so its eligibility.
   */
  private attachmentChildEntry(raw: RawIMessageAttachment): IMessageAttachmentEntry | null {
    const mimeType = raw.mimeType;
    if (!mimeType) return null;
    const media = mediaAttachmentNoun(mimeType) !== undefined;
    if (!media && !shouldExtractAttachment(mimeType, raw.totalBytes, this.attachmentConfig).extract)
      return null;
    return { raw, filename: imessageAttachmentFilename(raw), mimeType };
  }

  /**
   * Transcribe the audio attachments in a day-chat, setting `transcript` and
   * `durationSec` in place on each `IMessageAttachmentInfo` so the normalizer
   * renders the spoken text inline, and `transcription` on each clip left
   * without one so the placeholder says why. A no-op when no transcriber is
   * wired (STT off) — audio then keeps its `[Audio: filename]` placeholder.
   *
   * The transcript sidecar (`transcripts.db` under configDir) is consulted
   * first so a re-sync of the same day reuses prior transcripts rather than
   * re-running Whisper. A clip the transcriber could not handle — no
   * transcriber assigned, the backend down, a read that failed — is recorded
   * there as pending with a backoff, is left alone until it is due, and has
   * its day re-rendered then; the page it is on completes either way. A clip
   * whose file is empty has not been downloaded to this Mac: it is not sent,
   * shows as `audio-missing`, and is looked at again on the same schedule —
   * or sooner, when its day re-renders once the bytes have arrived. A clip
   * whose bytes decode to no audio, or that is larger than the gateway
   * transcribes, is recorded there as rejected and is not sent again while the
   * file is unchanged.
   */
  private async transcribeDayAudio(
    dayParsed: ParsedIMessage[],
    chat: IMessageChatInfo,
    dayKey: string,
  ): Promise<void> {
    if (!this.transcribeAudio) return;
    const handles = [
      ...new Set([
        ...(chat.participantHandles ?? []),
        ...dayParsed.filter((message) => !message.isFromMe).map((message) => message.sender),
        ...(!chat.isGroup ? [chat.chatIdentifier] : []),
      ]),
    ].slice(0, 31);
    const participants = [
      { isSelf: true },
      ...handles.map((handle) => ({ identifiers: imessagePersonIdentifiers(handle) })),
    ];
    const now = Date.now();
    /** Clips this pass left pending; the rest of the day's pending rows are stale. */
    const stillPending: string[] = [];
    /** Clips this pass found rejected; the rest of the day's rejected rows are stale. */
    const stillRejected: string[] = [];
    let sawAudio = false;

    for (const msg of dayParsed) {
      if (msg.tapback) continue;
      for (const att of msg.attachments) {
        const mimeType = att.mimeType;
        if (!mimeType || !mimeType.startsWith("audio/")) continue;
        if (att.transcript !== undefined) {
          if (att.transcript === "") att.transcription = "no-speech";
          continue; // already set this run
        }
        if (!att.filePath) continue;
        sawAudio = true;

        const filePath = resolveAttachmentPath(att.filePath);
        if (!filePath || !existsSync(filePath)) {
          if (filePath)
            log.debug(`Audio attachment file not found, skipping transcription: ${filePath}`);
          att.transcription = "audio-missing";
          continue;
        }

        let mtimeMs: number | undefined;
        let sizeOnDisk: number | undefined;
        try {
          const stat = statSync(filePath);
          mtimeMs = stat.mtimeMs;
          sizeOnDisk = stat.size;
        } catch {
          // The read below will surface the real failure if the file vanished.
        }

        // Key by Apple attachment GUID when possible, falling back to the
        // historical file-path key so older transcript sidecars still hit.
        const cache = this.getTranscriptCache();
        const cacheKey = att.guid ?? att.filePath;
        const legacyKey = att.guid && att.filePath ? att.filePath : undefined;
        const cached =
          cache.get(cacheKey, att.totalBytes, mtimeMs) ??
          (legacyKey ? cache.get(legacyKey, att.totalBytes, mtimeMs) : undefined);
        if (cached) {
          att.transcript = cached.transcript;
          att.durationSec = cached.durationSec;
          if (cached.transcript === "") att.transcription = "no-speech";
          if (legacyKey) cache.set(cacheKey, att.totalBytes, mtimeMs, cached);
          continue;
        }

        // The same bytes get the same answer: not sent again until the file
        // changes or the source is resynced.
        const rejected = cache.rejectedAs(cacheKey, att.totalBytes, mtimeMs);
        if (rejected) {
          att.transcription = rejected;
          stillRejected.push(cacheKey);
          continue;
        }

        const pending = cache.pending(cacheKey);
        // An empty file's bytes have not arrived on this Mac (offloaded to
        // iCloud, or a download that stopped). Sending nothing gets nothing
        // back, so it is checked again on the backoff instead.
        if (sizeOnDisk === 0) {
          if (!pending || pending.nextAttemptMs <= now) {
            cache.recordFailure(cacheKey, dayKey, AUDIO_NOT_DOWNLOADED, now);
          }
          att.transcription = "audio-missing";
          stillPending.push(cacheKey);
          continue;
        }
        // The gateway refuses more bytes than it transcribes; the file is not
        // read or sent while it is unchanged.
        if (sizeOnDisk !== undefined && sizeOnDisk > MAX_TRANSCRIBE_AUDIO_BYTES) {
          log.debug(`Audio ${att.filename} is ${sizeOnDisk} bytes, too large to transcribe`);
          cache.recordRejected(cacheKey, dayKey, att.totalBytes, mtimeMs, AUDIO_TOO_LARGE);
          att.transcription = "audio-too-large";
          stillRejected.push(cacheKey);
          continue;
        }
        // A clip that waited for its bytes is tried as soon as they are here.
        if (pending && pending.nextAttemptMs > now && pending.lastError !== AUDIO_NOT_DOWNLOADED) {
          att.transcription =
            pending.lastError === TRANSCRIBER_UNAVAILABLE ? "transcriber-unavailable" : "awaiting";
          stillPending.push(cacheKey);
          continue;
        }

        att.transcription = "awaiting";
        try {
          const data = await readIMessageAttachment(filePath, MAX_TRANSCRIBE_AUDIO_BYTES);
          if (data === null) {
            cache.recordRejected(cacheKey, dayKey, att.totalBytes, mtimeMs, AUDIO_TOO_LARGE);
            att.transcription = "audio-too-large";
            stillRejected.push(cacheKey);
            continue;
          }
          const result = await this.transcribeAudio(data, mimeType, {
            context: {
              purpose: "source-audio",
              speaker: msg.isFromMe
                ? { isSelf: true }
                : { identifiers: imessagePersonIdentifiers(msg.sender) },
              conversation: { sourceId: this.id, threadId: chat.chatIdentifier },
              participants,
              recordedAt: msg.date.toISOString(),
            },
          });
          // `null` = no transcriber can run. The clip is retried on the
          // backoff; it transcribes once a model is assigned.
          if (result === null) {
            cache.recordFailure(cacheKey, dayKey, TRANSCRIBER_UNAVAILABLE, now);
            att.transcription = "transcriber-unavailable";
            stillPending.push(cacheKey);
            continue;
          }
          const transcript = result.text.trim();
          att.transcript = transcript;
          att.durationSec = result.durationSec;
          // `""` (no speech detected) is a valid cached value and isn't retried.
          if (transcript === "") att.transcription = "no-speech";
          cache.set(cacheKey, att.totalBytes, mtimeMs, {
            transcript,
            durationSec: result.durationSec,
          });
        } catch (err) {
          if (err instanceof AudioRejectedError) {
            const outcome = rejectedClipOutcome(err);
            if (outcome === "audio-missing") {
              cache.recordFailure(cacheKey, dayKey, AUDIO_NOT_DOWNLOADED, now);
              att.transcription = "audio-missing";
              stillPending.push(cacheKey);
              continue;
            }
            if (outcome !== undefined) {
              log.debug(`Audio ${att.filename} was refused (${err.reason}); not sending it again`);
              cache.recordRejected(cacheKey, dayKey, att.totalBytes, mtimeMs, outcome);
              att.transcription = outcome;
              stillRejected.push(cacheKey);
              continue;
            }
          }
          // A transcription-backend blip (gateway unreachable / 5xx) or a
          // file that could not be read: the page goes on with the
          // placeholder, and the clip is retried on its own schedule.
          const message = err instanceof Error ? err.message : String(err);
          log.debug(`Failed to transcribe audio ${att.filename}: ${message}`);
          cache.recordFailure(cacheKey, dayKey, message, now);
          stillPending.push(cacheKey);
        }
      }
    }

    // Only the clips this pass saw and left pending keep the day due: a clip
    // that left the chat, or was transcribed through its other key, must not
    // hold it, nor stay reported as unreadable. A day with audio opened the
    // sidecar; a due day without any audio left is cleared through the
    // sidecar the sweep already opened.
    const sidecar = sawAudio ? this.getTranscriptCache() : this.transcriptCache;
    sidecar?.retainForDay(dayKey, stillPending, stillRejected);
  }

  /** Lazily open the transcript sidecar on first use. */
  private getTranscriptCache(): IMessageTranscriptCache {
    if (!this.transcriptCache) {
      this.transcriptCache = new IMessageTranscriptCache(this.configDir);
    }
    return this.transcriptCache;
  }

  /** Close the transcript sidecar. Called by the source instance's dispose. */
  dispose(): void {
    this.transcriptCache?.close();
    this.transcriptCache = undefined;
    // Cut short by the close, which says nothing about the files: whoever
    // opens the ledger next offers them at once.
    for (const { key, fileSignature } of this.unansweredPreviews)
      this.previewLedger?.withdraw(key, fileSignature, Date.now());
    this.unansweredPreviews.clear();
    this.previewLedger?.close();
    this.previewLedger = undefined;
  }

  /** Remember a media document this pass wrote, for `offerPreviews`. */
  private notePreviewCandidate(
    externalId: string,
    parentDoc: DocumentInput,
    att: RawIMessageAttachment,
    mimeType: string,
    msg: ParsedIMessage,
  ): void {
    if (!this.previews) return;
    this.previewCandidates.push({
      key: previewKey(att),
      externalId,
      dayKey: parentDoc.externalId,
      storedPath: att.filename,
      mimeType,
      sentAtMs: msg.date.getTime(),
    });
  }

  /**
   * Offer the thumbnails of the media documents this pass wrote, newest
   * first, skipping a file the ledger has already settled and one that is not
   * on disk (offloaded to iCloud): its arrival changes the day's signature,
   * which writes the day again and offers it then. At most
   * `MAX_PREVIEW_OFFERS_PER_PASS` are offered; the rest are left in the
   * ledger, due at once. Once the walk has reached the tail, the deferred
   * thumbnails that are due take what is left of the share.
   *
   * The offers are made, not awaited: each waits for this pass's page to be
   * written, so its answer arrives after the pass returns and is written to
   * the ledger then.
   */
  private offerPreviews(db: Db, includeDue: boolean): void {
    const candidates = this.previewCandidates;
    this.previewCandidates = [];
    const sink = this.previews;
    if (!sink) return;
    const ledger = this.getPreviewLedger();
    if (!ledger) return;
    const nowMs = Date.now();
    candidates.sort((a, b) => b.sentAtMs - a.sentAtMs);
    const seen = new Set<string>();
    let offered = 0;
    for (const candidate of candidates) {
      if (seen.has(candidate.key)) continue;
      seen.add(candidate.key);
      const filePath = resolveAttachmentPath(candidate.storedPath);
      const fileSignature = attachmentFileSignature(candidate.storedPath);
      if (!filePath || !fileSignature.startsWith("file:")) continue;
      if (!ledger.shouldOffer(candidate.key, fileSignature, nowMs)) continue;
      const entry: PreviewLedgerEntry = {
        key: candidate.key,
        externalId: candidate.externalId,
        dayKey: candidate.dayKey,
        fileSignature,
      };
      if (offered >= MAX_PREVIEW_OFFERS_PER_PASS) {
        ledger.markWaiting(entry, nowMs);
        continue;
      }
      this.offerPreview(sink, ledger, entry, filePath, candidate.mimeType, nowMs);
      offered++;
    }
    if (includeDue) {
      this.offerDuePreviews(db, sink, ledger, MAX_PREVIEW_OFFERS_PER_PASS - offered, nowMs);
    }
  }

  /**
   * Offer again the deferred thumbnails whose next attempt is due, reading
   * each attachment's file afresh from chat.db. One whose attachment is gone,
   * or whose file is not on disk, is forgotten: a file that arrives later
   * rewrites its day, which offers it then.
   */
  private offerDuePreviews(
    db: Db,
    sink: SourcePreviewSink,
    ledger: IMessagePreviewLedger,
    limit: number,
    nowMs: number,
  ): void {
    for (const entry of ledger.due(nowMs, limit)) {
      const att = lookupAttachment(db, entry.key);
      const filePath = att ? resolveAttachmentPath(att.filename) : null;
      const fileSignature = att ? attachmentFileSignature(att.filename) : "missing";
      if (
        !att ||
        mediaAttachmentNoun(att.mimeType) === undefined ||
        !filePath ||
        !fileSignature.startsWith("file:")
      ) {
        ledger.forget(entry.key);
        continue;
      }
      this.offerPreview(sink, ledger, { ...entry, fileSignature }, filePath, att.mimeType, nowMs);
    }
  }

  private offerPreview(
    sink: SourcePreviewSink,
    ledger: IMessagePreviewLedger,
    entry: PreviewLedgerEntry,
    filePath: string,
    mimeType: string,
    nowMs: number,
  ): void {
    ledger.markOffered(entry, nowMs);
    this.unansweredPreviews.add(entry);
    let rendered = false;
    sink
      .offer({
        externalId: entry.externalId,
        render: () => {
          rendered = true;
          return this.renderPreview(filePath, mimeType);
        },
      })
      .then(
        (outcome) => {
          // A ledger closed or replaced since has nothing to record this in.
          if (this.previewLedger !== ledger) return;
          this.unansweredPreviews.delete(entry);
          // Never asked for its thumbnail: the page it was made on was not written.
          if (outcome === "deferred" && !rendered)
            ledger.withdraw(entry.key, entry.fileSignature, nowMs);
          else ledger.record(entry.key, entry.fileSignature, outcome);
        },
        (err: unknown) => {
          log.debug(`Thumbnail offer failed: ${err instanceof Error ? err.message : String(err)}`);
        },
      );
  }

  private getPreviewLedger(): IMessagePreviewLedger | undefined {
    if (this.previewLedger || this.previewLedgerFailed) return this.previewLedger;
    try {
      this.previewLedger = new IMessagePreviewLedger(this.previewLedgerPath ?? ":memory:");
    } catch (err) {
      this.previewLedgerFailed = true;
      log.warn(
        `Could not open the thumbnail ledger; no thumbnails this run: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return this.previewLedger;
  }

  /**
   * Turn a day-chat's attachments into child documents, and add their
   * markers and metadata to the parent. Returns the children.
   *
   * A file with extracted text becomes a child holding that text. A photo,
   * video or PDF with no text to read — read and found empty, a type nothing
   * reads, too large to read, no OCR configured — becomes a child holding a
   * line that says what it is (`describeMediaAttachment`). Both share an
   * externalId, so a file that later yields text replaces its description in
   * place.
   *
   * A read that failed — the file not on disk (offloaded to iCloud), the
   * extractor or OCR backend erroring — emits no child at all. Its id stays
   * in the snapshot (`attachmentChildEntry`), so whatever child an earlier
   * read left, text or description, is kept rather than overwritten or
   * pruned, and the day is rendered again once the file changes.
   *
   * Each child links to the message that carried it, which opens Messages at
   * that message; the parent's markers stay plain text, because a link in
   * content would become a link edge of its own.
   */
  private async extractAttachments(
    parentDoc: DocumentInput,
    dayParsed: ParsedIMessage[],
    dayAttMap: Map<number, RawIMessageAttachment[]>,
    chat: IMessageChatInfo,
  ): Promise<DocumentInput[]> {
    if (!this.attachmentConfig.enabled) {
      return [];
    }

    const attachmentInfos: AttachmentInfo[] = [];
    const attachmentDocs: DocumentInput[] = [];
    /** The files this day sends to be read: their kept readings stay, the day's others go. */
    const readGuids: string[] = [];
    const carried = eachAttachmentOnce(
      dayParsed.filter((msg) => !msg.tapback),
      dayAttMap,
    );
    const seqByAttachmentRowId = this.childSeqs(carried.map(({ raw }) => raw));

    for (const { message: msg, raw: att } of carried) {
      const filename = imessageAttachmentFilename(att);
      const mimeType = att.mimeType;

      if (!mimeType) {
        attachmentInfos.push({
          filename,
          mimeType: "unknown",
          size: att.totalBytes,
          extracted: false,
          reason: "type-excluded",
        });
        continue;
      }

      const check = shouldExtractAttachment(mimeType, att.totalBytes, this.attachmentConfig);
      const media = mediaAttachmentNoun(mimeType) !== undefined;
      if (!check.extract && !media) {
        attachmentInfos.push({
          filename,
          mimeType,
          size: att.totalBytes,
          extracted: false,
          reason: check.reason,
        });
        continue;
      }

      const seq = seqByAttachmentRowId.get(att.attachmentRowId) ?? 0;
      const attachmentId = deriveAttachmentStableId(filename, att.totalBytes, mimeType, seq);
      const childMeta = childMetadata(msg, att, mimeType, seq);

      if (check.extract && att.guid) readGuids.push(att.guid);
      const outcome: AttachmentReadOutcome = !check.extract
        ? { kind: "nothing-to-read", reason: check.reason }
        : this.extractAttachment
          ? await this.readAttachment(
              att,
              filename,
              mimeType,
              parentDoc.externalId,
              this.extractAttachment,
            )
          : { kind: "nothing-to-read", reason: "extraction-failed" };
      if (outcome.kind === "text") {
        const children = buildAttachmentDocuments(parentDoc, filename, outcome.result, childMeta);
        const child = children[0]!;
        attachmentDocs.push(...children);
        this.renderedDayParts.set(child.externalId, children.length);
        if (media) this.notePreviewCandidate(child.externalId, parentDoc, att, mimeType, msg);
        attachmentInfos.push({
          filename,
          mimeType,
          size: att.totalBytes,
          extracted: true,
          attachmentId,
        });
        continue;
      }

      attachmentInfos.push({
        filename,
        mimeType,
        size: att.totalBytes,
        extracted: false,
        reason: outcome.reason,
        attachmentId,
      });
      if (media && outcome.kind === "nothing-to-read") {
        const child = describedChild(parentDoc, filename, childMeta, msg, chat);
        attachmentDocs.push(child);
        this.renderedDayParts.set(child.externalId, 1);
        this.notePreviewCandidate(child.externalId, parentDoc, att, mimeType, msg);
      }
    }

    if (attachmentInfos.length > 0) {
      parentDoc.content += formatAttachmentMarkers(attachmentInfos);
      parentDoc.metadata.extra = { ...parentDoc.metadata.extra, attachments: attachmentInfos };
    }
    // A day with nothing to read creates no sidecar, but empties one it has.
    if (this.extractAttachment && (readGuids.length > 0 || this.hasTranscriptSidecar())) {
      this.extractionCache()?.retainExtractionsForDay(parentDoc.externalId, readGuids);
    }

    return attachmentDocs;
  }

  /** The number each of a day's attachments that become children gets, by attachment row. */
  private childSeqs(attachments: readonly RawIMessageAttachment[]): Map<number, number> {
    const entries = attachments.flatMap((raw) => this.attachmentChildEntry(raw) ?? []);
    return new Map(
      assignAttachmentSeqs(
        entries,
        (entry) => ({
          filename: entry.filename,
          sizeBytes: entry.raw.totalBytes,
          mimeType: entry.mimeType,
        }),
        (entry) => `${entry.raw.guid ?? ""}:${entry.raw.attachmentRowId}`,
      ).map(({ item, seq }) => [item.raw.attachmentRowId, seq]),
    );
  }

  /**
   * One page of a resync limited to pictures or PDFs: the day-chats holding
   * such a file, newest first, a page as large as a page of the media
   * backfill. Only the children of those files are returned; the conversation
   * documents stay as they are, and nothing is noted in the source's cursor.
   *
   * A picture is described and its small copy offered, whether or not one was
   * before, since the gateway may have deleted the copies it held; its text is
   * not read. A PDF is read as an ordinary render reads it. A file that is not
   * on this Mac is counted as failed: its day renders again once it arrives.
   */
  async syncContent(
    cursor: SyncCursor | null,
    { content, signal }: { content: ResyncContent; signal: AbortSignal },
  ): Promise<ContentPassPage> {
    try {
      return await this.contentPage(cursor, content, signal);
    } finally {
      this.tapbacksByChat.clear();
    }
  }

  private async contentPage(
    cursor: SyncCursor | null,
    content: ResyncContent,
    signal: AbortSignal,
  ): Promise<ContentPassPage> {
    const db = this.provider.getIMessageDb();
    if (!db) {
      throwOnOpenFailure(this.provider.getIMessageOpenFailure());
      throw new Error("The Messages database is not available");
    }
    const page: ContentPassPage = { documents: [], cursor: {}, hasMore: false, seen: 0, failed: 0 };
    if (!this.attachmentConfig.enabled || (content === "pictures" && !this.previews)) return page;
    this.names = this.contactNames.current();
    this.previewCandidates = [];
    const cutoffNs = this.dataCutoff ? isoToImessageNs(this.dataCutoff) : null;
    const before = typeof cursor?.before === "string" ? cursor.before : undefined;
    const days = [...this.attachmentInventory(db, cutoffNs)]
      .filter(([, entries]) => entries.some((entry) => isFileOfContent(entry.mimeType, content)))
      .map(([key]) => key)
      .filter((key) => before === undefined || compareDayKeysNewestFirst(key, before) > 0)
      .sort(compareDayKeysNewestFirst);

    let walked = 0;
    for (const key of days) {
      if (walked >= MAX_MEDIA_BACKFILL_DAYS_PER_PASS) break;
      if (page.seen >= MAX_MEDIA_BACKFILL_ATTACHMENTS_PER_PASS || signal.aborted) break;
      walked++;
      const parsed = parseDayExternalId(key);
      const day = parsed
        ? await this.renderDay(db, parsed.chatIdentifier, parsed.date, cutoffNs, {
            transcribe: false,
          })
        : null;
      if (day) await this.contentChildren(day, content, page);
    }
    if (content === "pdfs") this.offerPreviews(db, false);
    if (walked < days.length) {
      page.hasMore = true;
      page.cursor = walked === 0 ? (cursor ?? {}) : { before: days[walked - 1]! };
    }
    return page;
  }

  /** Add to `page` the children of one day's pictures or PDFs. */
  private async contentChildren(
    day: RenderedDay,
    content: ResyncContent,
    page: ContentPassPage,
  ): Promise<void> {
    const parent = day.parts[0];
    const carried = eachAttachmentOnce(
      day.dayParsed.filter((msg) => !msg.tapback),
      day.attMap,
    );
    const seqs = this.childSeqs(carried.map(({ raw }) => raw));
    for (const { message, raw: att } of carried) {
      const mimeType = att.mimeType;
      if (!mimeType || !isFileOfContent(mimeType, content)) continue;
      page.seen++;
      const filename = imessageAttachmentFilename(att);
      const meta = childMetadata(message, att, mimeType, seqs.get(att.attachmentRowId) ?? 0);
      const described = () => describedChild(parent, filename, meta, message, day.info);
      if (content === "pictures") {
        const child = described();
        if (this.offerPictureAgain(child.externalId, parent.externalId, att, mimeType)) {
          page.documents.push(child);
        } else page.failed = (page.failed ?? 0) + 1;
        continue;
      }
      const outcome: AttachmentReadOutcome =
        this.extractAttachment &&
        shouldExtractAttachment(mimeType, att.totalBytes, this.attachmentConfig).extract
          ? await this.readAttachment(
              att,
              filename,
              mimeType,
              parent.externalId,
              this.extractAttachment,
            )
          : { kind: "nothing-to-read", reason: "extraction-failed" };
      if (outcome.kind === "read-failed") {
        page.failed = (page.failed ?? 0) + 1;
        continue;
      }
      const children =
        outcome.kind === "text"
          ? buildAttachmentDocuments(parent, filename, outcome.result, meta)
          : [described()];
      page.documents.push(...children);
      this.notePreviewCandidate(children[0]!.externalId, parent, att, mimeType, message);
    }
  }

  /** Offer a picture's small copy whatever became of an earlier one. False when its file is not here. */
  private offerPictureAgain(
    externalId: string,
    dayKey: string,
    att: RawIMessageAttachment,
    mimeType: string,
  ): boolean {
    const filePath = resolveAttachmentPath(att.filename);
    const fileSignature = attachmentFileSignature(att.filename);
    if (!filePath || !fileSignature.startsWith("file:")) return false;
    const ledger = this.getPreviewLedger();
    if (this.previews && ledger) {
      const entry = { key: previewKey(att), externalId, dayKey, fileSignature };
      this.offerPreview(this.previews, ledger, entry, filePath, mimeType, Date.now());
    }
    return true;
  }

  /**
   * Read one attachment from disk and extract its text. A file not on disk is
   * `download-failed`, which the day signature turns into a re-render once
   * the file arrives; an extractor that returns nothing or throws is a failed
   * read too. Only a read that ran and found no text, or that no configured
   * backend could make (`noExtractor`), settles that there is nothing to read.
   * The recorded reason for the latter stays `extraction-failed`, as it was
   * before the extractor could tell the two apart.
   *
   * What a read found — text, or no text — is kept in the sidecar against the
   * file's size and mtime, so rendering the day again reuses it rather than
   * reading (and OCRing) the unchanged file again. A failed read, a read no
   * backend could make and a PDF whose scanned pages still await OCR are not
   * kept, so each is read again on the next render.
   */
  private async readAttachment(
    att: RawIMessageAttachment,
    filename: string,
    mimeType: string,
    dayKey: string,
    extract: AttachmentExtractFn,
  ): Promise<AttachmentReadOutcome> {
    const filePath = att.filename ? resolveAttachmentPath(att.filename) : null;
    if (!filePath) return { kind: "read-failed", reason: "download-failed" };
    let file: { size: number; mtimeMs: number };
    try {
      file = statSync(filePath);
    } catch {
      log.debug(`Attachment file not found: ${filePath}`);
      return { kind: "read-failed", reason: "download-failed" };
    }
    if (file.size > this.attachmentConfig.maxSizeBytes) {
      return { kind: "nothing-to-read", reason: "too-large" };
    }

    const maxTextLength = this.attachmentConfig.maxTextLength;
    const guid = att.guid;
    const cache = guid ? this.extractionCache() : undefined;
    const cached = guid
      ? cache?.getExtraction(guid, file.size, file.mtimeMs, maxTextLength)
      : undefined;
    if (cached) {
      return cached.noText
        ? { kind: "nothing-to-read", reason: "no-text" }
        : { kind: "text", result: cached };
    }

    let result: ExtractionResult | null;
    try {
      const data = await readIMessageAttachment(filePath, this.attachmentConfig.maxSizeBytes);
      if (data === null) return { kind: "nothing-to-read", reason: "too-large" };
      result = await extract(data, mimeType, { maxTextLength, reportUnconfigured: true });
    } catch (err) {
      // Transient extraction-backend blip → fail the page so it retries,
      // rather than recording a permanent extraction failure and advancing
      // the cursor past a file that would extract cleanly later.
      if (isTransientSyncError(err)) throw err;
      log.debug(
        `Failed to extract attachment ${filename}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { kind: "read-failed", reason: "extraction-failed" };
    }
    if (!result) return { kind: "read-failed", reason: "extraction-failed" };
    if (result.noExtractor) return { kind: "nothing-to-read", reason: "extraction-failed" };
    if (guid && cache && result.extra?.ocrIncomplete !== true) {
      cache.setExtraction(guid, dayKey, file.size, file.mtimeMs, maxTextLength, result);
    }
    if (result.noText) return { kind: "nothing-to-read", reason: "no-text" };
    return { kind: "text", result };
  }

  /**
   * The sidecar that keeps what attachment reads found, or `undefined` when
   * it will not open (its encryption key unavailable): reads then go
   * uncached rather than failing the sync.
   */
  private extractionCache(): IMessageTranscriptCache | undefined {
    if (this.extractionCacheFailed) return undefined;
    try {
      return this.getTranscriptCache();
    } catch (err) {
      this.extractionCacheFailed = true;
      log.warn(
        `Could not open the attachment text cache; attachments are read afresh: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }
}

/**
 * Each attachment of a day once, paired with the first of `messages` that
 * carries it. chat.db can join one attachment row to several messages: a
 * message to oneself is stored as a sent and a received copy that point at
 * the same file. One file is one child document, so a repeat must not become
 * a second child under the same id, dated by the other copy.
 */
function eachAttachmentOnce<M extends { rowId: number }>(
  messages: ReadonlyArray<M>,
  attMap: Map<number, RawIMessageAttachment[]>,
): Array<{ message: M; raw: RawIMessageAttachment }> {
  const seen = new Set<number>();
  const carried: Array<{ message: M; raw: RawIMessageAttachment }> = [];
  for (const message of messages) {
    for (const raw of attMap.get(message.rowId) ?? []) {
      if (seen.has(raw.attachmentRowId)) continue;
      seen.add(raw.attachmentRowId);
      carried.push({ message, raw });
    }
  }
  return carried;
}

/**
 * What an attachment's child says of itself. The parent is a whole day of
 * chat, so its timestamps bound the day rather than dating this file, and its
 * link opens the day's first message. The child is stamped with, and links to,
 * the message that carried it, or every attachment sent that day would sort
 * and open as if it arrived with the first message.
 */
function childMetadata(
  message: ParsedIMessage,
  att: RawIMessageAttachment,
  mimeType: string,
  seq: number,
) {
  return {
    mimeType,
    sizeBytes: att.totalBytes,
    seq,
    occurredAt: message.date.toISOString(),
    sourceUrl: buildIMessageSourceUrl(message.guid),
  };
}

/**
 * The child of a file no text was read from. Everybody in the chat stays a
 * participant on it, which is the role the source's people filter reads.
 */
function describedChild(
  parent: DocumentInput,
  filename: string,
  meta: ReturnType<typeof childMetadata>,
  message: ParsedIMessage,
  chat: IMessageChatInfo,
): DocumentInput {
  return buildMediaAttachmentDocument(parent, filename, {
    ...meta,
    description: describeMediaAttachment(message, meta.mimeType, chat),
    keepRoles: true,
  });
}

/** The child ids a day-chat's eligible attachments get, numbered as `extractAttachments` numbers them. */
function enumerateAttachmentExternalIdsForDay(
  parentExternalId: string,
  entries: ReadonlyArray<IMessageAttachmentEntry>,
): string[] {
  return assignAttachmentSeqs(
    entries,
    (entry) => ({
      filename: entry.filename,
      sizeBytes: entry.raw.totalBytes,
      mimeType: entry.mimeType,
    }),
    (entry) => `${entry.raw.guid ?? ""}:${entry.raw.attachmentRowId}`,
  ).map(({ item, seq }) => {
    const stableId = deriveAttachmentStableId(
      item.filename,
      item.raw.totalBytes,
      item.mimeType,
      seq,
    );
    return `${parentExternalId}/att/${stableId}`;
  });
}

/**
 * Orders day-chat keys (`<chat>:YYYY-MM-DD`) newest day first, and by key
 * within a day.
 */
function compareDayKeysNewestFirst(a: string, b: string): number {
  return b.slice(-10).localeCompare(a.slice(-10)) || a.localeCompare(b);
}

/** An attachment's key in the preview ledger: its GUID, or its row for one without. */
function previewKey(att: RawIMessageAttachment): string {
  return att.guid ?? `rowid:${att.attachmentRowId}`;
}

/** The attachment a preview-ledger key names, as it is in chat.db now. */
function lookupAttachment(db: Db, key: string): RawIMessageAttachment | null {
  const byRow = key.startsWith("rowid:");
  const row = db
    .prepare(
      `SELECT a.ROWID as attachmentRowId, a.guid as guid, 0 as messageRowId, a.filename,
              a.mime_type as mimeType, a.uti as uti, a.transfer_name as transferName,
              a.total_bytes as totalBytes
         FROM attachment a
        WHERE ${byRow ? "a.ROWID = ?" : "a.guid = ?"}`,
    )
    .get(byRow ? Number(key.slice("rowid:".length)) : key) as IMessageAttachmentRow | undefined;
  return row ? resolveIMessageAttachment(row) : null;
}

/**
 * One row per message and conversation. Messages can keep several chat rows
 * for one conversation — the same handle under iMessage and SMS, say — all
 * with the same `chat_identifier`, and a message joined to more than one of
 * them comes back once per chat. Rendered as is, the day would show the
 * message twice and number its attachments as two files, so the child ids
 * would no longer match the snapshot's. The row of the lowest chat ROWID is
 * kept, so the chat's name and size do not depend on the scan's order; the
 * rows keep the order of their first appearance.
 */
function oncePerConversation(rows: RawIMessage[]): RawIMessage[] {
  const at = new Map<string, number>();
  const kept: RawIMessage[] = [];
  for (const row of rows) {
    const key = `${row.rowId}\u0000${row.chatIdentifier ?? ""}`;
    const index = at.get(key);
    if (index === undefined) {
      at.set(key, kept.length);
      kept.push(row);
    } else if ((row.chatRowId ?? Infinity) < (kept[index]!.chatRowId ?? Infinity)) {
      kept[index] = row;
    }
  }
  return kept;
}

/**
 * The highest message ROWID chat.db has handed out. Messages creates the table
 * with `AUTOINCREMENT`, so `sqlite_sequence` keeps that number after the newest
 * message is deleted and a ROWID is never reused; only a database rebuilt or
 * replaced goes back below it. Without the sequence (a table made without
 * `AUTOINCREMENT`), the newest ROWID present stands in for it.
 */
function messageHighWater(db: Db): number {
  const newest = getMaxMessageRowId(db);
  try {
    const row = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'message'").get() as
      { seq: number } | undefined;
    return Math.max(newest, row?.seq ?? 0);
  } catch {
    return newest;
  }
}

function getMaxMessageRowId(db: Db): number {
  const row = db.prepare("SELECT COALESCE(MAX(ROWID), 0) as maxRowId FROM message").get() as {
    maxRowId: number;
  };
  return row.maxRowId;
}

function normalizeAssociatedMessageGuid(guid: string | null): string | null {
  if (!guid) return null;
  return guid.replace(/^(p:\d+\/|bp:)/, "");
}

function isRenderableMessageRow(row: RawIMessage): boolean {
  return !isTapback(row.associatedMessageType) && !isTapbackRemoval(row.associatedMessageType);
}

/**
 * How a clip the gateway would not transcribe is recorded: as rejected for as
 * long as its bytes are unchanged, as not downloaded when there were no bytes
 * to send, or — for a request refused as malformed — not at all, so it is
 * retried on the backoff like any other failure.
 */
function rejectedClipOutcome(
  err: AudioRejectedError,
): RejectedClipReason | "audio-missing" | undefined {
  switch (err.reason) {
    case "unreadable":
      return AUDIO_UNREADABLE;
    case "too-large":
      return AUDIO_TOO_LARGE;
    case "empty":
      return "audio-missing";
    case "refused":
      return undefined;
    default:
      return assertNever(err.reason);
  }
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}

/** Per day-chat, how many of its child documents are photos, videos or PDFs. */
function mediaDayCounts(inventory: Map<string, IMessageAttachmentEntry[]>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [key, entries] of inventory) {
    const media = entries.filter((entry) => mediaAttachmentNoun(entry.mimeType) !== undefined);
    if (media.length > 0) counts.set(key, media.length);
  }
  return counts;
}

function dayKeyForRow(row: RawIMessage): string {
  return `${row.chatIdentifier}:${formatDateKey(imessageDateToDate(row.date))}`;
}

/** A chat.db date column: nanoseconds since 2001, 0 or null when unset. */
function optionalMessageDate(value: number | null | undefined): Date | undefined {
  return value ? imessageDateToDate(value) : undefined;
}

/**
 * Read, delivery, edit and unsend state from the newer chat.db columns. Each
 * key is left out when the column is absent or null, so older schemas produce
 * the same parsed message they always did.
 */
function messageStateFields(row: RawIMessage): Partial<ParsedIMessage> {
  const dateRead = optionalMessageDate(row.dateRead);
  const dateEdited = optionalMessageDate(row.dateEdited);
  const dateRetracted = optionalMessageDate(row.dateRetracted);
  return {
    ...(row.isRead != null ? { isRead: !!row.isRead } : {}),
    ...(row.isDelivered != null ? { isDelivered: !!row.isDelivered } : {}),
    ...(dateRead ? { dateRead } : {}),
    ...(dateEdited ? { dateEdited } : {}),
    ...(dateRetracted ? { dateRetracted } : {}),
  };
}

function messageSignaturePart(row: RawIMessage): string {
  const attributed =
    row.attributedBody && row.attributedBody.byteLength > 0
      ? computeContentHash(Buffer.from(row.attributedBody).toString("base64"))
      : "";
  return [
    "msg",
    row.rowId,
    row.guid,
    row.date,
    row.isFromMe,
    row.isSystemMessage,
    row.handleId,
    row.service ?? "",
    row.text ?? "",
    attributed,
    row.replyToGuid ?? "",
    row.threadOriginatorGuid ?? "",
    row.groupTitle ?? "",
    row.chatDisplayName ?? "",
    row.chatHandleCount,
    row.contactId ?? "",
  ].join("\u0000");
}

/**
 * A message's read, delivery, edit and unsend state and its chat's guid, or
 * nothing when the database has none of them. They change a row without
 * touching its text, the day document's metadata carries them, and they sign
 * a day's state part rather than its content part (see
 * `DAY_SIGNATURE_STATE_SEPARATOR`), so a change to them alone is a bounded
 * restatement.
 */
function messageStateSignaturePart(row: RawIMessage): string | undefined {
  const fields = [
    row.isRead,
    row.isDelivered,
    row.dateRead,
    row.dateEdited,
    row.dateRetracted,
    row.chatGuid,
  ];
  if (fields.every((field) => field == null)) return undefined;
  return ["state", row.rowId, ...fields.map((field) => field ?? "")].join("\u0000");
}

function tapbackSignaturePart(row: RawIMessage): string {
  return [
    "tapback",
    row.rowId,
    row.guid,
    row.date,
    row.isFromMe,
    row.handleId,
    row.associatedMessageGuid ?? "",
    row.associatedMessageType,
    row.associatedMessageEmoji ?? "",
    row.contactId ?? "",
  ].join("\u0000");
}

function attachmentSignaturePart(att: RawIMessageAttachment): string {
  return [
    "att",
    att.messageRowId,
    att.attachmentRowId,
    att.guid ?? "",
    att.filename ?? "",
    att.mimeType ?? "",
    att.transferName ?? "",
    att.totalBytes,
    attachmentFileSignature(att.filename),
    ...(att.mimeType?.startsWith("audio/") ? [`clip:${VOICE_CLIP_RENDER_VERSION}`] : []),
  ].join("\u0000");
}

function parseDayExternalId(externalId: string): { chatIdentifier: string; date: string } | null {
  const date = externalId.slice(-10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const sep = externalId.slice(-11, -10);
  if (sep !== ":") return null;
  return { chatIdentifier: externalId.slice(0, -11), date };
}
