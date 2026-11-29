// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createLogger,
  resolveAttachmentConfig,
  shouldExtractAttachment,
  buildAttachmentDocument,
  buildMediaAttachmentDocument,
  formatAttachmentMarkers,
  deriveAttachmentStableId,
  assignAttachmentSeqs,
  computeContentHash,
  transcriptionSyncIssues,
  AUDIO_TOO_LARGE,
  AUDIO_UNREADABLE,
  MAX_TRANSCRIBE_AUDIO_BYTES,
  TRANSCRIBER_UNAVAILABLE,
  AudioRejectedError,
  assertNever,
} from "@omnesis/core";
import { SourceId, ProviderId, isTransientSyncError } from "@omnesis/types";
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
  normalizeDayChat,
  imessagePersonIdentifiers,
  buildIMessageSourceUrl,
  describeMediaAttachment,
  mediaAttachmentNoun,
} from "./imessage-normalizer.js";
import { validateAppleIMessageSyncCursor } from "./imessage-types.js";
import { listIMessageChats } from "./imessage-chat-list.js";
import {
  imessageAttachmentFilename,
  resolveIMessageAttachment,
  type IMessageAttachmentRow,
} from "./imessage-attachment-type.js";
import { throwOnOpenFailure } from "./db-helpers/internal.js";
import { cycleProcessedAfter, cycleProcessedBefore } from "./cycle-progress.js";
import { IMessagePreviewLedger, type PreviewLedgerEntry } from "./imessage-preview-ledger.js";
import { renderIMessageThumbnail } from "./imessage-thumbnails.js";
import type {
  AttachmentInfo,
  AttachmentExtractionConfig,
  AttachmentExtractFn,
  AudioTranscribeFn,
  ExtractionResult,
} from "@omnesis/core";
import type {
  RenderedDocumentPreview,
  SourcePreviewSink,
  SyncCursor,
  SyncProgress,
  SyncResult,
} from "@omnesis/source-sdk";
import type { DocumentInput, FilterListItem, SyncIssue } from "@omnesis/types";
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
/**
 * A day signature is `content[~state][+names]`: the hash of its messages, the
 * hash of their read, delivery, edit and unsend state, and the hash of its
 * handles' contact names. A part with nothing in it is left out, so a day's
 * content part stays what it was before the other parts existed, and a day
 * whose content part is unchanged is only restated (see
 * `MAX_REBUILT_DAYS_PER_RUN`).
 */
const DAY_SIGNATURE_STATE_SEPARATOR = "~";
const DAY_SIGNATURE_NAMES_SEPARATOR = "+";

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

interface IMessageDaySnapshot {
  externalIds: string[];
  daySignatures: Record<string, string>;
  signature: string;
  /** Day-chats holding a photo, video or PDF that becomes a child, with how many. */
  mediaDays: Map<string, number>;
}

