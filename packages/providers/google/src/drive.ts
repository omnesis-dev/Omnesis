// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { google, type drive_v3 } from "googleapis";

type OAuth2Client = InstanceType<typeof google.auth.OAuth2>;
import {
  createLogger,
  computeContentHash,
  extractionContentState,
  extractEmailsFromText,
  extractPhonesFromText,
  resolveAttachmentConfig,
  shouldExtractAttachment,
  isFileOfContent,
  resolveEffectiveMimeType,
  fileKindName,
} from "@omnesis/core";
import {
  DEFAULT_PAGE_DOCUMENT_BYTES,
  addCycleGaps,
  applyDataCutoff,
  makeCursorValidator,
  multipartDocumentIds,
  multipartOutcomeBytes,
  openReadCycle,
  readCycleFrontier,
  readMultipartRecord,
  readWithinBudget,
  settleMultipartOutcomes,
  tooLargeFileCount,
  readAttachmentWithPicture,
  canReadContent,
} from "@omnesis/source-sdk";
import { SourceId, ProviderId, isTransientSyncError, renderTextParts } from "@omnesis/types";
import {
  GOOGLE_PAGE_SIZE,
  GOOGLE_FETCH_CONCURRENCY,
  DRIVE_MAX_CONTENT_SIZE,
  DRIVE_MAX_RECORDED_SKIPS,
  DRIVE_FILE_FIELDS,
  DRIVE_EXPORT_MAP,
  DRIVE_SKIP_MIME_TYPES,
  DRIVE_SKIP_MIME_PREFIXES,
  DRIVE_TEXT_MIME_TYPES,
  DRIVE_TEXT_MIME_PREFIXES,
} from "./constants.js";
import { googleApiStatus, mapGoogleApiError } from "./api-error.js";
import { readGoogleDownload } from "./download-response.js";
import { appendDriveMembership } from "./drive-membership-inventory.js";
import { googleMembershipBudget, type GoogleMembershipBudget } from "./google-membership-budget.js";
import { driveParentIds, listDriveFolders } from "./drive-folders.js";
import type { DriveMembershipCursor } from "./drive-membership-inventory.js";
import type {
  AttachmentExtractionConfig,
  AttachmentExtractFn,
  ExtractionResult,
} from "@omnesis/core";
import type {
  MultipartFileOutcome,
  MultipartRecord,
  ReadCycle,
  SyncCursor,
  SyncResult,
  SyncOptions,
  SourcePictures,
  ContentPassPage,
} from "@omnesis/source-sdk";
import type {
  DocumentInput,
  FilterListItem,
  PersonMention,
  ResyncContent,
  SyncIssue,
} from "@omnesis/types";

const log = createLogger("source:google-drive");

export interface DriveSyncCursor extends SyncCursor {
  phase: "bootstrap" | "incremental";
  /** Page token for files.list during bootstrap */
  pageToken?: string;
  /**
   * The files of the current listing or changes page already committed, by
   * id, while that page is only partly committed. A page whose documents
   * would not fit one request is committed in several; until it is done,
   * `pageToken` and `listQuery` (or `startPageToken`) still name the page
   * itself rather than the next one, and these files are not read again.
   */
  pageDone?: string[];
  /**
   * The `files.list` query `pageToken` was issued for. Drive refuses a token
   * presented with any other query, and the cutoff in the current query moves
   * with the clock, so a walk resumes with this one rather than the current.
   */
  listQuery?: string;
  /**
   * The latest `modifiedTime` the walk has listed, floored to the second. The
   * listing asks for ascending `modifiedTime`, so when Drive refuses the saved
   * token the walk starts again from here instead of from the first file.
   */
  listedThrough?: string;
  /**
   * Set once a page came back out of `modifiedTime` order. Drive can return a very
   * large account's pages out of the requested order, and a mark taken
   * from an unordered listing would skip files, so this walk keeps none and a
   * refused token lists again from the first file.
   */
  unordered?: true;
  /**
   * When the walk this cursor is part-way through began, and what it could not
   * read. The change log is one feed in order, so a cursor inside it that
   * carries none may date the walk from its own next page: everything before
   * that page is applied already.
   */
  cycle?: ReadCycle;
  /** Start page token for changes.list during incremental sync */
  startPageToken?: string;
  /**
   * The files that are not one ordinary document, by id: how many documents
   * a file's text took when more than one, or `0` for a file too large to
   * read (see {@link MultipartRecord}). The walk never reads an unchanged
   * file again, so this is the only record of a deleted file's further
   * documents and of what was left out. An entry goes when its file is
   * deleted, or read again as one document.
   */
  largeFiles?: MultipartRecord;
  /** Optional bounded metadata checkpoints; legacy content cursors remain valid. */
  membership?: DriveMembershipCursor;
  membershipCheckedAt?: string;
  membershipCompletedId?: string;
  membershipRetryAt?: number;
  membershipRetrySetAt?: number;
  membershipFailures?: number;
}

export function isDriveSyncCursor(v: unknown): v is DriveSyncCursor {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return c.phase === "bootstrap" || c.phase === "incremental";
}

/** What a resync limited to some content adds to the listing query. */
const CONTENT_QUERY: Record<ResyncContent, string> = {
  pictures: "mimeType contains 'image/'",
  pdfs: "mimeType = 'application/pdf'",
};

/**
 * Names, for the cycle that met them, the changed files whose content could
 * not be downloaded or read. Such a file is not read again until it changes,
 * so the next cycle has nothing to say about it and vouches again. The claim
 * covers the files this source indexes: one of a type it does not read, one
 * with no text, one it could not read when it last changed, and one past the
 * size limit, which has an issue of its own, are outside it.
 */
