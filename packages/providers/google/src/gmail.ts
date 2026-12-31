// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { google, type gmail_v1 } from "googleapis";
import {
  appendGmailMembership,
  GmailDraftAdmissionIncomplete,
  type GmailMembershipApi,
} from "./gmail-membership-inventory.js";

import {
  googleMembershipBudget,
  googleMembershipRequestOptions,
  type GoogleMembershipBudget,
} from "./google-membership-budget.js";

type OAuth2Client = InstanceType<typeof google.auth.OAuth2>;
import {
  createLogger,
  parseDuration,
  computeContentHash,
  extractSchemaOrgDatesFromHtml,
  isAutomatedSenderAddress,
  isAutoSubmittedGenerated,
  mailHeaderRelevancePenalty,
  parseEmailHeader,
  splitEmailList,
  chooseMailBody,
  charsetOfContentType,
  pMap,
  resolveAttachmentConfig,
  shouldExtractAttachment,
  resolveEffectiveMimeType,
  attachmentDocumentIds,
  buildAttachmentDocuments,
  buildMediaAttachmentDocument,
  describeMessagePicture,
  isShownInline,
  formatAttachmentMarkers,
  deriveAttachmentStableId,
  isInlineDecorationImage,
  isFileOfContent,
  DEFAULT_MAX_SIZE_BYTES,
} from "@omnesis/core";
import {
  makeCursorValidator,
  applyDataCutoff,
  decodeBoundedBase64,
  readAttachmentWithPicture,
  readCycleFrontier,
  canReadContent,
} from "@omnesis/source-sdk";
import {
  SourceId,
  ProviderId,
  isTransientSyncError,
  boundedSelfAuthoredText,
} from "@omnesis/types";
import {
  GMAIL_PAGE_SIZE,
  GMAIL_LABEL_CACHE_TTL_MS,
  GOOGLE_FETCH_CONCURRENCY,
  GMAIL_HISTORY_RECOVERY_OVERLAP_MS,
  GMAIL_HISTORY_RECOVERY_FALLBACK_MS,
  GMAIL_QUOTA_UNITS,
  GMAIL_MAX_DRAFTS,
  GMAIL_DRAFT_PAGE_SIZE,
  GMAIL_QUOTA_UNITS_PER_MINUTE,
  GMAIL_QUOTA_BURST_UNITS,
  GMAIL_QUOTA_FLOOR_UNITS_PER_MINUTE,
  GMAIL_QUOTA_DECREASE_FACTOR,
  GMAIL_QUOTA_INCREASE_UNITS_PER_MINUTE,
  GMAIL_QUOTA_QUIET_PERIOD_MS,
  GMAIL_QUOTA_HOLD_MS,
  GMAIL_SYNC_BUDGET_MS,
  type GmailRequest,
} from "./constants.js";
import { googleApiStatus, mapGoogleApiError } from "./api-error.js";
import { readGoogleDownload } from "./download-response.js";
import { QuotaPacer } from "./quota-pacer.js";
import {
  addsToMessage,
  messageContent,
  messageDate,
  messageParts,
  messagePeople,
  partHeader,
  selfAuthoredMailText,
} from "./gmail-message.js";
import { syncGmailBootstrap } from "./gmail-bootstrap-live.js";
import {
  gmailCoverageDetail,
  type GmailPageCursor,
  type GmailSyncCursor,
} from "./gmail-sync-state.js";
import {
  gmailDirection,
  gmailHeaderFields,
  gmailReplyFields,
  gmailTriage,
  gmailTriageHeaderFields,
} from "./gmail-reply.js";
import { gmailDraftExternalId } from "./gmail-draft.js";
import { GmailDraftIdentities } from "./gmail-draft-identities.js";
import { gmailLabelItems, gmailListedLabelIds, gmailRecordLabelIds } from "./gmail-labels.js";
import type {
  AttachmentInfo,
  AttachmentExtractionConfig,
  AttachmentExtractFn,
} from "@omnesis/core";
import type {
  ContentPassPage,
  SourceHost,
  SyncCursor,
  SyncOptions,
  SyncResult,
  HistoryCoverage,
  SyncRun,
  SourcePictures,
} from "@omnesis/source-sdk";
import type { DocumentInput, FilterListItem, ResyncContent } from "@omnesis/types";

export type { GmailSyncCursor } from "./gmail-sync-state.js";

const log = createLogger("source:gmail");

/**
 * How far back a walk bounded by `afterFloor` can claim to reach.
 *
 * An unbounded walk of the mailbox reaches everything Gmail still holds, and
 * is the one case that can vouch. A walk stopped by the operator's own cutoff
 * is missing history by request, and knows exactly what. A walk stopped by a
 * recovery floor is the honest "cannot tell": the gap it skipped may have held
 * mail that no longer exists to re-list — unless the floor was anchored on a
 * watermark, in which case the recovery closes the gap and the mailbox keeps
 * whatever coverage it had before.
 */
function reachOf(
  dataCutoff: Date | undefined,
  recoverAfter: Date | undefined,
  recoveryVouched: boolean,
  prior: HistoryCoverage | undefined,
): HistoryCoverage {
  if (recoverAfter) return recoveryVouched ? (prior ?? "unknown") : "unknown";
  if (dataCutoff) return "partial";
  return "complete";
}

/** A checkpoint must describe a real mailbox instant within this listing's floor. */
function validFrontierTime(ms: number, afterFloor?: Date): boolean {
  return (
    Number.isSafeInteger(ms) &&
    ms > 0 &&
    Number.isFinite(new Date(ms).getTime()) &&
    (afterFloor === undefined || ms >= afterFloor.getTime())
  );
}

function frontierHint(iso: string | undefined, afterFloor?: Date): string | undefined {
  if (typeof iso !== "string") return undefined;
  const ms = Date.parse(iso);
  return validFrontierTime(ms, afterFloor) ? new Date(ms).toISOString() : undefined;
}

/** Google's raw integer timestamp is checkpoint metadata, independent of document dates. */
function receivedTimestamp(raw: string | null | undefined): number | undefined {
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return undefined;
  const ms = Number(raw);
  return validFrontierTime(ms) ? ms : undefined;
}

/** The earlier of an ISO timestamp and an epoch-ms instant, as ISO. */
function earlierIso(iso: string | undefined, ms: number | undefined): string | undefined {
  if (ms === undefined) return iso;
  const prior = iso ? Date.parse(iso) : Number.NaN;
  return !Number.isNaN(prior) && prior <= ms ? iso : new Date(ms).toISOString();
}

/** Later (more recent) of two optional dates, or whichever one is defined. */
function laterDate(a?: Date, b?: Date): Date | undefined {
  if (a && b) return a.getTime() >= b.getTime() ? a : b;
  return a ?? b;
}

/**
 * The last day whose midnight is at or before `instant` everywhere, as Gmail's
 * `after:` operand. Gmail starts a day at midnight Pacific time, eight hours
 * after the UTC day has begun, so the UTC day itself would leave out the mail
 * of its first hours. Twelve hours cover every timezone. A date rather than an
 * exact instant keeps the query the same while a rolling cutoff moves, as the
 * page tokens issued for it expect.
 */