interface IMessageSnapshotReconciliation {
  documents: DocumentInput[];
  presentExternalIds?: string[];
  snapshotSignature?: string;
  daySignatures?: Record<string, string>;
  mediaBackfill?: IMessageMediaBackfill;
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
  /** Makes one thumbnail; `renderIMessageThumbnail` unless a test supplies one. */
  renderPreview?: (filePath: string, mimeType: string) => Promise<RenderedDocumentPreview | null>;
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
    this.previews = opts.previews;
    this.previewLedgerPath = opts.previewLedgerPath;
    this.thumbnailsSwitchedOff = opts.thumbnailsSwitchedOff === true && !opts.previews;
    this.renderPreview =
      opts.renderPreview ?? ((filePath, mimeType) => renderIMessageThumbnail(filePath, mimeType));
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
    const maxMessageRowId = getMaxMessageRowId(db);
    if (state && state.lastRowId > maxMessageRowId) {
      log.warn(
        `iMessage ROWID watermark ${state.lastRowId} exceeds database max ${maxMessageRowId} — re-bootstrapping`,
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
      const row = db
        .prepare(
          `SELECT MIN(CASE WHEN date >= ? THEN ROWID END) as minRecentRowId,
                  COALESCE(MAX(ROWID), 0) as maxRowId
             FROM message`,
        )
        .get(cutoffNs) as { minRecentRowId: number | null; maxRowId: number };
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

    if (pageRows.length === 0) {
      // Only a pass that read no new message takes a share of the media
      // backfill, so a pass carrying new messages is never held up by it.
      const reconciled = await this.reconcileSnapshot(db, cutoffNs, state, new Set<string>(), {
        progress: mediaBackfill,
      });
      const { documents, presentExternalIds, snapshotSignature, daySignatures } = reconciled;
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
          lastSnapshotSignature: snapshotSignature,
          lastDaySignatures: daySignatures,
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
    const affectedDays = new Map<
      string,
      { chatIdentifier: string; date: string; chatInfo: IMessageChatInfo }
    >();
    // Group rosters are reused across every day of the same chat in a page;
    // memoise per chat so the roster lookup runs once per chat, not per day.
    const rosterCache = new Map<string, string[]>();

    for (const row of pageRows) {
      if (!row.chatIdentifier) continue;
      const affected = this.resolveAffectedDayForRow(db, row, cutoffNs, rosterCache);
      if (!affected) continue;
      if (!affectedDays.has(affected.key)) {
        affectedDays.set(affected.key, {
          chatIdentifier: affected.chatIdentifier,
          date: affected.date,
          chatInfo: affected.chatInfo,
        });
      }
    }

    // For each affected day+chat, get all renderable messages for that day
    // plus every tapback row targeting those messages, then rebuild the full
    // parent document and attachment child docs.
    const documents: DocumentInput[] = [];
    const emittedDayKeys = new Set<string>();
    for (const [key, { chatIdentifier, date, chatInfo }] of affectedDays) {
      documents.push(
        ...(await this.buildDayDocuments(db, chatIdentifier, date, chatInfo, cutoffNs)),
      );
      emittedDayKeys.add(key);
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
          const countRow = db
            .prepare("SELECT COUNT(*) as count FROM message WHERE ROWID > ? AND date >= ?")
            .get(lastRowId, cutoffNs) as { count: number };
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

    // Snapshot reconciliation: when the cursor has caught up to the tail,
    // enumerate the complete current source ID set (parent day docs AND
    // attachment child docs). The same scan computes per-day content
    // signatures; if a day changed without a new ROWID (edit, unsend,
    // tapback removal, local attachment file arrival, a contact renamed in
    // the Mac's Contacts), re-emit just that day.
    let presentExternalIds: string[] | undefined;
    let snapshotSignature = state?.lastSnapshotSignature;
    let daySignatures = state?.lastDaySignatures;
    if (!hasMore) {
      const reconciled = await this.reconcileSnapshot(db, cutoffNs, state, emittedDayKeys);
      documents.push(...reconciled.documents);
      ({ presentExternalIds, snapshotSignature, daySignatures } = reconciled);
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
        lastSnapshotSignature: snapshotSignature,
        lastDaySignatures: daySignatures,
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
    rosterCache: Map<string, string[]>,
  ): { key: string; chatIdentifier: string; date: string; chatInfo: IMessageChatInfo } | null {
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

    if (cutoffNs !== null && docRow.date < cutoffNs) return null;

    const date = formatDateKey(imessageDateToDate(docRow.date));
    const key = `${docRow.chatIdentifier}:${date}`;
    return {
      key,
      chatIdentifier: docRow.chatIdentifier,
      date,
      chatInfo: this.chatInfoFromRow(db, docRow, rosterCache),
    };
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

  private async buildDayDocuments(
    db: Db,
    chatIdentifier: string,
    date: string,
    chatInfo: IMessageChatInfo | null,
    cutoffNs: number | null,
  ): Promise<DocumentInput[]> {
    // Reading chat.db is synchronous; giving the event loop a turn before each
    // day keeps the collector answering the gateway through a long run.
    await nextTurn();
    const rosterCache = new Map<string, string[]>();
    const { rows, attMap } = this.fetchRenderableRowsForDay(db, chatIdentifier, date, cutoffNs);
    if (rows.length === 0) return [];

    const info = chatInfo ?? this.chatInfoFromRow(db, rows[0], rosterCache);
    const tapbackRows = this.fetchTapbacksForTargets(
      db,
      chatIdentifier,
      rows.map((r) => r.guid),
    );
    const dayParsed = [...rows, ...tapbackRows]
      .map((row) => this.parseMessageRow(row, attMap))
      .filter((msg): msg is ParsedIMessage => msg !== null);

    if (dayParsed.length === 0) return [];

    // Transcribe voice clips inline before rendering, so the spoken text lands
    // in the conversation document and is searchable.
    await this.transcribeDayAudio(dayParsed, info, `${chatIdentifier}:${date}`);

    const doc = normalizeDayChat(
      date,
      dayParsed,
      info,
      this.providerId,
      this.id,
      this.isTranscriptionVocabularyEnabled?.() === true,
    );
    const attachmentDocs = await this.extractAttachments(doc, dayParsed, attMap, info);
    return [doc, ...attachmentDocs];
  }

  private fetchRenderableRowsForDay(
    db: Db,
    chatIdentifier: string,
    date: string,
    cutoffNs: number | null,
  ): { rows: RawIMessage[]; attMap: Map<number, RawIMessageAttachment[]> } {
    const dayStart = new Date(`${date}T00:00:00.000Z`);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
    const dayStartNs = isoToImessageNs(dayStart.toISOString());
    const dayEndNs = isoToImessageNs(dayEnd.toISOString());
    const lowerBound = cutoffNs === null ? dayStartNs : Math.max(dayStartNs, cutoffNs);

    const rows = this.fetchMessageRows(
      db,
      "WHERE c.chat_identifier = ? AND m.date >= ? AND m.date < ? ORDER BY m.ROWID ASC",
      [chatIdentifier, lowerBound, dayEndNs],
    ).filter(isRenderableMessageRow);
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

  // See #1464 — planned: stop reading the whole history on every sync.
  private buildIMessageSnapshot(db: Db, cutoffNs: number | null): IMessageDaySnapshot {
    const rows = this.fetchMessageRows(
      db,
      "WHERE c.chat_identifier IS NOT NULL ORDER BY c.chat_identifier ASC, m.date ASC, m.ROWID ASC",
      [],
    );
    const renderableRows = rows.filter(
      (row) => isRenderableMessageRow(row) && (cutoffNs === null || row.date >= cutoffNs),
    );
    const rowsByGuid = new Map(renderableRows.map((row) => [row.guid, row]));
    const dayParts = new Map<string, string[]>();
    const dayStateParts = new Map<string, string[]>();
    const dayRows = new Map<string, RawIMessage[]>();
    /** Every handle a day's document names: its chat's, and its senders'. */
    const dayHandles = new Map<string, Set<string>>();
    const rosterCache = new Map<string, string[]>();

    for (const row of renderableRows) {
      const key = dayKeyForRow(row);
      const parts = dayParts.get(key) ?? [];
      parts.push(messageSignaturePart(row));
      const state = messageStateSignaturePart(row);
      if (state) {
        const stateParts = dayStateParts.get(key) ?? [];
        stateParts.push(state);
        dayStateParts.set(key, stateParts);
      }
      const roster =
        row.chatHandleCount > 1
          ? this.fetchChatRoster(db, row.chatIdentifier, rosterCache)
          : undefined;
      if (roster) {
        parts.push(`roster:${roster.join("\u0000")}`);
      }
      dayParts.set(key, parts);

      let handles = dayHandles.get(key);
      if (!handles) {
        handles = new Set(roster ?? [row.chatIdentifier]);
        dayHandles.set(key, handles);
      }
      if (!row.isFromMe && row.contactId) handles.add(row.contactId);

      const groupedRows = dayRows.get(key) ?? [];
      groupedRows.push(row);
      dayRows.set(key, groupedRows);
    }

    for (const row of rows) {
      if (!isTapback(row.associatedMessageType) && !isTapbackRemoval(row.associatedMessageType)) {
        continue;
      }
      const targetGuid = normalizeAssociatedMessageGuid(row.associatedMessageGuid);
      if (!targetGuid) continue;
      const target = rowsByGuid.get(targetGuid);
      if (!target) continue;
      const key = dayKeyForRow(target);
      const parts = dayParts.get(key) ?? [];
      parts.push(tapbackSignaturePart(row));
      dayParts.set(key, parts);
      if (!row.isFromMe && row.contactId) dayHandles.get(key)?.add(row.contactId);
    }

    const attMap = this.fetchAttachmentsForMessages(
      db,
      renderableRows.map((row) => row.rowId),
    );
    for (const [key, groupedRows] of dayRows) {
      const parts = dayParts.get(key) ?? [];
      for (const row of groupedRows) {
        for (const att of attMap.get(row.rowId) ?? []) {
          parts.push(attachmentSignaturePart(att));
        }
      }
      dayParts.set(key, parts);
    }

    const daySignatures: Record<string, string> = {};
    const externalIds: string[] = [];
    const mediaDays = new Map<string, number>();
    for (const [key, parts] of Array.from(dayParts.entries()).sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const contentSignature = computeContentHash(parts.sort().join("\n"));
      const stateParts = dayStateParts.get(key);
      const state = stateParts ? computeContentHash(stateParts.sort().join("\n")) : undefined;
      const names = this.namesSignature(dayHandles.get(key));
      daySignatures[key] =
        contentSignature +
        (state ? `${DAY_SIGNATURE_STATE_SEPARATOR}${state}` : "") +
        (names ? `${DAY_SIGNATURE_NAMES_SEPARATOR}${names}` : "");
      externalIds.push(key);
      if (this.attachmentConfig.enabled) {
        const entries = this.collectEligibleAttachmentEntries(dayRows.get(key) ?? [], attMap);
        externalIds.push(...enumerateAttachmentExternalIdsForDay(key, entries));
        const media = entries.filter(
          (entry) => mediaAttachmentNoun(entry.mimeType) !== undefined,
        ).length;
        if (media > 0) mediaDays.set(key, media);
      }
    }
    externalIds.sort();
    const signature = computeContentHash(
      Object.entries(daySignatures)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, sig]) => `${key}\u0000${sig}`)
        .join("\n") + `\nids\n${externalIds.join("\n")}`,
    );

    return { externalIds, daySignatures, signature, mediaDays };
  }

  /**
   * Snapshot reconciliation, run once the cursor has caught up to the tail:
   * enumerate the complete current source ID set (parent day docs AND
   * attachment child docs), re-emit the days whose signature changed without
   * a new ROWID, and retry the voice clips that are due.
   *
   * Days changed beyond this run's share keep their previous signature (or
   * none, if never rendered), and the snapshot signature is left unset, so the
   * next run compares again and takes the next share.
   *
   * With `mediaBackfill`, the run also takes a share of the media backfill
   * from where its `progress` left off and returns where it got to; without
   * it, it returns no progress, for the caller to carry what it had.
   */
  private async reconcileSnapshot(
    db: Db,
    cutoffNs: number | null,
    state: AppleIMessageSyncCursor | null,
    emittedDayKeys: Set<string>,
    mediaBackfill?: { progress: IMessageMediaBackfill | undefined },
  ): Promise<IMessageSnapshotReconciliation> {
    const documents: DocumentInput[] = [];
    const newSnapshot = this.buildIMessageSnapshot(db, cutoffNs);
    let presentExternalIds: string[] | undefined;
    let snapshotSignature = state?.lastSnapshotSignature;
    let daySignatures = state?.lastDaySignatures;
    if (newSnapshot.signature !== state?.lastSnapshotSignature) {
      presentExternalIds = newSnapshot.externalIds;
      const rebuilt = await this.rebuildChangedDays(
        db,
        cutoffNs,
        state?.lastDaySignatures,
        newSnapshot.daySignatures,
        emittedDayKeys,
        state !== null && state.lastDaySignatures === undefined,
      );
      documents.push(...rebuilt.documents);
      daySignatures = newSnapshot.daySignatures;
      snapshotSignature = newSnapshot.signature;
      if (rebuilt.deferred.length > 0) {
        // A deferred day keeps the signature it was last rendered under, or
        // none if it was never rendered, so the next run finds it changed.
        daySignatures = { ...newSnapshot.daySignatures };
        for (const key of rebuilt.deferred) {
          const previous = state?.lastDaySignatures?.[key];
          if (previous !== undefined) daySignatures[key] = previous;
          else delete daySignatures[key];
        }
        snapshotSignature = undefined;
        log.info(
          `${rebuilt.deferred.length} more day-chats changed than one run re-renders; they follow on the next syncs`,
        );
      }
    }
    documents.push(
      ...(await this.rebuildDueTranscriptionDays(
        db,
        cutoffNs,
        newSnapshot.daySignatures,
        emittedDayKeys,
      )),
    );
    const backfill = mediaBackfill
      ? await this.backfillMediaDays(
          db,
          cutoffNs,
          newSnapshot.mediaDays,
          mediaBackfill.progress,
          emittedDayKeys,
        )
      : undefined;
    if (backfill) documents.push(...backfill.documents);
    return {
      documents,
      presentExternalIds,
      snapshotSignature,
      daySignatures,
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
    mediaDays: ReadonlyMap<string, number>,
    progress: IMessageMediaBackfill | undefined,
    alreadyEmitted: Set<string>,
  ): Promise<{ documents: DocumentInput[]; mediaBackfill?: IMessageMediaBackfill }> {
    // Nothing becomes a child while extraction is off, so nothing is owed yet.
    if (!this.attachmentConfig.enabled) return { documents: [], mediaBackfill: progress };
    const resuming = progress?.version === IMESSAGE_MEDIA_RENDER_VERSION ? progress : undefined;
    if (resuming && resuming.before === undefined)
      return { documents: [], mediaBackfill: resuming };
    const before = resuming?.before;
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
        ...(await this.buildDayDocuments(db, parsed.chatIdentifier, parsed.date, null, cutoffNs)),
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
   * Re-emit the days whose signature changed: first the days whose messages
   * or files changed, then the days only restated (their contact names or
   * message state differ), newest first within each. At most
   * `MAX_REBUILT_DAYS_PER_RUN` are rebuilt; the rest come back as `deferred`.
   */
  private async rebuildChangedDays(
    db: Db,
    cutoffNs: number | null,
    previous: Record<string, string> | undefined,
    current: Record<string, string>,
    alreadyEmitted: Set<string>,
    rebuildAllWhenPreviousMissing = false,
  ): Promise<{ documents: DocumentInput[]; deferred: string[] }> {
    if (!previous && !rebuildAllWhenPreviousMissing) return { documents: [], deferred: [] };
    this.forgetVanishedDays(previous, current);
    const changed: string[] = [];
    const restated: string[] = [];
    for (const [key, signature] of Object.entries(current)) {
      if (alreadyEmitted.has(key)) continue;
      const before = previous?.[key];
      if (before === signature) continue;
      if (before !== undefined && daySignatureContent(before) === daySignatureContent(signature)) {
        restated.push(key);
      } else {
        changed.push(key);
      }
    }
    const due = [
      ...changed.sort(compareDayKeysNewestFirst),
      ...restated.sort(compareDayKeysNewestFirst),
    ];
    const deferred = due.slice(MAX_REBUILT_DAYS_PER_RUN);

    const documents: DocumentInput[] = [];
    for (const key of due.slice(0, MAX_REBUILT_DAYS_PER_RUN)) {
      const parsed = parseDayExternalId(key);
      if (!parsed) continue;
      documents.push(
        ...(await this.buildDayDocuments(db, parsed.chatIdentifier, parsed.date, null, cutoffNs)),
      );
      alreadyEmitted.add(key);
    }
    return { documents, deferred };
  }

  /**
   * Drop what the sidecar keeps for the day-chats the snapshot no longer
   * lists — their messages deleted, or now older than the data cutoff — so
   * neither a clip's retry nor a file's text outlives the day that held it.
   */
  private forgetVanishedDays(
    previous: Record<string, string> | undefined,
    current: Record<string, string>,
  ): void {
    if (!previous || !this.hasTranscriptSidecar()) return;
    const vanished = Object.keys(previous).filter((key) => !(key in current));
    if (vanished.length === 0) return;
    const cache = this.extractionCache();
    for (const key of vanished) cache?.forgetDay(key);
  }

  /**
   * Re-render the day-chats holding a voice clip whose next transcription
   * attempt is due, so a clip is retried on its schedule rather than when its
   * day happens to change. A day the snapshot no longer lists has nothing
   * left to retry.
   */
  private async rebuildDueTranscriptionDays(
    db: Db,
    cutoffNs: number | null,
    current: Record<string, string>,
    alreadyEmitted: Set<string>,
  ): Promise<DocumentInput[]> {
    if (!this.transcribeAudio || !this.hasTranscriptSidecar()) return [];
    const cache = this.getTranscriptCache();
    const documents: DocumentInput[] = [];
    for (const key of cache.dueDayKeys(Date.now(), MAX_DUE_TRANSCRIPTION_DAYS_PER_RUN)) {
      if (alreadyEmitted.has(key)) continue;
      const parsed = key in current ? parseDayExternalId(key) : null;
      const dayDocuments = parsed
        ? await this.buildDayDocuments(db, parsed.chatIdentifier, parsed.date, null, cutoffNs)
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

  private collectEligibleAttachmentEntries(
    rows: ReadonlyArray<RawIMessage>,
    attMap: Map<number, RawIMessageAttachment[]>,
  ): IMessageAttachmentEntry[] {
    const carriers = rows.filter((row) => {
      const parsed = this.parseMessageRow(row, attMap);
      return parsed !== null && !parsed.tapback;
    });
    const entries: IMessageAttachmentEntry[] = [];
    for (const { raw } of eachAttachmentOnce(carriers, attMap)) {
      const entry = this.attachmentChildEntry(raw);
      if (entry) entries.push(entry);
    }
    return entries;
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
          const data = new Uint8Array(await readFile(filePath));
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
    sink
      .offer({ externalId: entry.externalId, render: () => this.renderPreview(filePath, mimeType) })
      .then(
        (outcome) => {
          // A ledger closed or replaced since has nothing to record this in.
          if (this.previewLedger === ledger) ledger.record(entry.key, entry.fileSignature, outcome);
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
    const eligibleEntries: IMessageAttachmentEntry[] = [];
    for (const { raw } of carried) {
      const entry = this.attachmentChildEntry(raw);
      if (entry) eligibleEntries.push(entry);
    }
    const seqByAttachmentRowId = new Map<number, number>();
    for (const { item, seq } of assignAttachmentSeqs(
      eligibleEntries,
      (entry) => ({
        filename: entry.filename,
        sizeBytes: entry.raw.totalBytes,
        mimeType: entry.mimeType,
      }),
      (entry) => `${entry.raw.guid ?? ""}:${entry.raw.attachmentRowId}`,
    )) {
      seqByAttachmentRowId.set(item.raw.attachmentRowId, seq);
    }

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
      const childMeta = {
        mimeType,
        sizeBytes: att.totalBytes,
        seq,
        // The parent is a whole day of chat, so its timestamps bound the
        // day rather than dating this file, and its link opens the day's
        // first message. Stamp and link the message that carried it, or
        // every attachment sent that day sorts and opens as if it arrived
        // with the first message.
        occurredAt: msg.date.toISOString(),
        sourceUrl: buildIMessageSourceUrl(msg.guid),
      };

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
        const child = buildAttachmentDocument(parentDoc, filename, outcome.result, childMeta);
        attachmentDocs.push(child);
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
        const child = buildMediaAttachmentDocument(parentDoc, filename, {
          ...childMeta,
          description: describeMediaAttachment(msg, mimeType, chat),
        });
        attachmentDocs.push(child);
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
      const data = new Uint8Array(await readFile(filePath));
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

function getMaxMessageRowId(db: Db): number {
  try {
    const row = db.prepare("SELECT COALESCE(MAX(ROWID), 0) as maxRowId FROM message").get() as {
      maxRowId: number;
    };
    return row.maxRowId;
  } catch {
    return 0;
  }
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
  ].join("\u0000");
}

/** The content part of a day signature, without its state and names parts. */
function daySignatureContent(signature: string): string {
  const ends = [DAY_SIGNATURE_STATE_SEPARATOR, DAY_SIGNATURE_NAMES_SEPARATOR]
    .map((separator) => signature.indexOf(separator))
    .filter((index) => index !== -1);
  return ends.length === 0 ? signature : signature.slice(0, Math.min(...ends));
}

function parseDayExternalId(externalId: string): { chatIdentifier: string; date: string } | null {
  const date = externalId.slice(-10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const sep = externalId.slice(-11, -10);
  if (sep !== ":") return null;
  return { chatIdentifier: externalId.slice(0, -11), date };
}