const UNREADABLE_FILES_GAP = "Files that could not be read";

const validateDriveSyncCursor = makeCursorValidator(isDriveSyncCursor);

/** The record as a cursor carries it: left out when it names no file. */
function largeFilesField(largeFiles: MultipartRecord): Pick<DriveSyncCursor, "largeFiles"> {
  return Object.keys(largeFiles).length > 0 ? { largeFiles } : {};
}

/** The ids a cursor names as already committed from the current page; empty when it names none. */
function readPageDone(stored: unknown): Set<string> {
  if (!Array.isArray(stored) || stored.length > GOOGLE_PAGE_SIZE * 2) return new Set();
  return new Set(stored.filter((id): id is string => typeof id === "string"));
}

/**
 * Whether Drive refused a `files.export` because the exported content would
 * exceed the size the API exports (`exportSizeLimitExceeded`, a 403).
 */
function isExportTooLargeError(error: unknown): boolean {
  if (googleApiStatus(error) !== 403 || !error || typeof error !== "object") return false;
  const failure = error as {
    errors?: unknown;
    response?: { data?: { error?: { errors?: unknown } } };
  };
  return [failure.errors, failure.response?.data?.error?.errors].some(
    (errors) =>
      Array.isArray(errors) &&
      errors.some(
        (entry) => (entry as { reason?: unknown } | null)?.reason === "exportSizeLimitExceeded",
      ),
  );
}

/**
 * Whether Drive refused the `pageToken` a `files.list` or `changes.list` call
 * sent: a 400 whose error detail names `pageToken` as the parameter at fault,
 * which is how Drive answers a token it no longer honours or one issued for
 * another query (`{ reason: "invalid", message: "Invalid Value", location:
 * "pageToken" }`). The same 400 naming `q` or any other parameter, and every
 * 403 — a rate limit above all, which the sync retries with backoff — is a
 * different fault and not a reason to drop the token.
 */
export function isRejectedPageTokenError(err: unknown): boolean {
  if (googleApiStatus(err) !== 400) return false;
  const e = err as {
    errors?: unknown;
    response?: { data?: { error?: { errors?: unknown } | string } };
  };
  const nested = e.response?.data?.error;
  const details = [e.errors, typeof nested === "object" ? nested?.errors : undefined];
  return details.some(
    (list) =>
      Array.isArray(list) &&
      list.some((d) => {
        const detail = (d ?? {}) as { location?: unknown };
        return detail.location === "pageToken";
      }),
  );
}

/**
 * An instant floored to the whole second, as ISO. Drive does not document the
 * precision of a `modifiedTime >=` comparison; flooring can only list a few
 * files of that second again.
 */
function wholeSecond(instant: number): string {
  return new Date(Math.floor(instant / 1000) * 1000).toISOString();
}

/**
 * Where the walk stands after a page: the mark advanced to the page's latest
 * `modifiedTime`, or no mark at all once a page has come back out of order —
 * a time below the one before it, or below the mark the page started from.
 * That is sticky for the rest of the walk.
 */
function advanceMark(
  state: Pick<DriveSyncCursor, "listedThrough" | "unordered">,
  files: readonly drive_v3.Schema$File[],
): Pick<DriveSyncCursor, "listedThrough" | "unordered"> {
  if (state.unordered) return { unordered: true };
  const mark = state.listedThrough ? Date.parse(state.listedThrough) : Number.NaN;
  let previous = Number.isNaN(mark) ? Number.NEGATIVE_INFINITY : mark;
  for (const file of files) {
    const modified = file.modifiedTime ? Date.parse(file.modifiedTime) : Number.NaN;
    if (Number.isNaN(modified)) continue;
    if (modified < previous) return { unordered: true };
    previous = modified;
  }
  return Number.isFinite(previous) ? { listedThrough: wholeSecond(previous) } : {};
}

function isGoogleWorkspaceType(mimeType: string): boolean {
  return mimeType in DRIVE_EXPORT_MAP;
}