function gmailAfterDate(instant: Date): string {
  const d = new Date(instant.getTime() - 12 * 60 * 60 * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}/${mm}/${dd}`;
}

/** The `messages.list` query for mail after `afterFloor`, spam and trash left out. */
function listQuery(afterFloor: Date | undefined, before?: Date): string {
  let q = "-in:spam -in:trash";
  if (afterFloor) q += ` after:${gmailAfterDate(afterFloor)}`;
  // Seconds since the epoch: Gmail reads a bare number as an exact instant,
  // where a date would be midnight Pacific time.
  if (before) q += ` before:${Math.ceil(before.getTime() / 1000)}`;
  return q;
}

/**
 * How far past the oldest listed message a resumed listing starts. Gmail lists
 * newest first; the overlap re-lists a day of already-read mail (idempotent,
 * since a message's document id is its own) rather than trusting the order to
 * the second.
 */
const GMAIL_RESUME_OVERLAP_MS = 24 * 60 * 60 * 1000;

/**
 * What a resync limited to some content adds to the listing query. Gmail finds
 * attachments by file name only, so a picture sent under a name without one of
 * these endings is not listed.
 */
const CONTENT_FILE_QUERY: Record<ResyncContent, string> = {
  pictures: `{${["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif", "tif", "tiff", "bmp"]
    .map((ending) => `filename:${ending}`)
    .join(" ")}}`,
  pdfs: "filename:pdf",
};

/** Where a resync limited to some content stands in its listing. */
interface GmailContentCursor {
  pageToken?: string;
  /** The oldest message read so far, where the listing starts again without its token. */
  oldestListedAt?: string;
  listBefore?: string;
}

const INVALID_PAGE_TOKEN_PATTERN = /page\s*token/i;

/**
 * Whether Gmail refused a `messages.list` page token: a 400 whose message
 * names the token. Gmail gives no machine-readable reason for it, so the text
 * is the signal, read from the error itself or from the response body.
 */
function isInvalidPageTokenError(err: unknown): boolean {
  if (googleApiStatus(err) !== 400) return false;
  const e = err as {
    message?: unknown;
    response?: { data?: { error?: { message?: unknown } | string } };
  };
  const nested = e.response?.data?.error;
  const nestedMessage = typeof nested === "string" ? nested : nested?.message;
  return [e.message, nestedMessage].some(
    (text) => typeof text === "string" && INVALID_PAGE_TOKEN_PATTERN.test(text),
  );
}

export function isGmailSyncCursor(v: unknown): v is GmailSyncCursor {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  if (c.phase !== "bootstrap" && c.phase !== "incremental") return false;
  if (c.bootstrapLive === undefined) return true;
  const live = c.bootstrapLive;
  if (!live || typeof live !== "object") return false;
  const l = live as Record<string, unknown>;
  const page = (value: unknown): boolean =>
    !!value &&
    typeof value === "object" &&
    ((value as Record<string, unknown>).phase === "bootstrap" ||
      (value as Record<string, unknown>).phase === "incremental") &&
    (value as Record<string, unknown>).bootstrapLive === undefined;
  const history = l.history as Record<string, unknown> | undefined;
  return (
    page(history) &&
    history?.phase === "incremental" &&
    typeof history.historyId === "string" &&
    history.historyId.length > 0 &&
    (l.recovery === undefined ||
      (page(l.recovery) && (l.recovery as Record<string, unknown>).phase === "bootstrap")) &&
    (l.next !== "recovery" || l.recovery !== undefined) &&
    !(l.backfillComplete === true && l.next === "backfill") &&
    (l.next === "history" || l.next === "recovery" || l.next === "backfill") &&
    (l.backfillComplete === undefined || typeof l.backfillComplete === "boolean")
  );
}

const validateGmailSyncCursor = makeCursorValidator(isGmailSyncCursor);

/** Info about an attachment part found in a MIME tree.
 *
 * `size` is `null` when the Gmail API response did not populate `body.size`
 * for this part. Callers must NOT default this to 0 — that would silently
 * bypass the max-size guard. See `shouldExtractAttachment`. */
interface AttachmentPartInfo {
  filename: string;
  mimeType: string;
  attachmentId: string;
  size: number | null;
  /** The part's `Content-ID`, which the HTML body references as `cid:` when it shows the part inline. */
  contentId?: string;
  /** The charset the part's `Content-Type` declares, so a text attachment is read in it. */
  charset?: string;
}

/** Admission evidence must come from real metadata, never the display date fallback. */
function draftAdmissionDate(message: gmail_v1.Schema$Message): string | undefined {
  const header = Date.parse(
    (message.payload ? partHeader(message.payload, "date") : undefined) ?? "",
  );
  const internal =
    message.internalDate && /^\d+$/.test(message.internalDate) ? Number(message.internalDate) : NaN;
  const valid = (value: number) => Number.isFinite(value) && value >= 0 && value <= Date.now();
  const value = valid(header) ? header : valid(internal) ? internal : NaN;
  return Number.isFinite(value) ? new Date(value).toISOString() : undefined;
}

export interface GmailSourceOptions {
  importPolicy?: SourceHost["importPolicy"];
  checkExistingDocumentVersions?: SourceHost["checkExistingDocumentVersions"];
  /** Presence of caller-supplied IDs, scoped to this source by its host. */
  checkExistingExternalIds?: (externalIds: readonly string[]) => Promise<readonly string[]>;
  /** Clock for periodic membership re-enumeration. */
  now?: () => number;
  isTranscriptionVocabularyEnabled?: () => boolean;
  attachmentConfig?: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies; see `SourcePictures`. */
  pictures?: SourcePictures;
  /** Paces this account's Gmail requests. Defaults to the per-user budget. */
  quota?: QuotaPacer;
  /**
   * Whether the owner's unsent drafts are indexed. Defaults to true. When
   * false, no drafts request is made and the drafts already indexed are
   * deleted on the next sync.
   */
  indexDrafts?: boolean;
  /** Source-owned identity mirror, retained when an in-place resync clears its cursor. */
  draftIdentityPath?: string;
  configDir?: string;
}

/**
 * The client library's automatic retries, without 429. A rate limit is a
 * signal to stop: retrying it spends more of the quota it reports as spent,
 * and the pacer and the host's deferral own the wait. Server errors and
 * dropped connections keep the library's retries.
 */
export const GMAIL_RETRY_CONFIG = {
  statusCodesToRetry: [
    [100, 199],
    [408, 408],
    [500, 599],
  ],
};

/** The pacer an account's Gmail source spends its per-user quota through. */
export function gmailQuotaPacer(): QuotaPacer {
  return new QuotaPacer({
    unitsPerMinute: GMAIL_QUOTA_UNITS_PER_MINUTE,
    burstUnits: GMAIL_QUOTA_BURST_UNITS,
    adaptive: {
      floorUnitsPerMinute: GMAIL_QUOTA_FLOOR_UNITS_PER_MINUTE,
      decreaseFactor: GMAIL_QUOTA_DECREASE_FACTOR,
      increaseUnitsPerMinute: GMAIL_QUOTA_INCREASE_UNITS_PER_MINUTE,
      quietMs: GMAIL_QUOTA_QUIET_PERIOD_MS,
      holdMs: GMAIL_QUOTA_HOLD_MS,
    },
  });
}

/** Whether a Google API failure is a rate limit. */
function isRateLimit(err: unknown): boolean {
  return mapGoogleApiError(err).kind === "rate-limit";
}

// Build the user-facing "open in Gmail" URL for a message.
// `#all/<id>` opens the message regardless of which folder/label it lives
// under (inbox, archive, sent, …). `/u/0/` is the account-index slot
// Gmail's own URLs use; `/u/<email>/` is NOT a recognized form (Gmail
// returns "Temporary Error (404)").
//
// `?authuser=<email>` pins the message to the account that received it,
// so multi-account users land in the right inbox instead of whichever account
// happens to sit at index 0 in the browser. The query goes before the `#`
// fragment. Omitted (single-account / legacy `accountId`-less sources) → the
// previous `/u/0/` behaviour, unchanged. The URL canonicalizer tolerates the
// query string, so the dedup key is unaffected.
export function gmailMessageUrl(messageId: string, accountEmail?: string): string {
  const authuser = accountEmail ? `?authuser=${encodeURIComponent(accountEmail)}` : "";
  return `https://mail.google.com/mail/u/0/${authuser}#all/${messageId}`;
}

/** The web link that reopens a draft in Gmail's composer. */
export function gmailDraftUrl(messageId: string, accountEmail?: string): string {
  const authuser = accountEmail ? `?authuser=${encodeURIComponent(accountEmail)}` : "";
  return `https://mail.google.com/mail/u/0/${authuser}#drafts?compose=${messageId}`;
}

/** Whether Gmail refused to show drafts: no access to them (403), or none to show (404). */
function isDraftAccessDenied(err: unknown): boolean {
  const status = googleApiStatus(err);
  return status === 403 || status === 404;
}

// Gmail has no working "open this message" deep link on iOS, so we emit no
// `appUrl` — the iOS app falls back to the web `sourceUrl`. The only
// `googlegmail://` action is `/co` (compose), and mobile Gmail web drops the
// `#all/<id>` fragment that the desktop web app uses to route to a message.
// Don't reintroduce a `googlegmail://` appUrl without device-testing that it
// actually opens the specific message rather than the inbox or composer.

/**
 * What fetching one message came to: its documents and when it reached the
 * mailbox, or that Gmail no longer has it.
 */
type Fetched = { documents: DocumentInput[]; receivedAt?: number } | { gone: true };

/** A message that is mail to index, with when it reached the mailbox. */
interface FetchedMail {
  id: string;
  msg: gmail_v1.Schema$Message;
  payload: gmail_v1.Schema$MessagePart;
}

/** One attachment that became a document. */
interface GmailAttachmentChild {
  filename: string;
  mimeType: string;
  sizeBytes: number | null;
  seq: number;
  /** Absent for a picture that has a document though it holds no text. */
  result?: NonNullable<Awaited<ReturnType<AttachmentExtractFn>>>;
}

/**
 * Gmail source.
 * Fetches emails and normalizes them into Documents.
 */
export class GmailSource {
  readonly id: SourceId;
  readonly providerId: ProviderId;

  private gmail: gmail_v1.Gmail;
  private readonly membershipNow: () => number;
  private readonly importPolicy?: SourceHost["importPolicy"];
  private readonly checkExistingDocumentVersions?: SourceHost["checkExistingDocumentVersions"];
  private readonly checkExistingExternalIds?: GmailSourceOptions["checkExistingExternalIds"];
  private membershipDraftsRun?: string;
  private membershipRun?: { id: string; budget: GoogleMembershipBudget };
  private dataCutoff?: Date;
  private attachmentConfig: AttachmentExtractionConfig;
  private extractAttachment?: AttachmentExtractFn;
  private pictures?: SourcePictures;
  private labelMap: Map<string, string> | null = null;
  private labelMapFetchedAt = 0;
  /** The ids of the account's labels a filter can name, as of the last listing. */
  private listedLabelIds: ReadonlySet<string> = new Set();
  /** Ids seen on a message that the last listing, made for them, did not contain. */
  private readonly absentLabelIds = new Set<string>();
  /**
   * When the current sync began, and the host run it belongs to. A page from
   * a different run starts a fresh budget, so a sync the host abandoned
   * between pages never shortens the next one. Unset between syncs.
   */
  private budget: { runId: string | undefined; startedAt: number } | undefined;
  // The account email (== accountId for multi-account sources). Used to pin
  // "open in Gmail" links to the right account via `?authuser=`.
  private accountEmail?: string;
  private readonly isTranscriptionVocabularyEnabled: () => boolean;
  /** Every Gmail request this account makes takes its units from here first. */
  private readonly quota: QuotaPacer;
  /**
   * The current sync, and the rate limit it hit. Requests of that sync still
   * waiting for their units are not sent once one is hit: each would only be
   * refused too. A new sync starts a new attempt, so a request left over from
   * a halted one stays halted.
   */
  private attempt: { rateLimitedBy?: unknown } = {};
  /**
   * Rate-limited syncs since the last quiet period; the back-off grows with
   * it. Every page is its own sync, so a page landing between two rate limits
   * does not reset it: only a sync that lands a quiet period after the last
   * rate limit does.
   */
  private consecutiveRateLimits = 0;
  /** When a sync last ended on a rate limit. */
  private lastRateLimitAt: number | undefined;
  /**
   * Messages fetched for a bootstrap page that did not land. A rate limit
   * part-way through a page fails the page, and the next sync lists the same
   * page again; what was already fetched is taken from here instead of being
   * fetched twice. Holds one page at most and is emptied when a page lands.
   *
   * Only the bootstrap walk carries: its pages list message ids alone, and
   * changes made after a message was fetched replay from the history the
   * walk pinned. An incremental page lists the changes themselves, and a
   * retry of it can name a change the carried copy predates.
   */
  private readonly carried = new Map<string, Fetched>();
  /** See {@link GmailSourceOptions.indexDrafts}. */
  private readonly indexDrafts: boolean;
  private readonly draftIdentities: GmailDraftIdentities;
  constructor(
    auth: OAuth2Client,
    accountId?: string,
    dataCutoff?: string,
    opts?: GmailSourceOptions,
  ) {
    this.gmail = google.gmail({ version: "v1", auth, retryConfig: GMAIL_RETRY_CONFIG });
    this.quota = opts?.quota ?? gmailQuotaPacer();
    this.membershipNow = opts?.now ?? Date.now;
    this.checkExistingExternalIds = opts?.checkExistingExternalIds;
    this.importPolicy =
      opts?.importPolicy === undefined ? undefined : Object.freeze({ ...opts.importPolicy });
    this.checkExistingDocumentVersions = opts?.checkExistingDocumentVersions;
    this.id = SourceId(accountId ? `gmail:${accountId}` : "gmail");
    this.providerId = ProviderId(accountId ? `google:${accountId}` : "google");
    this.accountEmail = accountId;
    this.isTranscriptionVocabularyEnabled = opts?.isTranscriptionVocabularyEnabled ?? (() => false);
    this.attachmentConfig = opts?.attachmentConfig ?? resolveAttachmentConfig();
    this.extractAttachment = opts?.extractAttachment;
    this.pictures = opts?.pictures;
    this.indexDrafts = opts?.indexDrafts ?? true;
    this.draftIdentities = new GmailDraftIdentities(
      this.providerId,
      this.id,
      opts?.draftIdentityPath,
      opts?.configDir,
    );
    if (dataCutoff) {
      this.dataCutoff = new Date(dataCutoff);
      log.info(`Data cutoff: ${dataCutoff}`);
    }
  }

  /**
   * Map of opaque label IDs (e.g. "Label_1234567890") to their human-readable
   * names. System labels (INBOX, STARRED, …) are their own names so they fall
   * through unchanged. Cached with a 1h TTL; refreshed on demand when an
   * unknown ID is seen in case the user just created a new label.
   */
  private async getLabelMap(forceRefresh = false): Promise<Map<string, string>> {
    if (
      !forceRefresh &&
      this.labelMap &&
      Date.now() - this.labelMapFetchedAt < GMAIL_LABEL_CACHE_TTL_MS
    ) {
      return this.labelMap;
    }
    try {
      await this.fetchLabels();
      return this.labelMap!;
    } catch (err) {
      // A rate limit fails the page: the fallback below would tag messages
      // with raw label ids, and the page would land with them.
      if (isRateLimit(err)) throw err;
      // With no listing at all, a message's label ids could not be told from
      // "none", so the page fails and is read again.
      // The same goes for a listing asked for because a message names a
      // label the last one lacks: its id would be left off the record.
      if (!this.labelMap || forceRefresh) throw err;
      log.warn(`Failed to fetch Gmail labels: ${err instanceof Error ? err.message : String(err)}`);
      return this.labelMap;
    }
  }

  /**
   * The account's labels, from one `labels.list` request, which Gmail does
   * not page. Every read also renews the id-to-name map messages are tagged
   * from, so a renamed label is known by its new name from then on.
   */
  private async fetchLabels(): Promise<gmail_v1.Schema$Label[]> {
    const res = await this.request("labelsList", () =>
      this.gmail.users.labels.list({ userId: "me" }),
    );
    const labels = res.data.labels ?? [];
    const map = new Map<string, string>();
    for (const label of labels) {
      if (label.id && label.name) map.set(label.id, label.name);
    }
    this.labelMap = map;
    this.listedLabelIds = gmailListedLabelIds(labels);
    this.absentLabelIds.clear();
    this.labelMapFetchedAt = Date.now();
    return labels;
  }

  /**
   * The labels that exist in the account, for the list a filter picks from.
   * One paced `labels.list` request however many messages the mailbox holds;
   * a failure throws, so a list is never published in part.
   */
  async listLabels(): Promise<FilterListItem[]> {
    try {
      return gmailLabelItems(await this.fetchLabels());
    } catch (error: unknown) {
      throw mapGoogleApiError(error);
    }
  }

  private async resolveLabels(labelIds: string[]): Promise<string[]> {
    if (labelIds.length === 0) return [];
    let map = await this.getLabelMap();
    // A label made since the last listing: list again, once. An id the fresh
    // listing still lacks belongs to a label deleted meanwhile, and is not
    // asked about again until the next listing.
    const unlisted = (id: string) => !map.has(id) && !this.absentLabelIds.has(id);
    if (labelIds.some(unlisted)) {
      map = await this.getLabelMap(true);
      for (const id of labelIds) if (!map.has(id)) this.absentLabelIds.add(id);
    }
    return labelIds.map((id) => map.get(id) ?? id);
  }

  async sync(cursor: SyncCursor | null, opts?: SyncOptions): Promise<SyncResult> {
    const state = validateGmailSyncCursor(cursor) ?? { phase: "bootstrap" };

    // One typed boundary for both phases. It is the only thing that
    // classifies a failure from the bootstrap walk, from the history listing,
    // from the per-message fetch they fan out, or from an attachment download.
    // Without it those reach the collector as raw SDK throws: kind `unknown`,
    // and a transport failure reading `fetch failed` with nothing to say which
    // request died. It is also where a rate limit learns how many syncs in a
    // row have ended on one, which sets how long the host waits.
    const startedAt = this.budgetStart(opts?.run);
    const inventoryBudget = this.inventoryBudget(opts);
    this.attempt = {};
    try {
      const bootstrapping = state.phase === "bootstrap" || !state.historyId;
      let result: SyncResult = bootstrapping
        ? await syncGmailBootstrap(state, {
            bootstrap: (page) => this.bootstrapSync(page),
            incremental: (page) => this.incrementalSync(page),
            recoverHistory: (page) => this.recoverFromExpiredHistory(page, "unanchored"),
            historicalCoverage: (page) =>
              reachOf(
                this.dataCutoff,
                page.recoverAfter ? new Date(page.recoverAfter) : undefined,
                page.recoveryVouched === true,
                page.coverage,
              ),
            pinHistory: async () => {
              const startedAt = new Date().toISOString();
              const profile = await this.request("getProfile", () =>
                this.gmail.users.getProfile({ userId: "me" }),
              );
              if (!profile.data.historyId) throw new Error("Gmail profile returned no history ID");
              return { historyId: profile.data.historyId, startedAt };
            },
          })
        : await this.incrementalSync(state);
      // The page that ends the walk of the whole mailbox read its messages over
      // many requests, some before the history anchor; the next sync's history
      // is what says nothing since is missing.
      // It is dated from the walk's start, which its end leaves as the watermark.
      if (bootstrapping) {
        const { lastSyncAt } = result.cursor as GmailSyncCursor;
        result.frontier = result.hasMore
          ? undefined
          : readCycleFrontier(lastSyncAt ? { startedAt: lastSyncAt } : undefined);
      }
      const mailUnfinished = result.hasMore;
      const draftRun = opts?.membershipInventory ? opts.run?.id : undefined;
      const draftsRead = await this.attachDrafts(
        state,
        result,
        bootstrapping,
        draftRun !== undefined && this.membershipDraftsRun === draftRun,
        opts?.signal,
        inventoryBudget,
      );
      if (draftsRead && draftRun !== undefined) this.membershipDraftsRun = draftRun;
      result = await appendGmailMembership(
        state,
        result,
        opts,
        this.membershipApi(opts?.signal, result.cursor as GmailSyncCursor, inventoryBudget),
        this.membershipNow(),
        inventoryBudget,
      );
      if (result.hasMore && Date.now() - startedAt >= GMAIL_SYNC_BUDGET_MS) {
        log.info(
          `Sync of ${this.id} paused after ${Math.round(GMAIL_SYNC_BUDGET_MS / 60_000)} minutes; the next sync continues it`,
        );
        result.hasMore = false;
      }
      // Paused with mail still to read: the sync ends here, the read does not.
      if (mailUnfinished && !result.hasMore) result.frontier = { upstreamRead: false };
      if (!result.hasMore) this.budget = undefined;
      if (
        this.lastRateLimitAt === undefined ||
        Date.now() - this.lastRateLimitAt >= GMAIL_QUOTA_QUIET_PERIOD_MS
      ) {
        this.consecutiveRateLimits = 0;
      }
      this.carried.clear();
      return result;
    } catch (error: unknown) {
      this.budget = undefined;
      throw this.classified(error);
    }
  }

  /** A failure as the host understands it, noting a rate limit so the next wait is longer. */
  private classified(error: unknown) {
    const mapped = mapGoogleApiError(error, {
      consecutiveRateLimits: this.consecutiveRateLimits + 1,
    });
    if (mapped.kind === "rate-limit") {
      this.consecutiveRateLimits += 1;
      this.lastRateLimitAt = Date.now();
    }
    return mapped;
  }

  /**
   * One page of a resync limited to pictures or PDFs: the messages Gmail finds
   * by file name, newest first, and of each only the attachments asked for.
   * The mail itself, the drafts and the source's own cursor are left alone.
   */
  async syncContent(
    cursor: SyncCursor | null,
    { content, signal }: { content: ResyncContent; signal: AbortSignal },
  ): Promise<ContentPassPage> {
    const page: ContentPassPage = { documents: [], cursor: {}, hasMore: false, seen: 0, failed: 0 };
    if (
      !canReadContent(content, {
        attachmentConfig: this.attachmentConfig,
        extractAttachment: this.extractAttachment,
        pictures: this.pictures,
      })
    )
      return page;
    this.attempt = {};
    try {
      const state = (cursor ?? {}) as GmailContentCursor;
      const { res, listBefore } = await this.listPage(
        state,
        this.dataCutoff,
        CONTENT_FILE_QUERY[content],
      );
      const ids = (res.data.messages ?? []).flatMap((m) => m.id ?? []);
      let oldest: number | undefined;
      const read = await pMap(
        ids,
        async (id) => {
          signal.throwIfAborted();
          const mail = await this.fetchMail(id);
          if (!("payload" in mail)) return [];
          const received = receivedTimestamp(mail.msg.internalDate);
          if (received !== undefined) oldest = Math.min(oldest ?? received, received);
          const parts = messageParts(mail.payload);
          const body = chooseMailBody(parts);
          const files = await this.readAttachments(id, mail.payload, parts.html, body, content);
          page.seen += files.infos.length;
          page.failed = (page.failed ?? 0) + files.failed;
          if (files.children.length === 0) return [];
          return this.attachmentDocuments(
            await this.mailDocument(mail, files.infos),
            files.children,
          );
        },
        { concurrency: GOOGLE_FETCH_CONCURRENCY },
      );
      page.documents = applyDataCutoff(read.flat(), this.dataCutoff);
      if (res.data.nextPageToken) {
        page.hasMore = true;
        page.cursor = {
          pageToken: res.data.nextPageToken,
          oldestListedAt: earlierIso(state.oldestListedAt, oldest),
          listBefore,
        } satisfies GmailContentCursor;
      }
      return page;
    } catch (error: unknown) {
      throw this.classified(error);
    }
  }

  /**
   * Bring the drafts up to date on the sync's result. Drafts are read on the
   * first page of a bootstrap, so they show before a long walk ends, and on
   * the last page of every incremental sync; other pages carry the map along.
   *
   * Draft API failures never cost the mail page they ride on: when reading them fails,
   * rate limit included, the page lands with the drafts as they were known,
   * and the next page that reads drafts tries again. Identity-state conflicts
   * or failed durable writes reject the page so it cannot commit a new identity.
   *
   * With drafts switched off, no drafts request is made: the page deletes the
   * documents of every draft the map holds and carries an empty map, so
   * switching them back on starts from a fresh listing. Only the draft map is
   * touched either way; the mail cursor is the page's own.
   */
  private async attachDrafts(
    state: GmailSyncCursor,
    result: SyncResult,
    bootstrapping: boolean,
    draftsAlreadyRead = false,
    signal?: AbortSignal,
    inventoryBudget?: GoogleMembershipBudget,
  ): Promise<boolean> {
    const cursor = result.cursor as GmailSyncCursor;
    const identities = await this.draftIdentities.load(state.draftExternalIds);
    // Cursors from the draft-namespace implementation already prove their identity.
    for (const id of Object.keys(state.drafts ?? {})) {
      const canonical = gmailDraftExternalId(id);
      if (
        state.draftExternalIds === undefined &&
        identities[id] !== undefined &&
        identities[id] !== canonical
      ) {
        throw new Error("Gmail draft cursor identity conflicts with retained source state");
      }
      identities[id] ??= canonical;
    }
    if (!this.indexDrafts) {
      for (const id of Object.keys(state.drafts ?? {})) {
        const externalId = identities[id]!;
        if (
          externalId === gmailDraftExternalId(id) ||
          (await this.canRetireDraftAnchor(externalId, signal, inventoryBudget))
        ) {
          result.deletedExternalIds.push(externalId);
        }
      }
      await this.draftIdentities.commit(identities, signal);
      result.cursor = {
        ...cursor,
        drafts: undefined,
        draftExternalIds: identities,
        draftDates: undefined,
        draftsRetired: undefined,
      } satisfies GmailSyncCursor;
      return false;
    }
    const due =
      !draftsAlreadyRead &&
      (bootstrapping
        ? !state.pageToken && !state.bootstrapLive
        : cursor.phase === "incremental" && !result.hasMore);
    let drafts = state.drafts;
    let draftDates = state.draftDates;
    let draftsRetired = state.draftsRetired;
    if (due) {
      try {
        const synced = await this.syncDrafts(
          state.drafts ?? {},
          identities,
          state.draftDates ?? {},
          state.draftsRetired ?? {},
          signal,
          inventoryBudget,
        );
        // History may already see a sent message while the draft read still
        // reports its preceding state. Never retire mail this page just read.
        const currentMail = new Set(result.documents.map((document) => document.externalId));
        result.documents.push(
          ...synced.documents.filter((document) => !currentMail.has(document.externalId)),
        );
        result.deletedExternalIds = [
          ...new Set([
            ...result.deletedExternalIds,
            ...synced.deletedExternalIds.filter((id) => !currentMail.has(id)),
          ]),
        ];
        drafts = synced.drafts;
        draftDates = synced.draftDates;
        draftsRetired = synced.draftsRetired;
        if (synced.unread) result.frontier = { ...result.frontier, gaps: ["Drafts"] };
      } catch (error: unknown) {
        const reason = mapGoogleApiError(error).message;
        log.warn(
          `Gmail drafts not synced for ${this.accountLabel}, keeping known drafts: ${reason}`,
        );
        result.frontier = { ...result.frontier, gaps: ["Drafts"] };
      }
    }
    // Do not let history retire an older message id still anchoring an active draft.
    const activeAnchors = new Set(Object.keys(drafts ?? {}).map((id) => identities[id]));
    result.deletedExternalIds = result.deletedExternalIds.filter((id) => !activeAnchors.has(id));
    await this.draftIdentities.commit(identities, signal);
    result.cursor = {
      ...cursor,
      draftExternalIds: identities,
      drafts: drafts && Object.keys(drafts).length > 0 ? drafts : undefined,
      draftDates: draftDates && Object.keys(draftDates).length > 0 ? draftDates : undefined,
      draftsRetired:
        draftsRetired && Object.keys(draftsRetired).length > 0 ? draftsRetired : undefined,
    } satisfies GmailSyncCursor;
    return due;
  }

  /** Negative admission uses the current clock and the immutable semantic policy. */
  private draftVersionAdmissible(sourceCreatedAt?: string): boolean {
    if (this.importPolicy === undefined) return this.dataCutoff === undefined;
    if (this.importPolicy.maxAge === null) return true;
    const date = sourceCreatedAt ? Date.parse(sourceCreatedAt) : NaN;
    return (
      Number.isFinite(date) &&
      date >= this.membershipNow() - parseDuration(this.importPolicy.maxAge)
    );
  }

  /**
   * List the active drafts (up to {@link GMAIL_MAX_DRAFTS}), read the new and
   * edited ones, and delete the documents of those no longer listed. A mailbox
   * that refuses drafts (403/404) keeps what it had and loses nothing else, and
   * a draft that cannot be read keeps what was indexed of it. Any other failure
   * to list, and a rate limit anywhere, throws.
   *
   * `unread` says that drafts this source follows were not read this time: one
   * Gmail failed to serve, or all of them on a mailbox whose drafts were
   * indexed before. What no later sync would change is not covered by the
   * source's claim of completeness, and does not set it: drafts the account
   * never gave access to, drafts past the limit, and a draft Gmail serves in a
   * form that holds no readable message.
   */
  private async syncDrafts(
    known: Record<string, string>,
    identities: Record<string, string>,
    priorDates: NonNullable<GmailSyncCursor["draftDates"]>,
    priorRetired: Record<string, string>,
    signal?: AbortSignal,
    inventoryBudget?: GoogleMembershipBudget,
  ): Promise<{
    documents: DocumentInput[];
    deletedExternalIds: string[];
    drafts: Record<string, string>;
    draftDates: NonNullable<GmailSyncCursor["draftDates"]>;
    draftsRetired: Record<string, string>;
    unread: boolean;
  }> {
    const unchanged = {
      documents: [],
      deletedExternalIds: [],
      drafts: known,
      draftDates: priorDates,
      draftsRetired: priorRetired,
      unread: Object.keys(known).length > 0,
    };
    const listed = new Map<string, string>();
    let complete = true;
    try {
      let pageToken: string | undefined;
      do {
        const token = pageToken;
        const res = await this.request("draftsList", () =>
          this.gmail.users.drafts.list({
            userId: "me",
            maxResults: Math.min(GMAIL_DRAFT_PAGE_SIZE, GMAIL_MAX_DRAFTS - listed.size),
            pageToken: token,
          }),
        );
        for (const draft of res.data.drafts ?? []) {
          if (draft.id && listed.size < GMAIL_MAX_DRAFTS) {
            listed.set(draft.id, draft.message?.id ?? "");
          }
        }
        pageToken = res.data.nextPageToken ?? undefined;
        if (pageToken && listed.size >= GMAIL_MAX_DRAFTS) {
          complete = false;
          pageToken = undefined;
        }
      } while (pageToken);
    } catch (error: unknown) {
      if (isRateLimit(error) || !isDraftAccessDenied(error)) throw error;
      log.warn(`Gmail drafts unavailable for ${this.accountLabel}: skipping drafts this sync`);
      return unchanged;
    }

    let admitted: Set<string> | undefined;
    if (this.checkExistingExternalIds && listed.size) {
      try {
        const ids = [
          ...new Set(
            [...listed.keys()]
              .flatMap((id) => (identities[id] === undefined ? [] : [identities[id]!]))
              .concat([...listed.values()].filter(Boolean)),
          ),
        ];
        const existing: string[] = [];
        for (let offset = 0; offset < ids.length; offset += 500)
          existing.push(...(await this.checkExistingExternalIds(ids.slice(offset, offset + 500))));
        admitted = new Set(existing);
      } catch {
        log.warn(
          `Gmail draft identity presence unavailable for ${this.accountLabel}; preserving legacy identities`,
        );
      }
    }
    const draftDates: NonNullable<GmailSyncCursor["draftDates"]> = {};
    for (const [id, messageId] of listed) {
      const cached = priorDates[id];
      if (!cached || cached.messageId !== messageId) continue;
      const date = cached.sourceCreatedAt ? Date.parse(cached.sourceCreatedAt) : NaN;
      const contentHash =
        typeof cached.contentHash === "string" &&
        cached.contentHash.length > 0 &&
        cached.contentHash.length <= 256
          ? cached.contentHash
          : undefined;
      if (Number.isFinite(date) || contentHash)
        draftDates[id] = {
          messageId,
          ...(Number.isFinite(date) ? { sourceCreatedAt: new Date(date).toISOString() } : {}),
          ...(contentHash ? { contentHash } : {}),
        };
    }
    let matchingVersions: Set<string> | undefined;
    if (this.checkExistingDocumentVersions) {
      const expected = [...listed].flatMap(([id, messageId]) =>
        identities[id] !== undefined &&
        draftDates[id]?.messageId === messageId &&
        draftDates[id]?.contentHash
          ? [{ externalId: identities[id]!, contentHash: draftDates[id]!.contentHash! }]
          : [],
      );
      if (expected.length)
        try {
          const matching = await this.checkExistingDocumentVersions(expected);
          if (matching !== undefined) matchingVersions = new Set(matching);
        } catch {
          log.warn(
            `Gmail draft anchor versions unavailable for ${this.accountLabel}; preserving legacy identities`,
          );
        }
    }
    // A legacy bookmark is not proof that its body was admitted. Metadata can
    // rule out an aged replacement without downloading that body again.
    const confirmedDrafts = new Set<string>();
    const needsDate =
      this.importPolicy === undefined
        ? this.dataCutoff !== undefined
        : this.importPolicy.maxAge !== null;
    const dateChecks = [...listed]
      .filter(
        ([id, messageId]) =>
          known[id] === messageId &&
          ((needsDate && !draftDates[id]?.sourceCreatedAt) ||
            (admitted?.has(messageId) &&
              matchingVersions?.has(identities[id]!) &&
              priorRetired[id] !== messageId &&
              this.draftVersionAdmissible(draftDates[id]?.sourceCreatedAt))),
      )
      .slice(0, GMAIL_PAGE_SIZE);
    await pMap(
      dateChecks,
      async ([id, messageId]) => {
        if (
          inventoryBudget &&
          inventoryBudget.deadline - inventoryBudget.now() <= inventoryBudget.commitReserveMs
        )
          return;
        try {
          const res = await this.request("draftsGetMetadata", () =>
            this.gmail.users.drafts.get(
              {
                userId: "me",
                id,
                format: "metadata",
                fields: "message(id,labelIds,internalDate,payload(headers))",
              },
              googleMembershipRequestOptions(signal, inventoryBudget),
            ),
          );
          const message = res.data.message;
          if (message?.id !== messageId || !message.labelIds?.includes("DRAFT")) return;
          confirmedDrafts.add(id);
          const sourceCreatedAt = draftAdmissionDate(message);
          if (sourceCreatedAt) draftDates[id] = { ...draftDates[id], messageId, sourceCreatedAt };
        } catch (error: unknown) {
          if (isRateLimit(error)) throw error;
        }
      },
      { concurrency: GOOGLE_FETCH_CONCURRENCY },
    );
    const contentAdmissible = (id: string, messageId: string) =>
      !this.dataCutoff ||
      (draftDates[id]?.messageId === messageId &&
        !!draftDates[id]?.sourceCreatedAt &&
        draftDates[id]!.sourceCreatedAt! >= this.dataCutoff.toISOString());
    const toFetch = [...listed].filter(([id, messageId]) => {
      if (draftDates[id]?.messageId === messageId && !contentAdmissible(id, messageId))
        return false;
      if (known[id] === messageId && this.dataCutoff && !draftDates[id]?.sourceCreatedAt)
        return false;
      if (
        draftDates[id]?.sourceCreatedAt &&
        this.importPolicy?.maxAge !== null &&
        this.importPolicy !== undefined &&
        !this.draftVersionAdmissible(draftDates[id]?.sourceCreatedAt)
      )
        return false;
      return (
        !messageId ||
        known[id] !== messageId ||
        !draftDates[id]?.contentHash ||
        (identities[id] === gmailDraftExternalId(id) &&
          ((admitted !== undefined && !admitted.has(identities[id]!)) ||
            (matchingVersions !== undefined && !matchingVersions.has(identities[id]!))))
      );
    });
    let unread = false;
    const fetched = await pMap(
      toFetch,
      async ([id]) => {
        try {
          return await this.fetchDraft(id);
        } catch (error: unknown) {
          if (isRateLimit(error)) throw error;
          const reason = isDraftAccessDenied(error) ? "unavailable" : "unreadable";
          if (mapGoogleApiError(error).kind !== "unknown") unread = true;
          log.warn(`Gmail draft ${id} ${reason} for ${this.accountLabel}: skipping it`);
          return "denied" as const;
        }
      },
      { concurrency: GOOGLE_FETCH_CONCURRENCY },
    );

    const drafts: Record<string, string> = {};
    const draftsRetired: Record<string, string> = {};
    const documents: DocumentInput[] = [];
    const deletedExternalIds: string[] = [];
    for (const [id, messageId] of listed) {
      if (known[id] !== undefined) drafts[id] = known[id];
      if (priorRetired[id] !== undefined) draftsRetired[id] = priorRetired[id];
      if (
        known[id] === messageId &&
        messageId &&
        identities[id] !== messageId &&
        matchingVersions?.has(identities[id]!) &&
        this.draftVersionAdmissible(draftDates[id]?.sourceCreatedAt) &&
        priorRetired[id] !== messageId
      ) {
        const anchor = identities[id]!;
        if (
          anchor === gmailDraftExternalId(id) ||
          (await this.canRetireDraftAnchor(anchor, signal, inventoryBudget))
        ) {
          if (admitted?.has(messageId) && confirmedDrafts.has(id))
            deletedExternalIds.push(messageId);
          if (admitted !== undefined && (!admitted.has(messageId) || confirmedDrafts.has(id)))
            draftsRetired[id] = messageId;
        }
      }
    }
    let identityCount = Object.keys(identities).length;
    for (const [i, result] of fetched.entries()) {
      const [id] = toFetch[i]!;
      if (result === "denied") {
        // Keep what was indexed of it until it can be read again.
        if (known[id] !== undefined) drafts[id] = known[id];
      } else if (result === null) {
        // A draft can be sent or discarded after its listing. Retire its
        // indexed copy on the same page that forgets its bookmark.
        if (known[id] !== undefined) {
          const anchor = identities[id]!;
          if (
            anchor === gmailDraftExternalId(id) ||
            (await this.canRetireDraftAnchor(anchor, signal, inventoryBudget))
          )
            deletedExternalIds.push(anchor);
        }
        delete drafts[id];
        delete draftDates[id];
        delete draftsRetired[id];
      } else {
        if (identities[id] === undefined && identityCount >= GMAIL_MAX_DRAFTS) continue;
        const anchor = identities[id] ?? result.messageId;
        if (identities[id] === undefined) identityCount++;
        identities[id] = anchor;
        draftDates[id] = {
          messageId: result.messageId,
          contentHash: result.document.contentHash,
          ...(result.admissionDate ? { sourceCreatedAt: result.admissionDate } : {}),
        };
        if (!contentAdmissible(id, result.messageId)) continue;
        const anchorWritable =
          anchor === result.messageId ||
          anchor === gmailDraftExternalId(id) ||
          (await this.canRetireDraftAnchor(anchor, signal, inventoryBudget));
        if (anchorWritable) documents.push({ ...result.document, externalId: anchor });
        else
          log.warn(
            `Gmail draft ${id} cannot replace its original mail identity: holding draft content`,
          );
        // A distinct raw revision retires only after its current body is
        // confirmed at the stable anchor and the live import policy admits it.
        if (
          anchorWritable &&
          anchor !== result.messageId &&
          matchingVersions?.has(anchor) &&
          priorDates[id]?.contentHash === result.document.contentHash &&
          this.draftVersionAdmissible(result.admissionDate) &&
          priorRetired[id] !== result.messageId
        ) {
          if (admitted?.has(result.messageId)) deletedExternalIds.push(result.messageId);
          draftsRetired[id] = result.messageId;
        }
        drafts[id] = result.messageId;
      }
    }

    for (const id of Object.keys(known)) {
      if (listed.has(id)) continue;
      if (complete) {
        const anchor = identities[id]!;
        if (
          anchor === gmailDraftExternalId(id) ||
          (await this.canRetireDraftAnchor(anchor, signal, inventoryBudget))
        )
          deletedExternalIds.push(anchor);
      } else drafts[id] = known[id]!;
    }
    if (complete) {
      for (const id of Object.keys(identities)) if (!listed.has(id)) delete identities[id];
    }
    return { documents, deletedExternalIds, drafts, draftDates, draftsRetired, unread };
  }

  /** Raw legacy draft ids also name mail: a missing draft alone cannot retire them. */
  private async canRetireDraftAnchor(
    externalId: string,
    signal?: AbortSignal,
    budget?: GoogleMembershipBudget,
  ): Promise<boolean> {
    try {
      const reply = await this.request("messagesGetFull", () =>
        this.gmail.users.messages.get(
          { userId: "me", id: externalId, format: "minimal" },
          googleMembershipRequestOptions(signal, budget),
        ),
      );
      return reply.data.id === externalId && reply.data.labelIds?.includes("DRAFT") === true;
    } catch (error: unknown) {
      if (googleApiStatus(error) === 404) return true;
      throw error;
    }
  }

  /** One draft as a document, or null when it was sent or discarded since it was listed. */
  private async fetchDraft(
    draftId: string,
  ): Promise<{ document: DocumentInput; messageId: string; admissionDate?: string } | null> {
    const res = await this.request("draftsGet", () =>
      this.gmail.users.drafts.get({ userId: "me", id: draftId, format: "full" }),
    ).catch((error: unknown) => {
      if (googleApiStatus(error) === 404) return null;
      throw error;
    });
    if (res === null) return null;
    const msg = res.data.message;
    // A malformed successful reply does not prove deletion. The caller keeps
    // the previous bookmark so a later read or complete listing can settle it.
    if (!msg?.id || !msg.payload || !msg.labelIds?.includes("DRAFT")) {
      throw new Error("Gmail draft reply has no readable draft message");
    }

    const payload = msg.payload;
    await this.fetchDeferredBodyText(msg.id, payload);
    const getHeader = (name: string) => partHeader(payload, name) ?? "";
    const subject = getHeader("subject") || "(no subject)";
    const from = getHeader("from");
    const to = getHeader("to");
    const cc = getHeader("cc");
    const bcc = getHeader("bcc");
    const date = getHeader("date");
    const body = chooseMailBody(messageParts(payload));
    const now = Date.now();
    const sourceDate = messageDate(date, msg.internalDate, now);
    const saved = msg.internalDate ? Number.parseInt(msg.internalDate, 10) : Number.NaN;
    const labels = msg.labelIds ?? [];
    const content = messageContent({ subject, from, to, cc, bcc, date, body });

    return {
      messageId: msg.id,
      admissionDate: draftAdmissionDate(msg),
      document: {
        providerId: this.providerId,
        sourceId: this.id,
        externalId: gmailDraftExternalId(draftId),
        title: subject,
        content,
        contentHash: computeContentHash(content),
        metadata: {
          sourceUrl: gmailDraftUrl(msg.id, this.accountEmail),
          tags: await this.resolveLabels(labels),
          documentType: "email",
          relevanceScore: this.computeRelevanceScore(labels, {
            listUnsubscribe: "",
            precedence: "",
            autoSubmitted: "",
          }),
          people: messagePeople({ from, to, cc, bcc }, body),
          extra: {
            isDraft: true,
            draftId,
            threadId: msg.threadId,
            // Written as on a message, so a label filter places a draft too.
            labelIds: gmailRecordLabelIds(labels, this.listedLabelIds),
            direction: "sent",
            unread: false,
            archived: false,
            starred: false,
            ...gmailHeaderFields({
              from,
              to,
              cc,
              bcc,
              replyTo: getHeader("Reply-To"),
              labelIds: labels,
            }),
            ...gmailReplyFields({
              messageId: getHeader("Message-ID"),
              inReplyTo: getHeader("In-Reply-To"),
              references: getHeader("References"),
            }),
            ...gmailTriageHeaderFields(msg.payload?.headers),
          },
        },
        sourceCreatedAt: sourceDate,
        sourceUpdatedAt: Number.isNaN(saved) ? sourceDate : new Date(saved).toISOString(),
      },
    };
  }

  /** Metadata-only reads have their own deadline and use the shared quota. */
  private membershipApi(
    signal: AbortSignal | undefined,
    confirmed: GmailSyncCursor,
    budget?: GoogleMembershipBudget,
  ): GmailMembershipApi {
    const requestOptions = () => googleMembershipRequestOptions(signal, budget);
    const activeDraftIdentities = new Set(
      this.indexDrafts ? Object.values(confirmed.draftExternalIds ?? {}) : [],
    );
    return {
      isActiveDraftIdentity: (id) => activeDraftIdentities.has(id),
      pinHistory: async () => {
        const reply = await this.request("getProfile", () =>
          this.gmail.users.getProfile({ userId: "me" }, requestOptions()),
        );
        return reply.data.historyId ?? "";
      },
      listMessages: async (pageToken) => {
        const reply = await this.request("messagesList", () =>
          this.gmail.users.messages.list(
            {
              userId: "me",
              maxResults: 500,
              q: "-in:spam -in:trash -label:DRAFT",
              includeSpamTrash: false,
              pageToken,
              fields: "messages(id),nextPageToken",
            },
            requestOptions(),
          ),
        );
        return {
          ids: (reply.data.messages ?? []).slice(0, 501).map((message) => message.id ?? ""),
          nextPageToken: reply.data.nextPageToken ?? undefined,
        };
      },
      listDrafts: async (pageToken) => {
        if (!this.indexDrafts) return { ids: [] };
        const reply = await this.request("draftsList", () =>
          this.gmail.users.drafts.list(
            {
              userId: "me",
              // A draft can contribute its stable anchor and a retained raw revision.
              maxResults: 250,
              includeSpamTrash: false,
              pageToken,
              fields: "drafts(id,message(id)),nextPageToken",
            },
            requestOptions(),
          ),
        );
        const listed = (reply.data.drafts ?? []).slice(0, 251);
        if (listed.length > 250) throw new Error("Gmail draft metadata page exceeded its bound");
        const ids: string[] = [];
        const expected: Array<{ externalId: string; contentHash: string; retainRaw?: string }> = [];
        for (const draft of listed) {
          const id = draft.id;
          const messageId = draft.message?.id;
          const anchor = id ? confirmed.draftExternalIds?.[id] : undefined;
          if (!id || !messageId || !anchor)
            throw new GmailDraftAdmissionIncomplete("Stable draft identity is not confirmed");
          ids.push(anchor);
          const cached = confirmed.draftDates?.[id];
          if (
            confirmed.drafts?.[id] !== messageId ||
            !cached ||
            cached.messageId !== messageId ||
            !cached.contentHash
          )
            throw new GmailDraftAdmissionIncomplete("Draft representation is not confirmed");
          const ageAdmitted = this.draftVersionAdmissible(cached.sourceCreatedAt);
          const knownAgedVersion =
            typeof this.importPolicy?.maxAge === "string" &&
            cached.sourceCreatedAt !== undefined &&
            Number.isFinite(Date.parse(cached.sourceCreatedAt));
          if (!ageAdmitted && !knownAgedVersion)
            throw new GmailDraftAdmissionIncomplete("Draft import policy or date is not confirmed");
          expected.push({
            externalId: anchor,
            contentHash: cached.contentHash,
            retainRaw: anchor !== gmailDraftExternalId(id) || !ageAdmitted ? messageId : undefined,
          });
        }
        if (expected.length) {
          if (!this.checkExistingDocumentVersions)
            throw new GmailDraftAdmissionIncomplete("Draft version admission is not confirmed");
          const matching = await this.checkExistingDocumentVersions(
            expected.map(({ externalId, contentHash }) => ({ externalId, contentHash })),
          );
          if (
            matching === undefined ||
            expected.some(({ externalId }) => !matching.includes(externalId))
          )
            throw new GmailDraftAdmissionIncomplete(
              "Draft anchor versions are not durably admitted",
            );
          for (const { retainRaw } of expected) if (retainRaw) ids.push(retainRaw);
        }
        return { ids: [...new Set(ids)], nextPageToken: reply.data.nextPageToken ?? undefined };
      },
      listHistory: async (historyId, pageToken) => {
        const reply = await this.request("historyList", () =>
          this.gmail.users.history.list(
            {
              userId: "me",
              startHistoryId: historyId,
              pageToken,
              maxResults: 25,
              historyTypes: ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"],
              fields:
                "history(messagesAdded(message(id)),messagesDeleted(message(id)),labelsAdded(message(id)),labelsRemoved(message(id))),historyId,nextPageToken",
            },
            requestOptions(),
          ),
        );
        const changed = new Set<string>();
        let examined = 0;
        history: for (const history of reply.data.history ?? []) {
          for (const events of [
            history.messagesAdded,
            history.messagesDeleted,
            history.labelsAdded,
            history.labelsRemoved,
          ]) {
            for (const event of events ?? []) {
              changed.add(event.message?.id ?? "");
              if (++examined > 100) {
                changed.add("");
                break history;
              }
            }
          }
        }
        return {
          changedIds: [...changed],
          historyId: reply.data.historyId ?? "",
          nextPageToken: reply.data.nextPageToken ?? undefined,
        };
      },
      messageLabels: async (id) => {
        const reply = await this.request("messagesGetMinimal", () =>
          this.gmail.users.messages.get(
            {
              userId: "me",
              id,
              format: "minimal",
              fields: "id,labelIds",
            },
            requestOptions(),
          ),
        ).catch((error: unknown) => {
          if (googleApiStatus(error) === 404) return null;
          throw error;
        });
        if (reply === null) return null;
        if (reply.data.id !== id)
          throw new Error("Gmail membership metadata returned a different message");
        const labels = reply.data.labelIds ?? [];
        if (!Array.isArray(labels) || labels.some((label) => typeof label !== "string")) {
          throw new Error("Gmail membership returned malformed labels");
        }
        return labels;
      },
    };
  }

  /**
   * Send one Gmail request once its quota units are free. A rate limit stops
   * the sync's other requests from being sent, so one 429 costs one request,
   * and slows the pace once per sync: requests already in flight that are
   * refused too report the same limit, not another.
   */
  private async request<T>(kind: GmailRequest, send: () => Promise<T>): Promise<T> {
    const attempt = this.attempt;
    await this.quota.acquire(GMAIL_QUOTA_UNITS[kind]);
    if (attempt.rateLimitedBy !== undefined) throw attempt.rateLimitedBy;
    let result: T;
    try {
      result = await send();
    } catch (error: unknown) {
      if (attempt.rateLimitedBy === undefined && isRateLimit(error)) {
        attempt.rateLimitedBy = error;
        const lowered = this.quota.rateLimited();
        if (lowered !== undefined) {
          log.info(
            `Gmail pace for ${this.accountLabel} lowered to ${lowered} units/min after quota 429`,
          );
        }
      }
      throw error;
    }
    const raised = this.quota.succeeded();
    if (raised !== undefined) {
      log.info(
        `Gmail pace for ${this.accountLabel} raised to ${raised} units/min after a quiet period`,
      );
    }
    return result;
  }

  private get accountLabel(): string {
    return this.accountEmail ?? this.id;
  }

  /**
   * When the sync this page belongs to began. The host names its run on every
   * page; without a run, a sync is the pages up to one that ends it.
   */
  private inventoryBudget(options?: SyncOptions): GoogleMembershipBudget | undefined {
    const run = options?.membershipInventory ? options.run : undefined;
    if (run?.deadline === undefined || !Number.isFinite(run.deadline)) return undefined;
    if (this.membershipRun?.id !== run.id) {
      this.membershipRun = {
        id: run.id,
        budget: googleMembershipBudget(run.deadline, this.membershipNow),
      };
    }
    return this.membershipRun.budget;
  }

  private budgetStart(run: SyncRun | undefined): number {
    if (!this.budget || (run !== undefined && run.id !== this.budget.runId)) {
      this.budget = { runId: run?.id, startedAt: Date.now() };
    }
    return this.budget.startedAt;
  }

  /**
   * Fetch every listed message, concurrently, each request paced by the
   * quota. With `carry`, a message fetched by an earlier attempt at the same
   * page is taken from what that attempt carried rather than fetched again,
   * and only a fetch that finished before this attempt hit a rate limit is
   * carried: one finishing after it may have been cut short by the halt.
   */
  private async fetchAll(
    ids: readonly string[],
    carry: boolean,
    afterFloor?: Date,
  ): Promise<{
    documents: DocumentInput[];
    gone: string[];
    oldestReceivedAt?: number;
  }> {
    const attempt = this.attempt;
    const listed = new Set(ids);
    for (const id of this.carried.keys()) if (!carry || !listed.has(id)) this.carried.delete(id);
    const fetched = await pMap(
      ids,
      async (id) => {
        const carried = this.carried.get(id);
        if (carried) return carried;
        const result = await this.fetchAndNormalize(id);
        if (carry && attempt.rateLimitedBy === undefined) this.carried.set(id, result);
        return result;
      },
      { concurrency: GOOGLE_FETCH_CONCURRENCY },
    );
    const documents: DocumentInput[] = [];
    const gone: string[] = [];
    let oldestReceivedAt: number | undefined;
    fetched.forEach((result, i) => {
      if ("gone" in result) {
        gone.push(ids[i]!);
        return;
      }
      documents.push(...result.documents);
      if (
        result.receivedAt !== undefined &&
        validFrontierTime(result.receivedAt, afterFloor) &&
        (oldestReceivedAt === undefined || result.receivedAt < oldestReceivedAt)
      ) {
        oldestReceivedAt = result.receivedAt;
      }
    });
    return {
      documents,
      gone,
      ...(oldestReceivedAt === undefined ? {} : { oldestReceivedAt }),
    };
  }

  private async bootstrapSync(state: GmailPageCursor): Promise<SyncResult<GmailPageCursor>> {
    // Fetch totalMessages + pin a starting historyId on the first bootstrap page.
    // The pinned historyId is what we transition to "incremental" with, however
    // the walk ends and however many syncs it spans.
    let totalMessages = state.totalMessages;
    let bootstrapHistoryId = state.bootstrapHistoryId;
    // The walk's start, recorded only when the page that starts the walk pins
    // its historyId, and taken before the profile is read so it is no later
    // than the pin. A walk that pins later than its first page — resumed from
    // a cursor that never pinned — has no honest start time: a later instant
    // would vouch for mail the walk may not have listed.
    let bootstrapStartedAt = state.bootstrapStartedAt;
    const pageStartedAt = new Date().toISOString();
    // Use mailbox-wide messagesTotal as the progress denominator. When a
    // cutoff is in effect the bar will plateau short of 100% (we only walk
    // the post-cutoff slice), but it's a true upper bound and stable across
    // pages — beats Gmail's per-query `resultSizeEstimate`, which jitters
    // wildly between calls.
    if (!state.pageToken || bootstrapHistoryId === undefined || totalMessages === undefined) {
      const profile = await this.request("getProfile", () =>
        this.gmail.users.getProfile({ userId: "me" }),
      );
      if (bootstrapHistoryId === undefined && profile.data.historyId) {
        bootstrapHistoryId = profile.data.historyId;
        if (!state.pageToken) bootstrapStartedAt = pageStartedAt;
      }
      totalMessages = profile.data.messagesTotal ?? totalMessages;
    }

    // Effective `after:` floor for `messages.list` — the more recent of the
    // configured dataCutoff and a recovery floor. `recoverAfter` is set only
    // on a recovery bootstrap (the fallback for an expired incremental
    // historyId): it bounds the walk to the missed window so a single 404
    // doesn't re-page the entire mailbox. dataCutoff pushes the same `after:`
    // so a 146K mailbox with maxAge=1y doesn't list all 146K only to drop 80%
    // gateway-side. Gmail's `after:` takes a YYYY/MM/DD date inclusive of that
    // day; we round down to UTC date to avoid timezone-edge slip.
    const recoverAfter = state.recoverAfter ? new Date(state.recoverAfter) : undefined;
    const afterFloor = laterDate(this.dataCutoff, recoverAfter);
    // What this walk can claim to have reached, restated on every page of it.
    const reach = reachOf(
      this.dataCutoff,
      recoverAfter,
      state.recoveryVouched === true,
      state.coverage,
    );

    // Old cursors may hold a message's malformed internalDate. Keep a valid
    // token moving, but never carry its unsafe hints into a replacement listing.
    const beforeHint = frontierHint(state.listBefore, afterFloor);
    const invalidBefore =
      state.listBefore !== undefined &&
      (beforeHint === undefined ||
        (afterFloor !== undefined && Date.parse(beforeHint) <= afterFloor.getTime()));
    const priorOldest = invalidBefore ? undefined : frontierHint(state.oldestListedAt, afterFloor);
    // A page token belongs to its query; removing an invalid bound also
    // requires replacing that query's token, rather than mixing the two.
    const listingState = {
      ...state,
      pageToken: invalidBefore ? undefined : state.pageToken,
      oldestListedAt: priorOldest,
      listBefore: invalidBefore ? undefined : beforeHint,
    };
    const listed = await this.listPage(listingState, afterFloor);
    const { res, listBefore } = listed;
    const restarted = invalidBefore || listed.restarted;

    const messageIds = (res.data.messages ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === "string");
    const { documents, oldestReceivedAt } = await this.fetchAll(messageIds, true, afterFloor);
    const oldestListedAt = earlierIso(
      restarted && !listBefore ? undefined : priorOldest,
      oldestReceivedAt,
    );

    // Apply data cutoff as a safety net: Gmail's `after:YYYY/MM/DD` pushdown
    // is granular to the day in the user's account timezone, so a 1y cutoff
    // resolved to UTC midnight can leak a few hours of pre-cutoff messages
    // through. We drop them here. We do NOT halt the bootstrap on a drop —
    // those leaks are timezone slop or odd-internalDate edge cases, not a
    // signal that we've crossed the cutoff. With pushdown, Gmail's pagination
    // naturally exhausts at the `after:` boundary and `exhausted` is the
    // only correct stopper.
    const filteredDocuments = applyDataCutoff(
      documents,
      this.dataCutoff,
      log,
      "pre-cutoff messages",
    );

    // Counted in messages, because that is what it is compared against.
    // `messagesTotal` is a message count while a fetch returns a parent
    // document plus one child per extracted attachment. The guard only runs
    // on an unbounded walk, where every listed message is fetched, so the
    // page's message count is the right increment.
    // A replacement listing replays messages; those cannot count toward the
    // unbounded walk's runaway guard a second time.
    const processedDocs = (restarted ? 0 : (state.processedDocs ?? 0)) + messageIds.length;

    // Bootstrap is "done" when any of:
    //   - Gmail's listMessages returns no more pages;
    //   - we've ingested twice messagesTotal (a runaway guard: Gmail's
    //     listMessages can keep serving past messagesTotal due to in-flight
    //     churn, and without a bound the cursor could stay in bootstrap
    //     forever). The listing serves the oldest mail last, so ending at
    //     messagesTotal itself would leave whatever churn pushed past it —
    //     the oldest mail — never read.
    //
    // The `reachedTotal` guard only applies to an *unbounded* bootstrap, where
    // the denominator is the mailbox-wide `messagesTotal` (a hard upper bound).
    // Any `after:`-bounded walk (a dataCutoff or a recovery backfill) fetches
    // far fewer than `messagesTotal`, so a count-based escape would never fire
    // and, worse, the count isn't the right denominator anyway. For bounded
    // walks Gmail's pagination naturally exhausts at the `after:` boundary, so
    // `exhausted` is the only correct stopper.
    const reachedTotal =
      !afterFloor && totalMessages !== undefined && processedDocs >= 2 * totalMessages;
    const exhausted = !res.data.nextPageToken;
    const hasMore = !reachedTotal && !exhausted;

    // Only a walk that ran out of pages can claim to have reached everything.
    // Ending on the count guard means Gmail was still serving, and "complete"
    // is the one value a client may present as fact. The page that ends the
    // walk reports this too, so what it says and what it settles agree.
    const settledReach: HistoryCoverage =
      hasMore || exhausted || reach !== "complete" ? reach : "unknown";

    // However the walk ends, incremental sync starts from the historyId pinned
    // when it began. The walk lists mail older than its start, page by page
    // across as many syncs as it takes, so mail that arrives while it runs —
    // and every label change or deletion made meanwhile — reaches the corpus
    // only through the history since then. Replaying it costs what arrived
    // during the walk, not the mailbox, and a message the walk also listed
    // lands on the same document again. Only a walk that never pinned one
    // (Gmail returned no historyId when it started) takes the current one.
    let historyId = state.historyId;
    if (!hasMore) {
      if (bootstrapHistoryId !== undefined) {
        historyId = bootstrapHistoryId;
      } else {
        const profile = await this.request("getProfile", () =>
          this.gmail.users.getProfile({ userId: "me" }),
        );
        historyId = profile.data.historyId ?? historyId;
      }
      log.info(
        `Bootstrap complete (${exhausted ? "exhausted" : `processed ${processedDocs}/${totalMessages ?? "?"}`}), incremental sync starts from historyId ${historyId}`,
      );
    }

    return {
      documents: filteredDocuments,
      deletedExternalIds: [],
      cursor: {
        historyId,
        pageToken: hasMore ? (res.data.nextPageToken ?? undefined) : undefined,
        totalMessages: hasMore ? totalMessages : undefined,
        phase: hasMore ? "bootstrap" : "incremental",
        // The orchestrator uses the anchor to close an unanchored listing's
        // gap, then removes it when handing off to ordinary incremental sync.
        bootstrapHistoryId,
        bootstrapStartedAt,
        processedDocs: hasMore ? processedDocs : undefined,
        recoverAfter: hasMore ? state.recoverAfter : undefined,
        // Carried for as long as the floor it qualifies. Dropping it left page
        // two of a recovery re-deriving "unknown" from the floor alone and
        // settling that — so the fix held only for a recovery small enough to
        // finish in one page, which is not the case it exists for.
        recoveryVouched: hasMore ? state.recoveryVouched : undefined,
        oldestListedAt: hasMore ? oldestListedAt : undefined,
        listBefore: hasMore ? listBefore : undefined,
        // The walk vouches for the mailbox up to its start; the history from
        // the pinned id covers the rest. Should that history expire before it
        // is read, the recovery backfills from the walk's start. A walk with
        // no recorded start keeps the watermark it began with: a recovery
        // walk's own, which is earlier still, or none.
        lastSyncAt: hasMore ? state.lastSyncAt : (bootstrapStartedAt ?? state.lastSyncAt),
        // Settled when the walk ends: from here on the incremental pages
        // restate it, because a history delta cannot re-derive how far back
        // the mailbox was read.
        coverage: hasMore ? state.coverage : settledReach,
      } satisfies GmailSyncCursor,
      hasMore,
      progress: {
        phase: "bootstrap",
        total: totalMessages,
        processed: processedDocs,
        coverage: settledReach,
        ...(gmailCoverageDetail(settledReach)
          ? { detail: gmailCoverageDetail(settledReach)! }
          : {}),
      },
    };
  }

  /**
   * One page of the bootstrap listing. A saved `pageToken` can outlive what
   * Gmail will accept, since a walk pauses between syncs; when Gmail refuses
   * it, the listing starts again just above the oldest message the walk has
   * listed, or from the newest mail when the walk has not recorded one.
   * Re-listed mail is fetched again and lands on the same documents.
   */
  private async listPage(
    state: GmailContentCursor,
    afterFloor: Date | undefined,
    files?: string,
  ): Promise<{
    res: { data: gmail_v1.Schema$ListMessagesResponse };
    listBefore?: string;
    restarted?: boolean;
  }> {
    const list = (pageToken: string | undefined, listBefore: string | undefined) =>
      this.request("messagesList", () =>
        this.gmail.users.messages.list({
          userId: "me",
          maxResults: GMAIL_PAGE_SIZE,
          pageToken,
          q: [listQuery(afterFloor, listBefore ? new Date(listBefore) : undefined), files]
            .filter(Boolean)
            .join(" "),
        }),
      );
    try {
      const res = await list(state.pageToken ?? undefined, state.listBefore);
      return {
        res,
        restarted: !state.pageToken,
        ...(state.listBefore ? { listBefore: state.listBefore } : {}),
      };
    } catch (error: unknown) {
      if (!state.pageToken || !isInvalidPageTokenError(error)) throw error;
      const oldest = state.oldestListedAt ? Date.parse(state.oldestListedAt) : Number.NaN;
      const resumeBefore = oldest + GMAIL_RESUME_OVERLAP_MS;
      const listBefore = validFrontierTime(resumeBefore, afterFloor)
        ? new Date(resumeBefore).toISOString()
        : state.listBefore;
      log.warn(
        `Gmail refused the saved page token for ${this.id}; listing again from ${listBefore ?? "the newest mail"}`,
      );
      const res = await list(undefined, listBefore);
      return { res, restarted: true, ...(listBefore ? { listBefore } : {}) };
    }
  }

  private async incrementalSync(state: GmailPageCursor): Promise<SyncResult<GmailPageCursor>> {
    const deletedExternalIds: string[] = [];
    // historyId expired — the change-gap is unrecoverable via history.list.
    // Recover by re-bootstrapping, but bound the walk to the *recent* window
    // (`recoverAfter`) instead of re-paging the entire mailbox: everything
    // older is already indexed, and re-fetching 100k+ messages to recover a
    // few days' gap is a quota/time sink. The bounded bootstrap fetches the
    // missed window, then transitions to incremental from a fresh historyId.
    // Re-ingest is idempotent (upsert keys on provider/source/external_id).
    //
    // Only a 404 from `history.list` itself means that: a message deleted
    // between being listed in the history and being fetched 404s too, and is
    // handled where it is fetched.
    //
    // A pagination already under way that recorded no start stays without one:
    // when it began is not known, so it moves neither the watermark nor a date.
    const historyStartedAt =
      state.historyStartedAt ?? (state.historyPageToken ? undefined : new Date().toISOString());
    const res = await this.request("historyList", () =>
      this.gmail.users.history.list({
        userId: "me",
        startHistoryId: state.historyId,
        maxResults: GMAIL_PAGE_SIZE,
        pageToken: state.historyPageToken ?? undefined,
        historyTypes: ["messageAdded", "messageDeleted", "labelAdded", "labelRemoved"],
      }),
    ).catch((error: unknown) => {
      if (googleApiStatus(error) === 404) return null;
      throw error;
    });
    if (res === null) return this.recoverFromExpiredHistory(state);

    const histories = res.data.history ?? [];

    const addedIds = new Set<string>();
    const trashedIds = new Set<string>();
    for (const history of histories) {
      for (const added of history.messagesAdded ?? []) {
        if (added.message?.id) addedIds.add(added.message.id);
      }
      for (const deleted of history.messagesDeleted ?? []) {
        if (deleted.message?.id) deletedExternalIds.push(deleted.message.id);
      }
      // TRASH/SPAM are soft-deletes; everything else (STARRED, IMPORTANT,
      // user labels, UNREAD, categories) is just a tag mutation that needs
      // a re-fetch so metadata.tags reflects the current state.
      for (const labelAdded of history.labelsAdded ?? []) {
        const id = labelAdded.message?.id;
        if (!id) continue;
        const labels = labelAdded.labelIds ?? [];
        if (labels.includes("TRASH") || labels.includes("SPAM")) {
          trashedIds.add(id);
        } else {
          addedIds.add(id);
        }
      }
      for (const labelRemoved of history.labelsRemoved ?? []) {
        const id = labelRemoved.message?.id;
        if (!id) continue;
        const labels = labelRemoved.labelIds ?? [];
        if (labels.includes("TRASH") || labels.includes("SPAM")) {
          trashedIds.delete(id);
          addedIds.add(id);
        } else {
          addedIds.add(id);
        }
      }
    }

    // Merge trashed into deleted
    for (const id of trashedIds) {
      deletedExternalIds.push(id);
    }

    // Don't fetch messages that were both added and deleted
    for (const id of deletedExternalIds) {
      addedIds.delete(id);
    }

    const fetched = await this.fetchAll([...addedIds], false);
    // A message Gmail no longer has was deleted after its history event.
    deletedExternalIds.push(...fetched.gone);
    const documents = fetched.documents;

    // Only advance historyId when we've drained every page. Otherwise keep
    // the same startHistoryId and persist nextPageToken so the next sync
    // resumes pagination — advancing prematurely loses every event past
    // page 1 of a multi-page history response.
    const nextHistoryPageToken = res.data.nextPageToken ?? undefined;
    const advancedHistoryId = nextHistoryPageToken
      ? state.historyId
      : (res.data.historyId ?? state.historyId);

    return {
      documents,
      deletedExternalIds,
      cursor: {
        historyId: advancedHistoryId,
        phase: "incremental",
        historyPageToken: nextHistoryPageToken,
        historyStartedAt: nextHistoryPageToken ? historyStartedAt : undefined,
        // Advanced with the historyId: until the last page lands, the corpus
        // is only known to hold the mailbox up to the watermark it had.
        lastSyncAt: nextHistoryPageToken
          ? state.lastSyncAt
          : (historyStartedAt ?? state.lastSyncAt),
        coverage: state.coverage,
      } satisfies GmailSyncCursor,
      hasMore: !!nextHistoryPageToken,
      // The history is followed to its end, so every change made before its
      // first page was asked for is in these pages.
      frontier: nextHistoryPageToken
        ? undefined
        : readCycleFrontier(
            historyStartedAt ? { startedAt: historyStartedAt } : undefined,
            "read-start",
          ),
      // Restated, not recomputed. An incremental page sees one history delta
      // and cannot tell how far back the mailbox was walked; going silent
      // instead would leave whatever was last said standing forever, which
      // is how a recovery's "cannot tell" outlived the recovery.
      ...(state.coverage
        ? {
            progress: {
              phase: "incremental",
              processed: documents.length,
              coverage: state.coverage,
              ...(gmailCoverageDetail(state.coverage)
                ? { detail: gmailCoverageDetail(state.coverage)! }
                : {}),
            },
          }
        : {}),
    };
  }

  /** Hand an incremental cursor whose history expired to a bounded recovery bootstrap. */
  private recoverFromExpiredHistory(
    state: GmailPageCursor,
    reason: "expired" | "unanchored" = "expired",
  ): SyncResult<GmailPageCursor> {
    const recoverAfter = this.recoveryFloor(state);
    const gap =
      reason === "expired"
        ? `historyId ${state.historyId} expired`
        : "bootstrap has no starting history anchor";
    log.warn(
      `Gmail ${gap}; backfilling messages after ${recoverAfter} instead of re-walking the full mailbox`,
    );
    // `recoveryFloor` anchors the backfill window on `lastSyncAt` when the
    // cursor carries one: everything before that watermark was already
    // indexed by an earlier successful sync, so the window is provably
    // complete. A cursor written before `lastSyncAt` existed has no
    // watermark to anchor on, so the floor falls back to a fixed
    // look-back — a guess that can undershoot a gap wider than the
    // fallback window, so the recovered range cannot be vouched for.
    const watermarked =
      state.lastSyncAt !== undefined && !Number.isNaN(Date.parse(state.lastSyncAt));
    return {
      documents: [],
      deletedExternalIds: [],
      cursor: {
        phase: "bootstrap",
        recoverAfter,
        lastSyncAt: state.lastSyncAt,
        // Carried so the bootstrap this hands off to reaches the same
        // conclusion the page above just did, rather than re-deriving a
        // weaker one from the floor alone.
        recoveryVouched: watermarked,
        coverage: state.coverage,
      } satisfies GmailSyncCursor,
      hasMore: true,
      ...(watermarked
        ? {}
        : {
            progress: {
              phase: "bootstrap",
              processed: 0,
              coverage: "unknown",
              // Phrased about the corpus, not about this page. The claim
              // outlives the recovery that raised it, so a sentence in the
              // present progressive would still be on screen describing a
              // recovery that finished months earlier.
              detail: gmailCoverageDetail("unknown")!,
            },
          }),
    };
  }

  /**
   * The `after:` floor for a 404 recovery backfill: the last-sync watermark
   * minus a safety overlap, or a bounded fallback look-back when the cursor
   * predates the watermark. Returned as an ISO string for the cursor.
   */
  private recoveryFloor(state: GmailSyncCursor): string {
    if (state.lastSyncAt) {
      const t = new Date(state.lastSyncAt).getTime();
      if (!Number.isNaN(t)) {
        return new Date(t - GMAIL_HISTORY_RECOVERY_OVERLAP_MS).toISOString();
      }
    }
    return new Date(Date.now() - GMAIL_HISTORY_RECOVERY_FALLBACK_MS).toISOString();
  }

  private async fetchAndNormalize(messageId: string): Promise<Fetched> {
    const mail = await this.fetchMail(messageId);
    if (!("payload" in mail)) return mail;
    const internal = receivedTimestamp(mail.msg.internalDate);
    const parts = messageParts(mail.payload);
    const body = chooseMailBody(parts);
    const { infos, children } = await this.readAttachments(mail.id, mail.payload, parts.html, body);
    const document = await this.mailDocument(mail, infos);
    return {
      documents: [document, ...this.attachmentDocuments(document, children)],
      ...(internal === undefined ? {} : { receivedAt: internal }),
    };
  }

  /** One message from Gmail, unless it is gone or is not mail to index. */
  private async fetchMail(messageId: string): Promise<FetchedMail | Fetched> {
    const res = await this.request("messagesGetFull", () =>
      this.gmail.users.messages.get({ userId: "me", id: messageId, format: "full" }),
    ).catch((error: unknown) => {
      // Deleted between being listed and being fetched.
      if (googleApiStatus(error) === 404) return null;
      throw error;
    });
    if (res === null) return { gone: true };

    const msg = res.data;
    const internal = receivedTimestamp(msg.internalDate);
    const received = internal === undefined ? {} : { receivedAt: internal };
    if (!msg.id || !msg.payload) return { documents: [], ...received };

    // Skip messages in Spam or Trash
    const labels = msg.labelIds ?? [];
    if (labels.includes("SPAM") || labels.includes("TRASH")) {
      return { documents: [], ...received };
    }
    // The draft lane owns stable draft identities, including raw message ids
    // from released collectors. History must not retire those raw anchors.
    if (labels.includes("DRAFT")) return { documents: [], ...received };

    await this.fetchDeferredBodyText(msg.id, msg.payload);
    return { id: msg.id, msg, payload: msg.payload };
  }

  /** The document of a message itself, its attachments named under its text. */
  private async mailDocument(
    { id, msg, payload }: FetchedMail,
    attachments: readonly AttachmentInfo[],
  ): Promise<DocumentInput> {
    const labels = msg.labelIds ?? [];
    const getHeader = (name: string) => partHeader(payload, name) ?? "";

    const subject = getHeader("subject") || "(no subject)";
    const from = getHeader("from");
    const to = getHeader("to");
    const cc = getHeader("cc");
    const bcc = getHeader("bcc");
    const date = getHeader("date");
    const listUnsubscribe = getHeader("List-Unsubscribe");
    const precedence = getHeader("Precedence");
    const autoSubmitted = getHeader("Auto-Submitted");

    const parts = messageParts(payload);
    const body = chooseMailBody(parts);
    const schemaDates = parts.html ? extractSchemaOrgDatesFromHtml(parts.html) : {};
    const normalizationNow = Date.now();
    const sourceDate = messageDate(date, msg.internalDate, normalizationNow, getHeader("Received"));
    const people = messagePeople({ from, to, cc, bcc }, body);

    // Generic automated-notification marker: a no-reply / notifications sender
    // local part, or an RFC 3834 `Auto-Submitted: auto-generated` header.
    // Distinct from bulkMail (List-Unsubscribe) — it catches transactional
    // machine mail that carries no unsubscribe signal (CI/build notifications
    // are the canonical case). Shared consumers read this generically.
    const senderEmail = from ? parseEmailHeader(from).email : undefined;
    const automatedSender =
      isAutoSubmittedGenerated(autoSubmitted) ||
      (senderEmail !== undefined && isAutomatedSenderAddress(senderEmail));

    let content = messageContent({ subject, from, to, cc, bcc, date, body });
    if (attachments.length > 0) {
      content += formatAttachmentMarkers([...attachments]);
    }

    // Resolving the names lists the account's labels when a message names one
    // not seen before, so the ids written below are judged against that listing.
    const tags = await this.resolveLabels(labels);

    return {
      providerId: this.providerId,
      sourceId: this.id,
      externalId: id,
      title: subject,
      content,
      contentHash: computeContentHash(content),
      metadata: {
        sourceUrl: gmailMessageUrl(id, this.accountEmail),
        tags,
        documentType: "email",
        ...(this.isTranscriptionVocabularyEnabled() &&
        labels.includes("SENT") &&
        Date.parse(sourceDate) !== normalizationNow &&
        splitEmailList(from).length === 1 &&
        this.accountEmail &&
        senderEmail?.toLowerCase() === this.accountEmail.toLowerCase()
          ? {
              selfAuthoredText: boundedSelfAuthoredText([
                { text: selfAuthoredMailText(parts), recordedAt: sourceDate, origin: "written" },
              ]),
            }
          : {}),
        relevanceScore: this.computeRelevanceScore(labels, {
          listUnsubscribe,
          precedence,
          autoSubmitted,
        }),
        // Generic bulk-distribution marker (see DocumentMetadata.bulkMail):
        // shared consumers read this instead of re-deriving mail headers.
        ...(listUnsubscribe ? { bulkMail: true } : {}),
        // Generic automated-notification marker (see DocumentMetadata.automatedSender).
        ...(automatedSender ? { automatedSender: true } : {}),
        // Typed scheduled/due date promotion — parsed from schema.org
        // JSON-LD markup that transactional mail (flights, hotels, orders,
        // reservations, invoices) embeds. Lets downstream consumers key off the
        // date without re-parsing prose, and lets the Brain waker treat a
        // machine-sent confirmation as the actionable obligation it is.
        ...(schemaDates.scheduledAt ? { scheduledAt: schemaDates.scheduledAt } : {}),
        ...(schemaDates.dueAt ? { dueAt: schemaDates.dueAt } : {}),
        people,
        extra: {
          threadId: msg.threadId,
          direction: gmailDirection(labels, from, this.accountEmail),
          ...gmailTriage(labels),
          ...gmailHeaderFields({
            from,
            to,
            cc,
            bcc,
            replyTo: getHeader("Reply-To"),
            labelIds: labels,
          }),
          ...gmailReplyFields({
            messageId: getHeader("Message-ID"),
            inReplyTo: getHeader("In-Reply-To"),
            references: getHeader("References"),
          }),
          ...gmailTriageHeaderFields(msg.payload?.headers),
          // The ids the account's label list contains, and no other. Always
          // written, empty for a message with none, so a reader can tell "no
          // labels" from a record that predates the field.
          labelIds: gmailRecordLabelIds(labels, this.listedLabelIds),
          ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
        },
      },
      sourceCreatedAt: sourceDate,
      sourceUpdatedAt: sourceDate,
    };
  }

  /** The documents of a message's attachments: their text, or a picture's description. */
  private attachmentDocuments(
    mail: DocumentInput,
    children: readonly GmailAttachmentChild[],
  ): DocumentInput[] {
    return children.flatMap(({ filename, result, ...meta }) =>
      result
        ? buildAttachmentDocuments(mail, filename, result, meta)
        : [
            buildMediaAttachmentDocument(mail, filename, {
              ...meta,
              description: describeMessagePicture(mail, meta.mimeType),
            }),
          ],
    );
  }

  /**
   * A message's attachments: the marker for each, and the extracted text of
   * those that became child documents on this fetch.
   *
   * A small image the HTML shows inline by `cid:` is usually decoration — a
   * logo, an icon, a badge — and is left out, but only once its text has been
   * read and adds nothing the message does not already say: a signature sent
   * as an image can carry the only copy of a phone number or an address. A
   * text attachment is read in the charset its part declares.
   *
   * A picture no text was read from is a child too, without a `result`, when
   * the host's `pictures` finds it worth keeping.
   *
   * With `only`, attachments of any other kind, and decoration, are neither
   * downloaded nor named, and a picture's text is not read.
   */
  private async readAttachments(
    messageId: string,
    payload: gmail_v1.Schema$MessagePart,
    html: string | undefined,
    messageText: string,
    only?: ResyncContent,
  ): Promise<{
    infos: AttachmentInfo[];
    children: GmailAttachmentChild[];
    /** How many of `infos` could not be fetched or read. */
    failed: number;
  }> {
    const infos: AttachmentInfo[] = [];
    const children: GmailAttachmentChild[] = [];
    let failed = 0;
    if (!this.attachmentConfig.enabled || !this.extractAttachment)
      return { infos, children, failed };

    const seqByBase = new Map<string, number>();

    for (const part of this.findAttachmentParts(payload)) {
      // Recover the real type when the client sent a generic Content-Type
      // (a .pkpass mislabeled application/octet-stream is the common case).
      const mimeType = resolveEffectiveMimeType(part.filename, part.mimeType);
      const decoration = isInlineDecorationImage(
        { mimeType, contentId: part.contentId, size: part.size },
        html,
      );
      // Two attachments with the same name, size and type are told apart by
      // their order; the child document's id derives from the same pair.
      const baseId = deriveAttachmentStableId(part.filename, part.size, mimeType);
      const seq = seqByBase.get(baseId) ?? 0;
      seqByBase.set(baseId, seq + 1);
      const base = { filename: part.filename, mimeType, size: part.size };
      if (only && (decoration || !isFileOfContent(mimeType, only))) continue;

      const check = shouldExtractAttachment(mimeType, part.size, this.attachmentConfig);
      if (!check.extract) {
        failed++;
        if (!decoration) infos.push({ ...base, extracted: false, reason: check.reason });
        continue;
      }

      let info: AttachmentInfo;
      try {
        const data = await this.downloadAttachment(messageId, part.attachmentId);
        if (data === null) {
          failed++;
          if (!decoration) infos.push({ ...base, extracted: false, reason: "too-large" });
          continue;
        }
        const typed = part.charset ? `${mimeType}; charset=${part.charset}` : mimeType;
        const attachmentId = deriveAttachmentStableId(part.filename, part.size, mimeType, seq);
        const { result, describe } = await readAttachmentWithPicture(
          { extractAttachment: this.extractAttachment, pictures: this.pictures },
          {
            externalId: attachmentDocumentIds(messageId, attachmentId)[0]!,
            data,
            mimeType: typed,
            maxTextLength: this.attachmentConfig.maxTextLength,
            inline: isShownInline(part.contentId, html),
            copyOnly: only === "pictures",
          },
        );
        if (decoration && !(result && !result.noText && addsToMessage(result.text, messageText))) {
          continue;
        }
        if (!result) {
          if (only !== "pictures") failed++;
          info = { ...base, extracted: false, reason: "extraction-failed" };
        } else if (result.noText) {
          info = { ...base, extracted: false, reason: "no-text" };
        } else {
          info = { ...base, extracted: true };
          children.push({ filename: part.filename, mimeType, sizeBytes: part.size, seq, result });
        }
        if (describe) {
          info.attachmentId = attachmentId;
          children.push({ filename: part.filename, mimeType, sizeBytes: part.size, seq });
        }
      } catch (err) {
        // A transient non-OCR extraction failure must fail the page so it
        // retries, not get recorded as a permanent download/extraction
        // failure that advances the cursor past the message forever.
        // Optional OCR failures are normalized to null before this boundary.
        if (isTransientSyncError(err) || isRateLimit(err)) throw err;
        const mapped = mapGoogleApiError(err);
        if (
          mapped.kind === "network" ||
          mapped.kind === "transient" ||
          mapped.kind === "auth" ||
          mapped.kind === "rate-limit"
        )
          throw mapped;
        log.warn(
          `Failed to download attachment ${part.filename} from ${messageId}: ${err instanceof Error ? err.message : String(err)}`,
        );
        failed++;
        info = { ...base, extracted: false, reason: "download-failed" };
      }
      infos.push(info);
    }
    return { infos, children, failed };
  }

  /**
   * Walk the MIME tree and find attachment parts with attachmentIds.
   *
   * Dedupe by (filename, size) within the same message — Gmail commonly
   * exposes the same byte payload twice for calendar invites (once as
   * `text/calendar`, once as `application/ics`) with distinct attachmentIds
   * but identical filename + size. Both parts have separate attachmentIds
   * but point at byte-identical content, and the user sees the result as
   * two duplicate rows in the portal Attachments panel.
   *
   * The dedup keeps the *first* occurrence in tree-walk order — for the
   * calendar-invite case Gmail puts the `text/calendar` part first, which
   * matches our extractable-types whitelist, so the kept part is the one
   * we'd actually want to extract.
   */
  findAttachmentParts(payload: gmail_v1.Schema$MessagePart): AttachmentPartInfo[] {
    const parts: AttachmentPartInfo[] = [];
    this.walkAttachmentParts(payload, parts);

    const seen = new Set<string>();
    const deduped: AttachmentPartInfo[] = [];
    for (const p of parts) {
      // Use \0 as separator since filenames can technically contain anything
      // except null bytes on most filesystems and the MIME spec doesn't
      // allow it in `filename=` values.
      const key = `${p.filename}\0${p.size ?? "null"}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(p);
    }
    return deduped;
  }

  private walkAttachmentParts(
    part: gmail_v1.Schema$MessagePart,
    result: AttachmentPartInfo[],
  ): void {
    if (part.filename && part.body?.attachmentId) {
      const charset = charsetOfContentType(partHeader(part, "Content-Type"));
      result.push({
        filename: part.filename,
        mimeType: part.mimeType ?? "application/octet-stream",
        attachmentId: part.body.attachmentId,
        size: part.body.size ?? null,
        contentId: partHeader(part, "Content-ID") ?? partHeader(part, "X-Attachment-Id"),
        ...(charset ? { charset } : {}),
      });
    }
    for (const child of part.parts ?? []) {
      this.walkAttachmentParts(child, result);
    }
  }

  /**
   * Fill in body text Gmail left out of the message. A large text or HTML
   * part comes back with an attachment id in place of its data, and read
   * without it the message would lose its body. A part with a file name is an
   * attached file, fetched with the attachments instead.
   */
  private async fetchDeferredBodyText(
    messageId: string,
    part: gmail_v1.Schema$MessagePart,
  ): Promise<void> {
    const isText = part.mimeType === "text/plain" || part.mimeType === "text/html";
    if (isText && !part.filename && part.body?.attachmentId && !part.body.data) {
      const attachmentId = part.body.attachmentId;
      const data = await this.fetchAttachmentData(messageId, attachmentId, DEFAULT_MAX_SIZE_BYTES);
      if (data?.encoded) part.body.data = data.encoded;
    }
    for (const child of part.parts ?? []) await this.fetchDeferredBodyText(messageId, child);
  }

  /**
   * Download an attachment via the Gmail API.
   */
  private async downloadAttachment(
    messageId: string,
    attachmentId: string,
  ): Promise<Uint8Array | null> {
    const data = await this.fetchAttachmentData(messageId, attachmentId);
    if (data === null) return null;
    if (!data.encoded) throw new Error("Attachment data is empty");
    return data.bytes;
  }

  /** Stream the JSON envelope before decoding its independently bounded base64 payload. */
  private async fetchAttachmentData(
    messageId: string,
    attachmentId: string,
    maxBytes = this.attachmentConfig.maxSizeBytes,
  ): Promise<{ encoded: string; bytes: Uint8Array } | null> {
    const maxResponseBytes = Math.ceil(maxBytes / 3) * 4 + 64 * 1024;
    return this.request("attachmentsGet", async () => {
      const res = await this.gmail.users.messages.attachments.get(
        { userId: "me", messageId, id: attachmentId },
        { responseType: "stream" },
      );
      const response: unknown = res.data;
      let payload: unknown;
      if (
        response &&
        typeof response === "object" &&
        !(Symbol.asyncIterator in response) &&
        "data" in response
      ) {
        // An SDK adapter can supply the parsed response directly. Its base64
        // bytes still pass the same ceiling before any decoded allocation.
        payload = response;
      } else {
        const bytes = await readGoogleDownload(response, maxResponseBytes);
        if (bytes === null) return null;
        payload = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
      }
      const encoded =
        payload &&
        typeof payload === "object" &&
        "data" in payload &&
        typeof payload.data === "string"
          ? payload.data
          : "";
      const bytes = decodeBoundedBase64(encoded, maxBytes);
      return bytes === null ? null : { encoded, bytes };
    });
  }

  private computeRelevanceScore(
    labels: string[],
    headers: { listUnsubscribe: string; precedence: string; autoSubmitted: string },
  ): number {
    let score = 0.5;
    // Label signals
    if (labels.includes("SENT")) score += 0.4;
    if (labels.includes("IMPORTANT")) score += 0.15;
    if (labels.includes("STARRED")) score += 0.15;
    if (labels.includes("CATEGORY_PERSONAL")) score += 0.1;
    if (labels.includes("CATEGORY_PROMOTIONS")) score -= 0.3;
    if (labels.includes("CATEGORY_SOCIAL")) score -= 0.2;
    if (labels.includes("CATEGORY_FORUMS")) score -= 0.1;
    if (labels.includes("CATEGORY_UPDATES")) score -= 0.05;
    if (labels.includes("DRAFT")) score -= 0.2;
    // Header signals — the shared weight table, so IMAP and Gmail can't drift.
    score += mailHeaderRelevancePenalty(headers);
    return Math.max(0, Math.min(1, score));
  }
}