function isTextMimeType(mimeType: string): boolean {
  if (DRIVE_TEXT_MIME_TYPES.has(mimeType)) return true;
  return DRIVE_TEXT_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

function shouldSkip(mimeType: string): boolean {
  if (DRIVE_SKIP_MIME_TYPES.has(mimeType)) return true;
  return DRIVE_SKIP_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

/**
 * Whether the file is processable at all — either we can extract it directly
 * (Workspace export, text mime) or the shared attachment pipeline can handle
 * the binary (PDF / Office / EML / text-family). The actual decision to
 * download binary bytes is gated again by `shouldExtractAttachment` against
 * `attachmentConfig.allowedTypes` at fetch time, so config opt-outs still
 * win — this gate only prevents skipping a file outright.
 */
function isProcessable(mimeType: string, allowedAttachmentTypes: ReadonlyArray<string>): boolean {
  // An explicitly allow-listed type is always processable, even if it matches
  // a skip prefix. This is what lets image OCR reach Drive files: `image/*` is
  // in the default allow-list (resolveAttachmentConfig), overriding the default
  // skip of binary media. With no OCR backend assigned the image is
  // downloaded but extraction returns null (extraction-failed), retried later.
  if (allowedAttachmentTypes.includes(mimeType)) return true;
  if (shouldSkip(mimeType)) return false;
  return isGoogleWorkspaceType(mimeType) || isTextMimeType(mimeType);
}

/**
 * Drive's own document types, which exist nowhere else. Everything a file could
 * be regardless of where it is stored comes from the shared vocabulary.
 */
const DRIVE_FILE_KINDS: Record<string, string> = {
  "application/vnd.google-apps.document": "Google Doc",
  "application/vnd.google-apps.spreadsheet": "Google Sheet",
  "application/vnd.google-apps.presentation": "Google Slides",
};

function isDriveFileOf(file: drive_v3.Schema$File, content: ResyncContent): boolean {
  if (!file.name || !file.mimeType) return false;
  return isFileOfContent(resolveEffectiveMimeType(file.name, file.mimeType), content);
}

function friendlyTypeName(mimeType: string): string {
  return fileKindName(mimeType, DRIVE_FILE_KINDS);
}

export interface GoogleDriveSourceOptions {
  attachmentConfig?: AttachmentExtractionConfig;
  extractAttachment?: AttachmentExtractFn;
  /** Where pictures are handed for their small copies; see `SourcePictures`. */
  pictures?: SourcePictures;
  now?: () => number;
  /**
   * The most encoded bytes of documents one sync page carries; a listing page
   * whose files come to more is committed in several. Defaults to
   * {@link DEFAULT_PAGE_DOCUMENT_BYTES}.
   */
  pageDocumentBytes?: number;
}

/**
 * Google Drive source.
 * Fetches text content from Google Drive files and normalizes them into Documents.
 */
export class GoogleDriveSource {
  readonly id: SourceId;
  readonly providerId: ProviderId;

  private drive: drive_v3.Drive;
  private dataCutoff?: Date;
  private attachmentConfig: AttachmentExtractionConfig;
  private extractAttachment?: AttachmentExtractFn;
  private pictures?: SourcePictures;
  private readonly now: () => number;
  private readonly pageDocumentBytes: number;
  private membershipRun?: { id: string; budget: GoogleMembershipBudget };

  constructor(
    auth: OAuth2Client,
    accountId?: string,
    dataCutoff?: string,
    opts?: GoogleDriveSourceOptions,
  ) {
    this.drive = google.drive({ version: "v3", auth });
    this.id = SourceId(accountId ? `google-drive:${accountId}` : "google-drive");
    this.providerId = ProviderId(accountId ? `google:${accountId}` : "google");
    this.attachmentConfig = opts?.attachmentConfig ?? resolveAttachmentConfig();
    this.extractAttachment = opts?.extractAttachment;
    this.pictures = opts?.pictures;
    this.now = opts?.now ?? Date.now;
    this.pageDocumentBytes = opts?.pageDocumentBytes ?? DEFAULT_PAGE_DOCUMENT_BYTES;
    if (dataCutoff) {
      this.dataCutoff = new Date(dataCutoff);
      log.info(`Data cutoff: ${dataCutoff}`);
    }
  }

  async sync(cursor: SyncCursor | null, options?: SyncOptions): Promise<SyncResult> {
    const inventoryBudget = this.inventoryBudget(options);
    const state = validateDriveSyncCursor(cursor) ?? {
      phase: "bootstrap",
    };

    // One typed boundary for every phase. The mapper returns an existing
    // `SyncError` unchanged, so paths that already classify themselves are
    // unaffected; this is what stops an unclassified SDK throw — a transport
    // failure above all — reaching the collector as kind `unknown` with a
    // message that names neither the API nor the request.
    try {
      let result: SyncResult;
      if (state.phase === "bootstrap" || !state.startPageToken) {
        log.debug("Running bootstrap sync", { pageToken: state.pageToken });
        result = await this.bootstrapSync(state);
      } else {
        log.debug("Running incremental sync", {
          startPageToken: state.startPageToken,
        });
        result = await this.incrementalSync(state);
      }
      // Older gateways negotiate no inventory context and retain the exact
      // ordinary content path, including its small legacy cursor. The page
      // that ends a run reports the files left out for their size.
      if (!options?.membershipInventory) {
        return result.hasMore ? result : { ...result, issues: this.tooLargeIssues(result.cursor) };
      }
      // Compute at each dispatch: pinning and listing consume different parts
      // of the remaining host window. Short configured runs still make progress.
      const requestOptions = () => ({
        signal: options.signal,
        timeout: inventoryBudget
          ? Math.max(
              1,
              Math.min(
                30_000,
                inventoryBudget.deadline - this.now() - inventoryBudget.commitReserveMs,
              ),
            )
          : 30_000,
        retry: false,
      });
      const page = await appendDriveMembership(
        state,
        result,
        options,
        {
          pinChanges: async () =>
            (
              await this.drive.changes.getStartPageToken(
                { supportsAllDrives: true },
                requestOptions(),
              )
            ).data.startPageToken,
          listFiles: async (pageToken) => {
            const { data } = await this.drive.files.list(
              {
                q: "trashed=false",
                pageSize: GOOGLE_PAGE_SIZE,
                pageToken,
                fields: "nextPageToken,incompleteSearch,files(id)",
                spaces: "drive",
                corpora: "user",
                includeItemsFromAllDrives: true,
                supportsAllDrives: true,
              },
              requestOptions(),
            );
            return {
              ids: (data.files ?? []).map((file) => file.id),
              nextPageToken: data.nextPageToken,
              incompleteSearch: data.incompleteSearch,
            };
          },
          listChanges: async (pageToken) => {
            const { data } = await this.drive.changes.list(
              {
                pageToken,
                pageSize: GOOGLE_PAGE_SIZE,
                fields: "nextPageToken,newStartPageToken,changes(fileId,removed,file(id,trashed))",
                spaces: "drive",
                includeRemoved: true,
                includeItemsFromAllDrives: true,
                supportsAllDrives: true,
              },
              requestOptions(),
            );
            return {
              changes: (data.changes ?? []).map((change) => ({
                id: change.fileId,
                present: this.membershipChangePresent(change),
              })),
              nextPageToken: data.nextPageToken,
              newStartPageToken: data.newStartPageToken,
            };
          },
        },
        this.now(),
        inventoryBudget,
      );
      // Paused with files still to read: the sync ends here, the read does not.
      if (result.hasMore && !page.hasMore) page.frontier = { upstreamRead: false };
      // Reported only on a page that already states its issues: one that
      // does not has assessed nothing, and a report from it would replace
      // what the last complete run found.
      return page.issues === undefined
        ? page
        : { ...page, issues: [...page.issues, ...this.tooLargeIssues(page.cursor)] };
    } catch (error: unknown) {
      throw mapGoogleApiError(error);
    }
  }

  /**
   * One page of a resync limited to pictures or PDFs: only files of that type
   * are listed, and downloaded. The walk keeps a position of its own, of the
   * shape the first sync's has, and leaves the source's cursor alone.
   */
  async syncContent(
    cursor: SyncCursor | null,
    { content, signal }: { content: ResyncContent; signal: AbortSignal },
  ): Promise<ContentPassPage> {
    const readable = canReadContent(content, {
      attachmentConfig: this.attachmentConfig,
      extractAttachment: this.extractAttachment,
      pictures: this.pictures,
    });
    if (!readable) return { documents: [], cursor: {}, hasMore: false, seen: 0, failed: 0 };
    try {
      const state = validateDriveSyncCursor(cursor) ?? { phase: "bootstrap" };
      const { res, q, pageToken, relisted } = await this.listFilesPage(
        state,
        CONTENT_QUERY[content],
      );
      const done = relisted ? new Set<string>() : readPageDone(state.pageDone);
      const files = (res.data.files ?? []).filter(
        (file) => !!file.id && !done.has(file.id) && isDriveFileOf(file, content),
      );
      const { outcomes, taken } = await readWithinBudget(
        files,
        (file) => {
          signal.throwIfAborted();
          return this.fetchAndNormalize(file, content);
        },
        multipartOutcomeBytes,
        { maxBytes: this.pageDocumentBytes, concurrency: GOOGLE_FETCH_CONCURRENCY },
      );
      const read = files.slice(0, taken);
      const pageFinished = taken === files.length;
      const hasMore = !pageFinished || !!res.data.nextPageToken;
      const documents = outcomes.flatMap((o) => (o.kind === "documents" ? o.documents : []));
      return {
        documents: applyDataCutoff(documents, this.dataCutoff, log, "files"),
        cursor: hasMore
          ? ({
              phase: "bootstrap",
              ...(pageFinished
                ? { pageToken: res.data.nextPageToken ?? undefined }
                : { pageToken, pageDone: [...done, ...read.map((file) => file.id!)] }),
              listQuery: q,
              ...advanceMark(state, read),
            } satisfies DriveSyncCursor)
          : {},
        hasMore,
        seen: taken,
        failed: outcomes.filter((o) => o.kind === "too-large" || (o.kind === "none" && o.failed))
          .length,
      };
    } catch (error: unknown) {
      throw mapGoogleApiError(error);
    }
  }

  /** The most bytes a file read as text, or exported to it, may weigh. */
  private textByteCeiling(): number {
    return Math.max(DRIVE_MAX_CONTENT_SIZE, this.attachmentConfig.maxSizeBytes);
  }

  /** The files a cursor records as too large to read, as the issue an operator sees. */
  private tooLargeIssues(cursor: unknown): SyncIssue[] {
    const largeFiles = isDriveSyncCursor(cursor) ? readMultipartRecord(cursor.largeFiles) : {};
    const count = tooLargeFileCount(largeFiles);
    if (count === 0) return [];
    const mib = Math.round(this.attachmentConfig.maxSizeBytes / (1024 * 1024));
    const many = count !== 1;
    return [
      {
        scope: "item",
        kind: "unknown",
        code: "drive-oversized-file",
        count,
        message: `${count >= DRIVE_MAX_RECORDED_SKIPS ? "At least " : ""}${count} file${many ? "s are" : " is"} too large to read and ${many ? "are" : "is"} not indexed: larger than the ${mib} MiB this source downloads, or than Drive exports.`,
      },
    ];
  }

  /**
   * Read a page's files in order until their documents would take the
   * request past the page budget, and fold what they came to into the
   * documents to send, the stored documents that no longer exist and the
   * cursor's record. `taken` is how many of `files`, from the first, were
   * read; the rest are left for the next call.
   */
  private async readPage(
    files: readonly drive_v3.Schema$File[],
    largeFiles: MultipartRecord,
  ): Promise<{
    documents: DocumentInput[];
    deletedExternalIds: string[];
    taken: number;
    unreadable: boolean;
  }> {
    // RTT-bound: Workspace exports + binary downloads are one round-trip
    // each. Run in parallel with the same concurrency cap as Gmail.
    const { outcomes, taken } = await readWithinBudget(
      files,
      (file) => this.fetchAndNormalize(file),
      multipartOutcomeBytes,
      { maxBytes: this.pageDocumentBytes, concurrency: GOOGLE_FETCH_CONCURRENCY },
    );
    return {
      ...settleMultipartOutcomes(outcomes, largeFiles, DRIVE_MAX_RECORDED_SKIPS),
      taken,
      unreadable: outcomes.some((outcome) => outcome.kind === "none" && outcome.failed),
    };
  }

  private inventoryBudget(options?: SyncOptions): GoogleMembershipBudget | undefined {
    const run = options?.membershipInventory ? options.run : undefined;
    if (run?.deadline === undefined || !Number.isFinite(run.deadline)) return undefined;
    if (this.membershipRun?.id !== run.id) {
      this.membershipRun = {
        id: run.id,
        budget: googleMembershipBudget(run.deadline, this.now),
      };
    }
    return this.membershipRun.budget;
  }

  private membershipChangePresent(change: drive_v3.Schema$Change): boolean {
    if (
      (change.removed != null && typeof change.removed !== "boolean") ||
      (change.file?.trashed != null && typeof change.file.trashed !== "boolean")
    ) {
      throw new Error("Malformed Drive membership change flags");
    }
    return !change.removed && !change.file?.trashed;
  }

  /**
   * The folders the account can see and the folder each sits in, for the tree
   * a filter picks from. See {@link listDriveFolders} for what it costs.
   */
  async listFolders(signal: AbortSignal): Promise<FilterListItem[]> {
    try {
      return await listDriveFolders(this.drive, signal);
    } catch (error: unknown) {
      throw mapGoogleApiError(error);
    }
  }

  private async bootstrapSync(state: DriveSyncCursor): Promise<SyncResult> {
    // Capture the current changes token on first page so incremental sync
    // picks up from where bootstrap started. A walk that starts again keeps
    // the token it began with: changes since then are a superset of the ones
    // since now.
    // A page partly committed is resumed under that token too.
    let startPageToken = state.startPageToken;
    const resuming = state.pageDone !== undefined;
    const cycle = openReadCycle(state.cycle, state.pageToken !== undefined || resuming);
    if (!startPageToken || (!state.pageToken && !resuming)) {
      const tokenRes = await this.drive.changes.getStartPageToken();
      startPageToken = tokenRes.data.startPageToken ?? undefined;
      // Total file count is intentionally omitted — the previous estimate
      // paginated `files.list` 100+ times before fetching the first real
      // bootstrap page, and the count was structurally larger than the
      // indexable subset (folders / images / videos / unsupported binaries
      // all counted), so the progress bar plateaued mid-run anyway. The
      // UI handles missing-total gracefully by rendering an indeterminate
      // bar with "X files indexed".
    }

    const { res, q, pageToken, relisted } = await this.listFilesPage(state);

    // Files a partly committed page already wrote are not read again. A page
    // listed afresh after a refused token is another page, so nothing of it
    // counts as written.
    const done = relisted ? new Set<string>() : readPageDone(state.pageDone);
    const files = (res.data.files ?? []).filter((file) => !file.id || !done.has(file.id));
    const largeFiles = readMultipartRecord(state.largeFiles);
    const { documents, deletedExternalIds, taken } = await this.readPage(files, largeFiles);
    const read = files.slice(0, taken);

    // The `q=` above already bounds this page by `createdTime`, so this is the
    // backstop for anything the query let through — and the only cutoff the
    // incremental path has, since `changes.list` takes no query.
    const filteredDocuments = applyDataCutoff(documents, this.dataCutoff, log, "files");

    const pageFinished = taken === files.length;
    const hasMore = !pageFinished || !!res.data.nextPageToken;
    const mark = advanceMark(state, read);
    if (mark.unordered && !state.unordered && hasMore) {
      log.warn(
        `Drive listed ${this.id}'s files out of modifiedTime order; this walk keeps no resume mark, so a refused page token lists again from the first file`,
      );
    }
    if (!pageFinished) {
      log.info(
        `Drive page for ${this.id} is larger than one request carries: committing ${taken} of ${files.length} files and resuming the page`,
      );
    }

    return {
      documents: filteredDocuments,
      deletedExternalIds,
      cursor: {
        phase: hasMore ? "bootstrap" : "incremental",
        ...(pageFinished
          ? { pageToken: res.data.nextPageToken ?? undefined }
          : {
              pageToken,
              pageDone: [...done, ...read.flatMap((file) => (file.id ? [file.id] : []))],
            }),
        listQuery: hasMore ? q : undefined,
        ...(hasMore ? { ...mark, cycle } : {}),
        startPageToken,
        ...largeFilesField(largeFiles),
      } satisfies DriveSyncCursor,
      hasMore,
      frontier: hasMore ? undefined : readCycleFrontier(cycle),
      progress: {
        phase: "bootstrap",
        processed: filteredDocuments.length,
      },
    };
  }

  /**
   * Drive's `q=` for the bootstrap listing. The data cutoff is pushed into it
   * so files.list only walks files created after the cutoff, on `createdTime`
   * to match the client-side backstop (`sourceCreatedAt = createdTime`).
   * `modifiedSince` starts a listing again where a refused walk had reached.
   * Drive's query language wants RFC 3339 with single-quoted dates.
   */
  private listQuery(modifiedSince?: string, only?: string): string {
    const terms = ["trashed=false"];
    if (only) terms.push(only);
    if (this.dataCutoff) terms.push(`createdTime >= '${this.dataCutoff.toISOString()}'`);
    if (modifiedSince) terms.push(`modifiedTime >= '${wholeSecond(Date.parse(modifiedSince))}'`);
    return terms.join(" and ");
  }

  /**
   * One page of the bootstrap listing, and the query it was listed under.
   *
   * A walk in progress resumes with its saved token and the query that token
   * was issued for. The current query would differ from it whenever the data
   * cutoff is a rolling window, since the cutoff is computed from the clock
   * each time the source is built, and Drive refuses a token sent with a
   * different query; the live cutoff is still applied to every page by
   * `applyDataCutoff` and at the gateway's ingest boundary.
   *
   * A token Drive refuses anyway — it expired, or it was saved before the
   * query was recorded — is discarded, as the files.list reference
   * prescribes, and the listing starts again under the current query. The
   * listing is in ascending `modifiedTime`, so it starts from the latest one
   * the walk had listed; every file before it was listed already, and a file
   * modified since the walk began is also in the changes the incremental phase
   * reads from the token captured when the walk began. Without that mark (a
   * cursor from before it was recorded) it starts from the first file. Files
   * listed again land on the documents they already made.
   *
   * Also returns the token the page was listed with, which a partly
   * committed page is resumed with, and whether the page was listed afresh
   * after a refusal.
   */
  private async listFilesPage(state: DriveSyncCursor, only?: string) {
    const list = (q: string, pageToken: string | undefined) =>
      this.drive.files.list({
        q,
        pageSize: GOOGLE_PAGE_SIZE,
        pageToken,
        fields: `nextPageToken,files(${DRIVE_FILE_FIELDS})`,
        spaces: "drive",
        orderBy: "modifiedTime",
        includeItemsFromAllDrives: true,
        supportsAllDrives: true,
      });
    if (!state.pageToken) {
      // The first page of a listing, or a page listed afresh, that is partly
      // committed is listed again under the query it was listed under.
      const q =
        (state.pageDone !== undefined ? state.listQuery : undefined) ??
        this.listQuery(undefined, only);
      return { res: await list(q, undefined), q, pageToken: undefined, relisted: false };
    }
    const resumeQuery = state.listQuery ?? this.listQuery(undefined, only);
    try {
      return {
        res: await list(resumeQuery, state.pageToken),
        q: resumeQuery,
        pageToken: state.pageToken,
        relisted: false,
      };
    } catch (error: unknown) {
      if (!isRejectedPageTokenError(error)) throw error;
      const q = this.listQuery(state.listedThrough, only);
      log.warn(
        `Drive refused the saved page token for ${this.id}; listing again from ${state.listedThrough ? `files modified since ${state.listedThrough}` : "the first file"}`,
      );
      return { res: await list(q, undefined), q, pageToken: undefined, relisted: true };
    }
  }

  private async incrementalSync(state: DriveSyncCursor): Promise<SyncResult> {
    let cycle = openReadCycle(
      state.cycle,
      state.cycle !== undefined || state.pageDone !== undefined,
    );
    const deletedExternalIds: string[] = [];
    const largeFiles = readMultipartRecord(state.largeFiles);
    // Changes a partly committed page already applied are not applied again.
    const done = readPageDone(state.pageDone);

    try {
      const res = await this.drive.changes.list({
        pageToken: state.startPageToken!,
        pageSize: GOOGLE_PAGE_SIZE,
        fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${DRIVE_FILE_FIELDS}))`,
        spaces: "drive",
        includeItemsFromAllDrives: true,
        supportsAllDrives: true,
      });

      const changes = res.data.changes ?? [];
      const updates: drive_v3.Schema$File[] = [];
      const applied: string[] = [...done];

      for (const change of changes) {
        if (!change.fileId || done.has(change.fileId)) continue;

        if (change.removed || change.file?.trashed) {
          // Every document the file was written as, from the count recorded
          // when its text took several. A file too large to read has none.
          deletedExternalIds.push(...multipartDocumentIds([change.fileId], largeFiles));
          delete largeFiles[change.fileId];
          applied.push(change.fileId);
          continue;
        }

        if (change.file) updates.push(change.file);
      }

      const read = await this.readPage(updates, largeFiles);
      deletedExternalIds.push(...read.deletedExternalIds);
      for (const file of updates.slice(0, read.taken)) if (file.id) applied.push(file.id);
      if (read.unreadable) cycle = addCycleGaps(cycle, [UNREADABLE_FILES_GAP]);

      // Apply data cutoff: filter out files older than the cutoff date
      const filteredDocuments = applyDataCutoff(
        read.documents,
        this.dataCutoff,
        log,
        "changed files",
      );

      // A page whose documents did not fit one request stays the page to
      // read, with the changes applied so far named.
      const pageFinished = read.taken === updates.length;
      const hasMore = !pageFinished || !!res.data.nextPageToken;

      return {
        documents: filteredDocuments,
        deletedExternalIds,
        cursor: {
          phase: "incremental",
          startPageToken: pageFinished
            ? (res.data.newStartPageToken ?? res.data.nextPageToken ?? state.startPageToken)
            : state.startPageToken,
          ...(pageFinished ? {} : { pageDone: applied }),
          ...(hasMore ? { cycle } : {}),
          ...largeFilesField(largeFiles),
        } satisfies DriveSyncCursor,
        hasMore,
        // The change log was followed to its end.
        frontier: hasMore ? undefined : readCycleFrontier(cycle, "read-start"),
      };
    } catch (error: unknown) {
      // Drive's changes tokens do not expire, but one it cannot use is
      // refused like a files.list token. Nothing then says what changed, so
      // the files are listed again from a fresh token. Anything else — a 403
      // rate limit above all — surfaces, keeps the token and is retried.
      if (isRejectedPageTokenError(error)) {
        log.warn(`Drive refused the changes token for ${this.id}; listing every file again`);
        return this.bootstrapSync({ phase: "bootstrap", ...largeFilesField(largeFiles) });
      }
      throw mapGoogleApiError(error);
    }
  }

  /** With `only` pictures, a picture is described without its text being read. */
  private async fetchAndNormalize(
    file: drive_v3.Schema$File,
    only?: ResyncContent,
  ): Promise<MultipartFileOutcome> {
    if (!file.id || !file.name || !file.mimeType) return { kind: "none" };
    const fileId = file.id;
    const fileName = file.name;
    // Recover the real type when Drive stored a generic MIME for a recognizable
    // extension (e.g. a .pkpass uploaded as application/octet-stream).
    const mimeType = resolveEffectiveMimeType(fileName, file.mimeType);
    if (!isProcessable(mimeType, this.attachmentConfig.allowedTypes)) {
      return { kind: "none", fileId };
    }

    // Skip large files before downloading. The binary-extraction route is
    // bounded by attachmentConfig.maxSizeBytes; the Workspace-export and
    // text route by the same setting, and never by less than
    // DRIVE_MAX_CONTENT_SIZE. Pick the cap appropriate to the route we'll take.
    const sizeCap = this.willUseAttachmentPipeline(mimeType)
      ? this.attachmentConfig.maxSizeBytes
      : this.textByteCeiling();
    if (file.size && parseInt(file.size, 10) > sizeCap) return { kind: "too-large", fileId };

    // `extractContent` returns null or `"failed"` for a permanent no-content
    // outcome (unsupported type, corrupt/empty binary) and the file is dropped
    // from this page; `"too-large"` for a file past the download or export
    // ceiling. A *transient* extraction-backend failure throws out of here
    // instead (it does not collapse to null) so the page fails and retries
    // rather than silently dropping the file forever.
    const extracted = await this.extractContent(
      fileId,
      mimeType,
      file.size ?? null,
      only === "pictures",
    );
    if (extracted === "failed") return { kind: "none", fileId, failed: true };
    if (extracted === "too-large") return { kind: "too-large", fileId };
    // A picture worth keeping is a document of its heading alone.
    const pictureOnly = extracted === "picture";
    if (extracted === null || (!pictureOnly && extracted.noText)) return { kind: "none", fileId };
    const textContent = pictureOnly ? "" : extracted.text;

    const headerLines = [
      `**Type:** ${friendlyTypeName(mimeType)}`,
      file.owners?.[0]?.displayName ? `**Owner:** ${file.owners[0].displayName}` : "",
      "---",
    ].filter(Boolean);
    const partTitle = (part: number, parts: number): string =>
      part === 1 ? fileName : `${fileName} (part ${part} of ${parts})`;
    const headerOf = (part: number, parts: number): string => {
      const lines = [`# ${partTitle(part, parts)}`, ...headerLines].join("\n");
      return textContent ? `${lines}\n` : lines;
    };
    const rendered = renderTextParts({
      externalId: fileId,
      maxChars: DRIVE_MAX_CONTENT_SIZE,
      body: textContent,
      header: headerOf,
    });

    // Hash on the unwrapped extracted text for cross-source dedup — pairs
    // with the same projection on attachment-pipeline producers
    // (Gmail/Outlook/iMessage/WhatsApp), so the same PDF in Drive AND
    // attached to an email links via `duplicate-content`. It is the hash of
    // the whole text and sits on the first document only.
    const extractedContentHash = computeContentHash(textContent);

    // Build people mentions from permissions
    const people: PersonMention[] = [];
    const seenEmails = new Set<string>();

    for (const perm of file.permissions ?? []) {
      if (perm.type !== "user" || !perm.emailAddress) continue;
      const email = perm.emailAddress.toLowerCase();
      seenEmails.add(email);

      // Map Drive roles to PersonMention roles:
      // owner → owner, writer → author (edit access), reader/commenter → recipient (read access)
      let role: PersonMention["role"];
      if (perm.role === "owner") role = "owner";
      else if (perm.role === "writer") role = "author";
      else role = "recipient";

      people.push({
        role,
        name: perm.displayName ?? undefined,
        emails: [email],
      });
    }

    // Fallback: if no permissions returned, use owners field
    if (people.length === 0 && file.owners?.[0]) {
      const owner = file.owners[0];
      const email = owner.emailAddress?.toLowerCase();
      if (email) seenEmails.add(email);
      people.push({
        role: "owner",
        name: owner.displayName ?? undefined,
        emails: email ? [email] : undefined,
      });
    }

    // The people a part names: everyone on the file, then the emails and
    // phones its own text mentions, skipping people already listed.
    const peopleOf = (text: string): PersonMention[] | undefined => {
      const all = [...people];
      for (const email of extractEmailsFromText(text).filter((e) => !seenEmails.has(e))) {
        all.push({ role: "mentioned", emails: [email] });
      }
      for (const phone of extractPhonesFromText(text)) {
        all.push({ role: "mentioned", phones: [phone], allowPersonCreation: false });
      }
      return all.length > 0 ? all : undefined;
    };

    const documents = rendered.map(({ externalId, content, continuation, part, parts }) => ({
      providerId: this.providerId,
      sourceId: this.id,
      externalId,
      title: partTitle(part, parts),
      content,
      contentHash: computeContentHash(content),
      ...(part === 1 && !pictureOnly ? { extractedContentHash } : {}),
      ...(continuation ? { continuation } : {}),
      metadata: {
        sourceUrl: file.webViewLink ?? undefined,
        tags: [],
        documentType: "file" as const,
        ...(pictureOnly
          ? { lowSignal: true, contentState: "description" as const }
          : extractionContentState(extracted)),
        // Mentions come from the share of the text this document carries,
        // never from the heading above it.
        people: peopleOf(content.slice(headerOf(part, parts).length)),
        extra: {
          // Extractor-emitted extras first (e.g. `ocr`/`ocrPageCount` when a
          // scanned/image-only page was OCR'd) so Drive carries the same
          // provenance as attachment docs from Gmail/Outlook; Drive's own keys
          // below override on collision.
          ...(pictureOnly ? {} : extracted.extra),
          mimeType,
          // The folders the file sits in directly, by id; the names and the
          // folders above them are in the account's published folder list.
          // Always written, empty for a file in no folder the account sees.
          folderIds: driveParentIds(file),
          shared: file.shared ?? false,
          fileId,
          ...(file.parents?.length ? { parents: file.parents } : {}),
          ...(file.driveId ? { driveId: file.driveId } : {}),
          ...(file.headRevisionId ? { headRevisionId: file.headRevisionId } : {}),
          ...(file.version ? { version: file.version } : {}),
          ...(file.ownedByMe !== undefined && file.ownedByMe !== null
            ? { ownedByMe: file.ownedByMe }
            : {}),
          ...(file.capabilities?.canEdit !== undefined && file.capabilities.canEdit !== null
            ? { canEdit: file.capabilities.canEdit }
            : {}),
          ...(file.starred !== undefined && file.starred !== null ? { starred: file.starred } : {}),
          ...(file.lastModifyingUser?.me !== undefined && file.lastModifyingUser.me !== null
            ? { lastModifyingUserIsMe: file.lastModifyingUser.me }
            : {}),
          fileSize: file.size ? parseInt(file.size, 10) : undefined,
          ...(!pictureOnly && extracted.pages !== undefined ? { pages: extracted.pages } : {}),
          ...(!pictureOnly && extracted.truncated ? { truncated: true } : {}),
        },
      },
      sourceCreatedAt: file.createdTime ?? new Date().toISOString(),
      sourceUpdatedAt: file.modifiedTime ?? new Date().toISOString(),
    }));
    return { kind: "documents", fileId, documents };
  }

  /**
   * Whether `extractContent` for this MIME type will route through the shared
   * attachment pipeline (PDF / Office / EML) rather than the Workspace export
   * or direct text-download paths. Used to pick the right size cap.
   */
  private willUseAttachmentPipeline(mimeType: string): boolean {
    if (DRIVE_EXPORT_MAP[mimeType]) return false;
    if (isTextMimeType(mimeType)) return false;
    return this.attachmentConfig.allowedTypes.includes(mimeType);
  }

  /** The file's text; `"picture"` for one that held none and is still worth a document. */
  private async extractContent(
    fileId: string,
    mimeType: string,
    fileSize: string | null,
    copyOnly: boolean,
  ): Promise<ExtractionResult | "too-large" | "picture" | "failed" | null> {
    try {
      const exportMimeType = DRIVE_EXPORT_MAP[mimeType];
      if (exportMimeType) {
        const res = await this.drive.files.export(
          {
            fileId,
            mimeType: exportMimeType,
          },
          { responseType: "stream" },
        );
        const bytes = await readGoogleDownload(res.data, this.textByteCeiling());
        if (bytes === null) return "too-large";
        return { text: new TextDecoder().decode(bytes), truncated: false };
      }

      if (isTextMimeType(mimeType)) {
        const res = await this.drive.files.get(
          { fileId, alt: "media" },
          { responseType: "stream" },
        );
        const bytes = await readGoogleDownload(res.data, this.textByteCeiling());
        if (bytes === null) return "too-large";
        return { text: new TextDecoder().decode(bytes), truncated: false };
      }

      // Binary files (PDF, Office, EML, …) — route through the shared
      // attachment-extraction pipeline if it's available and the type is
      // allowlisted.
      if (this.extractAttachment && this.attachmentConfig.enabled) {
        const sizeNumber = fileSize !== null ? parseInt(fileSize, 10) : null;
        const check = shouldExtractAttachment(mimeType, sizeNumber, this.attachmentConfig);
        if (!check.extract) return check.reason === "too-large" ? "too-large" : null;

        const bytes = await this.downloadBytes(fileId);
        if (bytes === null) return "too-large";
        if (bytes.length === 0) {
          // Drive sometimes returns empty bytes for files that are listed in
          // metadata but have no usable payload (e.g. uploaded as zero-byte
          // stubs, in-flight uploads, or rare quirks of the Drive API). Don't
          // pass empty bytes downstream — extractors log noisy "0 bytes"
          // failures that look like a download bug. Treat as extraction failure.
          log.debug(
            `Drive file ${fileId} (${mimeType}, advertised ${sizeNumber} bytes) returned empty bytes — treating as failed extraction`,
          );
          return "failed";
        }
        const { result, describe } = await readAttachmentWithPicture(
          { extractAttachment: this.extractAttachment, pictures: this.pictures },
          {
            externalId: fileId,
            data: bytes,
            mimeType,
            maxTextLength: this.attachmentConfig.maxTextLength,
            copyOnly,
          },
        );
        if (describe) return "picture";
        return result ?? (copyOnly ? null : "failed");
      }

      return null;
    } catch (error: unknown) {
      // A transient non-OCR extraction failure must NOT be swallowed into a
      // null drop — that silently omits the file and advances the cursor past
      // it, never to be retried. Re-throw so it propagates out of the
      // page's reads, fails the sync page, and leaves the cursor un-advanced
      // for a retry next tick. Optional OCR failures are already normalized to
      // null by the collector's shared extractor; permanent extraction failures
      // (corrupt PDF, unsupported type, genuinely-no-text) also stay null.
      if (isTransientSyncError(error)) throw error;
      // Drive refuses to export a Workspace file past its own size limit.
      if (isExportTooLargeError(error)) return "too-large";
      const mapped = mapGoogleApiError(error);
      if (
        mapped.kind === "network" ||
        mapped.kind === "transient" ||
        mapped.kind === "auth" ||
        mapped.kind === "rate-limit"
      )
        throw mapped;
      const msg = error instanceof Error ? error.message : String(error);
      log.warn(`Failed to extract content from file ${fileId} (${mimeType}): ${msg}`);
      return "failed";
    }
  }

  /**
   * Stream a binary file under the configured actual-byte ceiling. Metadata
   * can describe an earlier version of the file than the bytes downloaded.
   */
  private async downloadBytes(fileId: string): Promise<Uint8Array | null> {
    const res = await this.drive.files.get({ fileId, alt: "media" }, { responseType: "stream" });
    return readGoogleDownload(res.data, this.attachmentConfig.maxSizeBytes);
  }
}
