// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  createLogger,
  computeContentHash,
  extractionContentState,
  extractEmailsFromText,
  extractPhonesFromText,
  resolveAttachmentConfig,
  shouldExtractAttachment,
  resolveEffectiveMimeType,
  fileKindName,
  isFileOfContent,
} from "@omnesis/core";
import {
  DEFAULT_PAGE_DOCUMENT_BYTES,
  addCycleGaps,
  multipartDocumentIds,
  multipartOutcomeBytes,
  openReadCycle,
  readCycleFrontier,
  readMultipartRecord,
  readWithinBudget,
  settleMultipartOutcomes,
  syncPage,
  tooLargeFileCount,
  readAttachmentWithPicture,
  canReadContent,
} from "@omnesis/source-sdk";
import { SourceId, ProviderId, isTransientSyncError, renderTextParts } from "@omnesis/types";
import {
  GraphClient,
  DeltaExpiredError,
  AuthError,
  toConnectionAuthError,
  type GraphAccessToken,
} from "./graph-client.js";
import {
  ONEDRIVE_PAGE_SIZE,
  ONEDRIVE_FETCH_CONCURRENCY,
  ONEDRIVE_MAX_CONTENT_SIZE,
  ONEDRIVE_MAX_RECORDED_SKIPS,
  ONEDRIVE_SKIP_MIME_TYPES,
  ONEDRIVE_SKIP_MIME_PREFIXES,
  ONEDRIVE_TEXT_MIME_PREFIXES,
  ONEDRIVE_TEXT_MIME_TYPES,
  fingerprintDriveItem,
  type DriveDeltaResponse,
  type DriveItem,
  type DriveIdentitySet,
  type GraphClientLike,
  type OneDriveCursor,
  type OneDriveSourceOptions,
} from "./onedrive-types.js";
import type {
  AttachmentExtractionConfig,
  AttachmentExtractFn,
  ExtractionResult,
} from "@omnesis/core";
import type {
  ContentPassPage,
  MultipartFileOutcome,
  MultipartRecord,
  SyncCursor,
  SyncResult,
  SourcePictures,
} from "@omnesis/source-sdk";
import type {
  SourceId as SourceIdType,
  ProviderId as ProviderIdType,
  DocumentInput,
  PersonMention,
  ResyncContent,
  SyncIssue,
} from "@omnesis/types";

const log = createLogger("source:onedrive");

/**
 * The root of `/me/drive/root/delta`, including the page size.
 *
 * The user's own drive only. Files other people share reach a personal account
 * solely through Graph's `sharedWithMe`, which Microsoft has deprecated with no
 * parity replacement, so they are deliberately out of scope. Other drives and
 * SharePoint libraries are also not walked.
 */
const DELTA_ROOT = `/me/drive/root/delta?$top=${ONEDRIVE_PAGE_SIZE}`;

/**
 * How many times a re-walk may restart after Graph disowns its enumeration
 * before the sync gives up and lets the collector back off. One retry covers a
 * race; a drive that loses every enumeration is not going to win the next one.
 */
const MAX_REWALK_RESTARTS = 2;

/** Where a resync limited to some content stands in a walk of its own. */
interface OneDriveContentCursor {
  /** Graph's link to the page to read; absent on the first. */
  link?: string;
  pageDone?: OneDriveCursor["pageDone"];
  /** How often Graph disowned the walk, which then started over. */
  restarts?: number;
}

function isDriveFileOf(item: DriveItem, content: ResyncContent): boolean {
  if (item.deleted || !item.name || !item.file?.mimeType) return false;
  return isFileOfContent(resolveEffectiveMimeType(item.name, item.file.mimeType), content);
}

/** The record as a cursor carries it: left out when it names no file. */
function largeFilesField(largeFiles: MultipartRecord): Pick<OneDriveCursor, "largeFiles"> {
  return Object.keys(largeFiles).length > 0 ? { largeFiles } : {};
}

/** Every document id the files stand for: a file's own, then its further documents'. */
const documentIds = multipartDocumentIds;

/**
 * The files of the delta page at `link` a cursor names as already committed;
 * empty when it names another page or reads badly.
 */
function readPageDone(stored: unknown, link: string): Set<string> {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return new Set();
  const { link: pageLink, ids } = stored as { link?: unknown; ids?: unknown };
  if (pageLink !== link || !Array.isArray(ids) || ids.length > ONEDRIVE_PAGE_SIZE * 2) {
    return new Set();
  }
  return new Set(ids.filter((id): id is string => typeof id === "string"));
}

/** What reading a delta page's files came to: those read, and whether that was all of them. */
interface PageRead {
  documents: DocumentInput[];
  deletedExternalIds: string[];
  /** Ids of the files read on this call, in page order. */
  read: string[];
  finished: boolean;
  /** Whether a file read on this call could not be downloaded or read. */
  unreadable: boolean;
}

/**
 * Names, for the cycle that met them, the changed files whose content could
 * not be downloaded or read. Such a file is not read again until it changes,
 * so the next cycle has nothing to say about it and vouches again. The claim
 * covers the files this source indexes: one of a type it does not read, one
 * with no text, one it could not read when it last changed, and one past the
 * size limit, which has an issue of its own, are outside it.
 */
const UNREADABLE_FILES_GAP = "Files that could not be read";

function isTextMimeType(mimeType: string): boolean {
  if (ONEDRIVE_TEXT_MIME_TYPES.has(mimeType)) return true;
  return ONEDRIVE_TEXT_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

function shouldSkip(mimeType: string): boolean {
  if (ONEDRIVE_SKIP_MIME_TYPES.has(mimeType)) return true;
  return ONEDRIVE_SKIP_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

/**
 * Whether the file is processable at all — either a verbatim-text MIME type or
 * a binary the shared attachment pipeline can decode (PDF / Office / EML / text
 * family). The actual decision to download binary bytes is gated again by
 * `shouldExtractAttachment` against `attachmentConfig.allowedTypes` at fetch
 * time, so config opt-outs still win — this gate only avoids skipping a file
 * outright. An allow-listed type (e.g. `image/*` once OCR is on) is always
 * processable even when it matches a skip prefix.
 */
function isProcessable(mimeType: string, allowedAttachmentTypes: ReadonlyArray<string>): boolean {
  if (allowedAttachmentTypes.includes(mimeType)) return true;
  if (shouldSkip(mimeType)) return false;
  return isTextMimeType(mimeType);
}

/**
 * Reconstruct a human folder path from `parentReference.path`. Graph returns it
 * as a drive-relative path like `/drive/root:/Documents/Reports`; we strip the
 * `/drive/root:` prefix to yield `/Documents/Reports`. The drive root itself
 * comes back as `/drive/root:` → normalized to `/`.
 */
function folderPath(item: DriveItem): string | undefined {
  const raw = item.parentReference?.path;
  if (!raw) return undefined;
  const marker = "/root:";
  const idx = raw.indexOf(marker);
  if (idx === -1) return raw;
  const tail = raw.slice(idx + marker.length);
  if (tail === "") return "/";
  try {
    return decodeURIComponent(tail);
  } catch {
    // A malformed percent-escape would throw; the raw path is still useful.
    return tail;
  }
}

export class OneDriveSource {
  readonly id: SourceIdType;
  readonly providerId: ProviderIdType;

  private graph: GraphClientLike;
  private dataCutoff?: Date;
  private attachmentConfig: AttachmentExtractionConfig;
  private extractAttachment?: AttachmentExtractFn;
  private pictures?: SourcePictures;
  private readonly pageDocumentBytes: number;

  constructor(
    getAccessToken: GraphAccessToken,
    sourceId: string,
    providerId: string,
    dataCutoff?: string,
    opts?: OneDriveSourceOptions,
  ) {
    this.graph = opts?.graph ?? new GraphClient(getAccessToken);
    this.id = SourceId(sourceId);
    this.providerId = ProviderId(providerId);
    this.attachmentConfig = opts?.attachmentConfig ?? resolveAttachmentConfig();
    this.extractAttachment = opts?.extractAttachment;
    this.pictures = opts?.pictures;
    this.pageDocumentBytes = opts?.pageDocumentBytes ?? DEFAULT_PAGE_DOCUMENT_BYTES;
    if (dataCutoff) {
      this.dataCutoff = new Date(dataCutoff);
      log.info(`Data cutoff: ${dataCutoff}`);
    }
  }

  async sync(cursor: OneDriveCursor | null): Promise<SyncResult<OneDriveCursor>> {
    const state: OneDriveCursor = cursor ?? { phase: "bootstrap" };
    try {
      // A recovery in progress outranks the phase: the delta stream it would
      // otherwise follow is the one that expired.
      if (state.rewalk) {
        return await this.reWalkPage(state);
      }
      if (
        state.phase === "bootstrap" &&
        ((state.link !== undefined && state.memberIds === undefined) ||
          (state.memberIds !== undefined && this.cutoffWidened(state.contentCutoff)))
      ) {
        return await this.reWalkPage({ ...state, phase: "incremental" });
      }
      if (state.phase === "incremental") {
        return await this.incrementalSync(state);
      }
      return await this.bootstrapSync(state);
    } catch (error) {
      // Mail, Calendar and OneDrive all read through the same account token
      // (see `toConnectionAuthError`), so a dead credential is never a fact
      // about this one file.
      if (error instanceof AuthError) throw toConnectionAuthError(error);
      throw error;
    }
  }

  /**
   * One page of a resync limited to pictures or PDFs. Graph cannot list files
   * by type, so the walk reads the metadata of the whole drive and downloads
   * only the files asked for. It keeps a position of its own and leaves the
   * source's delta link, inventory and fingerprints alone.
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
    const state = (cursor ?? {}) as OneDriveContentCursor;
    const url = state.link ?? DELTA_ROOT;
    const goOnFrom = (next: OneDriveContentCursor) => ({
      cursor: { ...next, ...(state.restarts ? { restarts: state.restarts } : {}) },
      hasMore: true,
    });
    try {
      const page = await this.graph.get<DriveDeltaResponse>(url);
      const done = readPageDone(state.pageDone, url);
      const files = page.value.filter(
        (item) => isDriveFileOf(item, content) && this.withinCutoff(item) && !done.has(item.id),
      );
      const { outcomes, taken } = await readWithinBudget(
        files,
        (file) => {
          signal.throwIfAborted();
          return this.fetchAndNormalize(file, content);
        },
        multipartOutcomeBytes,
        { maxBytes: this.pageDocumentBytes, concurrency: ONEDRIVE_FETCH_CONCURRENCY },
      );
      const read = {
        documents: outcomes.flatMap((o) => (o.kind === "documents" ? o.documents : [])),
        seen: taken,
        failed: outcomes.filter((o) => o.kind === "too-large" || (o.kind === "none" && o.failed))
          .length,
      };
      if (taken < files.length) {
        const ids = [...done, ...files.slice(0, taken).map((file) => file.id)];
        return {
          ...read,
          ...goOnFrom({ ...(state.link ? { link: url } : {}), pageDone: { link: url, ids } }),
        };
      }
      const link = page["@odata.nextLink"];
      return link ? { ...read, ...goOnFrom({ link }) } : { ...read, cursor: {}, hasMore: false };
    } catch (error) {
      if (error instanceof AuthError) throw toConnectionAuthError(error);
      const restarts = state.restarts ?? 0;
      if (error instanceof DeltaExpiredError && state.link && restarts < MAX_REWALK_RESTARTS) {
        log.warn("OneDrive disowned the walk of a limited resync; starting it over");
        return { documents: [], cursor: { restarts: restarts + 1 }, hasMore: true, seen: 0 };
      }
      throw error;
    }
  }

  // ── Bootstrap ──────────────────────────────────────────────────────

  /**
   * Walk `/me/drive/root/delta` one page at a time. Each page advances the
   * cursor by its `@odata.nextLink` until Graph hands back an `@odata.deltaLink`,
   * at which point we flip to the `incremental` phase. The collector drives one
   * page per `sync()` call (returning `hasMore`), so a large drive paginates
   * across ticks without one mega-call.
   */
  private async bootstrapSync(state: OneDriveCursor): Promise<SyncResult<OneDriveCursor>> {
    const url = state.link ?? DELTA_ROOT;
    const cycle = openReadCycle(
      state.cycle,
      state.link !== undefined || state.pageDone !== undefined,
    );
    const page = await this.graph.get<DriveDeltaResponse>(url);

    const seen = { ...(state.seen ?? {}) };
    const memberIds = new Set(state.memberIds ?? []);
    const largeFiles = readMultipartRecord(state.largeFiles);
    const done = readPageDone(state.pageDone, url);
    const { documents, deletedExternalIds, read, finished } = await this.processPage(
      page.value,
      seen,
      memberIds,
      largeFiles,
      done,
    );

    if (!finished) {
      return syncPage<OneDriveCursor>(
        documents,
        {
          phase: "bootstrap",
          link: state.link,
          pageDone: { link: url, ids: [...done, ...read] },
          seen,
          memberIds: [...memberIds],
          ...largeFilesField(largeFiles),
          contentCutoff: this.currentCutoff(),
          inventoryComplete: false,
          lastSnapshotListedAt: state.lastSnapshotListedAt,
          cycle,
        },
        {
          deletedExternalIds,
          hasMore: true,
          progress: { phase: "bootstrap", processed: documents.length },
        },
      );
    }

    const nextLink = page["@odata.nextLink"];
    const deltaLink = page["@odata.deltaLink"];
    const hasMore = !!nextLink;
    const inventoryComplete = !hasMore && typeof deltaLink === "string" && deltaLink.length > 0;
    const presentExternalIds = inventoryComplete ? documentIds(memberIds, largeFiles) : undefined;

    return syncPage<OneDriveCursor>(
      documents,
      {
        phase: hasMore ? "bootstrap" : "incremental",
        link: nextLink ?? deltaLink,
        seen,
        memberIds: [...memberIds],
        ...largeFilesField(largeFiles),
        contentCutoff: this.currentCutoff(),
        inventoryComplete,
        lastSnapshotListedAt: inventoryComplete ? Date.now() : state.lastSnapshotListedAt,
        ...(hasMore ? { cycle } : { atRest: true }),
      },
      {
        deletedExternalIds,
        presentExternalIds,
        membershipCoverage: inventoryComplete ? "all-history" : undefined,
        hasMore,
        frontier: hasMore ? undefined : readCycleFrontier(cycle),
        issues: hasMore ? undefined : this.tooLargeIssues(largeFiles),
        progress: { phase: "bootstrap", processed: documents.length },
      },
    );
  }

  // ── Incremental ────────────────────────────────────────────────────

  /**
   * Follow the persisted `@odata.deltaLink`. On a 410 (`DeltaExpiredError`) the
   * token has aged out; recover with the **bounded re-walk** (`reWalkPage`) —
   * re-enumerate metadata from a fresh `/me/drive/root/delta` but
   * re-download+extract content only for items whose fingerprint changed. NOT a
   * from-zero re-bootstrap (the cursor-recovery rule): unchanged files emit nothing
   * and their existing documents stay intact, so a re-walk never re-extracts
   * the whole drive.
   */
  private async incrementalSync(state: OneDriveCursor): Promise<SyncResult<OneDriveCursor>> {
    const url = state.link;
    if (!url) {
      // A saved ledger still avoids downloading unchanged files when only its
      // continuation token was lost. Rebuild membership into a fresh map.
      if (state.seen !== undefined) return this.reWalkPage({ ...state, inventoryComplete: false });
      // No deltaLink persisted (e.g. a cursor written before incremental was
      // reached) — fall back to a fresh enumeration. Deliberately NOT the
      // re-walk: with no fingerprint map to compare against, every file would
      // read as changed, so the walk's one economy is gone and it becomes a
      // whole-drive extraction wearing a recovery's name.
      return this.bootstrapSync({
        phase: "bootstrap",
        seen: state.seen,
        ...largeFilesField(readMultipartRecord(state.largeFiles)),
      });
    }

    // Only a complete raw-file inventory can certify absence. Fingerprints
    // alone may omit files outside an import cutoff. A wider import window
    // also needs metadata enumeration to discover previously skipped content.
    if (
      state.memberIds === undefined ||
      state.inventoryComplete === false ||
      this.cutoffWidened(state.contentCutoff)
    ) {
      return this.reWalkPage({ ...state, inventoryComplete: false });
    }

    let cycle = openReadCycle(state.cycle, !state.atRest || state.pageDone !== undefined);
    let page: DriveDeltaResponse;
    try {
      page = await this.graph.get<DriveDeltaResponse>(url);
    } catch (error) {
      if (error instanceof DeltaExpiredError) {
        log.warn("Delta token expired — running bounded re-walk");
        return this.reWalkPage(state);
      }
      throw error;
    }

    const seen = { ...(state.seen ?? {}) };
    const memberIds = new Set(state.memberIds ?? []);
    const largeFiles = readMultipartRecord(state.largeFiles);
    const done = readPageDone(state.pageDone, url);
    const { documents, deletedExternalIds, read, finished, unreadable } = await this.processPage(
      page.value,
      seen,
      memberIds,
      largeFiles,
      done,
    );
    if (unreadable) cycle = addCycleGaps(cycle, [UNREADABLE_FILES_GAP]);

    if (!finished) {
      return syncPage<OneDriveCursor>(
        documents,
        {
          phase: "incremental",
          link: url,
          pageDone: { link: url, ids: [...done, ...read] },
          seen,
          memberIds: [...memberIds],
          ...largeFilesField(largeFiles),
          contentCutoff: state.contentCutoff,
          inventoryComplete: true,
          lastSnapshotListedAt: state.lastSnapshotListedAt,
          cycle,
        },
        { deletedExternalIds, hasMore: true },
      );
    }

    const nextLink = page["@odata.nextLink"];
    const deltaLink = page["@odata.deltaLink"];
    const hasMore = !!nextLink;
    const now = Date.now();
    const lastListedAt = state.lastSnapshotListedAt;
    const publish =
      !hasMore &&
      typeof deltaLink === "string" &&
      deltaLink.length > 0 &&
      (lastListedAt === undefined || now < lastListedAt || now - lastListedAt >= 24 * 60 * 60_000);

    return syncPage<OneDriveCursor>(
      documents,
      {
        phase: "incremental",
        link: nextLink ?? deltaLink ?? url,
        seen,
        memberIds: [...memberIds],
        ...largeFilesField(largeFiles),
        contentCutoff: state.contentCutoff,
        inventoryComplete: true,
        lastSnapshotListedAt: publish ? now : lastListedAt,
        ...(hasMore ? { cycle } : { atRest: true }),
      },
      {
        deletedExternalIds,
        hasMore,
        presentExternalIds: publish ? documentIds(memberIds, largeFiles) : undefined,
        membershipCoverage: publish ? "all-history" : undefined,
        issues: hasMore ? undefined : this.tooLargeIssues(largeFiles),
        // Graph ends a change stream with a new delta link, and only then.
        frontier: hasMore ? undefined : readCycleFrontier(cycle, deltaLink && "read-start"),
      },
    );
  }

  /**
   * One page of the bounded re-walk that follows a delta-token expiry.
   *
   * The expired token is exactly the thing that could have told us what changed,
   * so the walk re-enumerates the drive's metadata from scratch and re-downloads
   * content only for items whose fingerprint differs from the map the last good
   * cursor carried. Unchanged files emit nothing — their documents stay as they
   * are — so this is never the from-zero re-bootstrap the cursor-recovery rule
   * forbids.
   *
   * A page per `sync()` call, like every other path here. The collector still
   * drains those pages inside one sync cycle, so the wall-clock is much the
   * same; what changes is that the walk's progress is written to the cursor at
   * every page, so an enumeration interrupted near its end resumes there
   * instead of starting over.
   *
   * Deletions get their own treatment. A from-zero `/me/drive/root/delta`
   * enumerates only the files that currently exist — Graph emits a `deleted`
   * facet solely for changes measured against a token, and the expired token is
   * precisely what is gone. So anything the operator deleted while the stream
   * was down is invisible here as an event and detectable only as an absence.
   * The walk therefore publishes `presentExternalIds` once it has finished: the
   * complete set of ids the drive still holds, which the gateway diffs against
   * what it has stored and deletes the remainder. That is the reviewed
   * snapshot-reconcile path — refused on a partial page by both the collector
   * and the gateway — rather than a tombstone list this source derives on its
   * own. Publishing it before the walk finishes would name a fraction of the
   * drive and delete the rest, which is why it waits for the last page.
   */
  private async reWalkPage(state: OneDriveCursor): Promise<SyncResult<OneDriveCursor>> {
    const savedWalk = state.rewalk;
    const cycle = openReadCycle(state.cycle, savedWalk !== undefined);
    const walk =
      savedWalk && savedWalk.memberIds !== undefined && !this.cutoffWidened(savedWalk.contentCutoff)
        ? { ...savedWalk, contentCutoff: this.currentCutoff() }
        : { seen: {}, memberIds: [], contentCutoff: this.currentCutoff(), total: 0 };
    const memberIds = new Set(walk.memberIds ?? []);
    const prior = { ...(state.seen ?? {}), ...(savedWalk?.seen ?? {}) };

    let page: DriveDeltaResponse;
    try {
      page = await this.graph.get<DriveDeltaResponse>(walk.link ?? DELTA_ROOT);
    } catch (error) {
      if (error instanceof DeltaExpiredError && walk.link) {
        if ((walk.restarts ?? 0) >= MAX_REWALK_RESTARTS) {
          // Every attempt has been disowned, so this is the drive answering
          // badly rather than a race the next try will win. Letting the error
          // out ends the sync and hands the collector its backoff, where
          // restarting again would re-read page one and re-emit its documents
          // for as long as the condition lasts — inside a single sync cycle,
          // since the collector drains `hasMore` without pausing.
          log.error(
            `Re-walk enumeration expired ${walk.restarts} times running — giving up this cycle`,
          );
          throw error;
        }
        // Graph invalidated the enumeration this walk was following. Its
        // `@odata.nextLink` is now permanently dead, and because the walk's
        // resume pointer is persisted, retrying it would fail identically on
        // every tick from here on — the source would never sync again. Start
        // the walk over from the drive root instead. What it had accumulated
        // goes with the link: a set half-collected from an enumeration Graph
        // has disowned is not a set anything may be reconciled against.
        log.warn("Re-walk enumeration expired mid-flight — restarting it from the drive root");
        const { pageDone: _otherPage, ...kept } = state;
        return this.emptyRewalkPage({
          ...kept,
          cycle,
          rewalk: {
            seen: {},
            memberIds: [],
            contentCutoff: this.currentCutoff(),
            total: 0,
            restarts: (walk.restarts ?? 0) + 1,
          },
        });
      }
      throw error;
    }

    const nextSeen = { ...walk.seen };
    const largeFiles = readMultipartRecord(state.largeFiles);
    const deleted = new Set(walk.deleted ?? []);
    const files: DriveItem[] = [];
    let total = walk.total;
    let droppedByCutoff = 0;

    for (const item of page.value) {
      if (item.deleted) {
        deleted.add(item.id);
        memberIds.delete(item.id);
        delete nextSeen[item.id];
        continue;
      }
      if (!item.file) continue; // folder or facet-less root
      memberIds.add(item.id);
      if (!item.name) continue;
      if (!this.withinCutoff(item)) {
        if (prior[item.id] !== undefined) nextSeen[item.id] = prior[item.id];
        droppedByCutoff++;
        continue;
      }
      total++;
      nextSeen[item.id] = fingerprintDriveItem(item);
      // Bounded: re-extract content ONLY for new or changed items. An unchanged
      // file emits nothing and its existing document is left untouched, which is
      // what keeps a recovery from re-downloading the whole drive.
      if (prior[item.id] !== nextSeen[item.id]) files.push(item);
    }

    const pageRead = await this.readFiles(files, largeFiles);
    const { documents } = pageRead;

    if (droppedByCutoff > 0) {
      log.info(`Skipped ${droppedByCutoff} files created before the cutoff, without downloading`);
    }

    if (!pageRead.finished) {
      // The walk stays on this page. A file left unread keeps the fingerprint
      // it had, so it still reads as changed when the page is read again,
      // while a file read now reads as unchanged and is not read twice. The
      // page's files are counted again then, so the count stays where it was.
      for (const file of files.slice(pageRead.read.length)) {
        if (prior[file.id] !== undefined) nextSeen[file.id] = prior[file.id]!;
        else delete nextSeen[file.id];
      }
      return syncPage<OneDriveCursor>(
        documents,
        {
          phase: "incremental",
          link: state.link,
          seen: prior,
          memberIds: state.memberIds,
          ...largeFilesField(largeFiles),
          contentCutoff: state.contentCutoff,
          inventoryComplete: false,
          lastSnapshotListedAt: state.lastSnapshotListedAt,
          cycle,
          rewalk: {
            ...(walk.link ? { link: walk.link } : {}),
            seen: nextSeen,
            memberIds: [...memberIds],
            contentCutoff: walk.contentCutoff,
            deleted: [...deleted],
            total: walk.total,
            ...(walk.restarts ? { restarts: walk.restarts } : {}),
          },
        },
        {
          deletedExternalIds: pageRead.deletedExternalIds,
          hasMore: true,
          progress: { phase: "bootstrap", processed: documents.length },
        },
      );
    }

    const nextLink = page["@odata.nextLink"];
    if (nextLink) {
      log.info(`Bounded re-walk: ${total} files enumerated so far, ${files.length} re-extracted`);
      return syncPage<OneDriveCursor>(
        documents,
        {
          phase: "incremental",
          link: state.link,
          seen: prior,
          memberIds: state.memberIds,
          ...largeFilesField(largeFiles),
          contentCutoff: state.contentCutoff,
          inventoryComplete: false,
          lastSnapshotListedAt: state.lastSnapshotListedAt,
          cycle,
          rewalk: {
            link: nextLink,
            seen: nextSeen,
            memberIds: [...memberIds],
            contentCutoff: walk.contentCutoff,
            deleted: [...deleted],
            total,
            // Carried across pages, or a walk that is disowned once per attempt
            // would reset the count every time it got a page through and never
            // reach the ceiling it exists to hit.
            ...(walk.restarts ? { restarts: walk.restarts } : {}),
          },
        },
        {
          deletedExternalIds: pageRead.deletedExternalIds,
          hasMore: true,
          progress: { phase: "bootstrap", processed: documents.length },
        },
      );
    }

    // A walk that comes back far smaller than the drive was known to be is
    // alarming — a throttled page, a scope narrowed by a re-consent, a drive
    // not yet provisioned all read as mass deletion. It is deliberately not
    // judged here.
    //
    // The tempting move is a coverage floor: refuse to reconcile when the walk
    // found less than some fraction of what was known. It reads as the cautious
    // choice, and it is not, because withholding a snapshot is not a delayed
    // signal — it is an absent one. The gateway is told nothing, so it marks
    // nothing, so no deadline ever runs, and a drive the operator genuinely
    // emptied stays in the index forever with no way back. That is a privacy
    // failure, and it is worse than the mass-delete the floor was guarding
    // against, because at least a wrong deletion is visible.
    //
    // Magnitude is the gateway's judgement in any case: it is the only
    // component that knows how many documents it holds, and it responds by
    // marking absent documents with a deadline and corroborating across reads
    // before removing anything. What this walk owes it is an honest answer
    // about whether the read was complete — which is what the delta-expiry
    // path above provides by discarding its accumulator rather than
    // reconciling from a partial enumeration.
    log.info(`Bounded re-walk complete: ${total} files enumerated`);

    const deltaLink = page["@odata.deltaLink"];
    const inventoryComplete = typeof deltaLink === "string" && deltaLink.length > 0;

    // The files the walk was told were deleted go with every document they
    // had. A file that vanished without a word is not in the inventory, so
    // the inventory names none of its documents and its entry goes too.
    const deletedExternalIds = [
      ...pageRead.deletedExternalIds,
      ...documentIds(deleted, largeFiles),
    ];
    for (const fileId of Object.keys(largeFiles)) {
      if (!memberIds.has(fileId)) delete largeFiles[fileId];
    }

    return syncPage<OneDriveCursor>(
      documents,
      {
        phase: "incremental",
        link: inventoryComplete ? deltaLink : state.link,
        seen: nextSeen,
        memberIds: [...memberIds],
        ...largeFilesField(largeFiles),
        contentCutoff: walk.contentCutoff,
        inventoryComplete,
        lastSnapshotListedAt: inventoryComplete ? Date.now() : state.lastSnapshotListedAt,
        atRest: true,
      },
      {
        deletedExternalIds,
        frontier: readCycleFrontier(cycle),
        presentExternalIds: inventoryComplete ? documentIds(memberIds, largeFiles) : undefined,
        membershipCoverage: inventoryComplete ? "all-history" : undefined,
        issues: this.tooLargeIssues(largeFiles),
        progress: { phase: "bootstrap", processed: documents.length },
      },
    );
  }

  // ── Page processing ────────────────────────────────────────────────

  /**
   * Split one delta page into deletions and to-fetch files, update the `seen`
   * fingerprint map in place, and normalize the files. Folders and the
   * facet-less drive root are skipped (no content). Deletions are signalled by
   * the `deleted` facet.
   *
   * Files in `done` were committed by an earlier call on this same page and
   * are not read again. The files are read until their documents would take
   * the request past the page budget; a file is fingerprinted in `seen` only
   * once read, so one left for the next call is still read then.
   */
  private async processPage(
    items: DriveItem[],
    seen: Record<string, string>,
    memberIds: Set<string>,
    largeFiles: MultipartRecord,
    done: ReadonlySet<string>,
  ): Promise<PageRead> {
    const deletedExternalIds: string[] = [];
    const files: DriveItem[] = [];
    let droppedByCutoff = 0;

    for (const item of items) {
      if (item.deleted) {
        deletedExternalIds.push(...documentIds([item.id], largeFiles));
        delete largeFiles[item.id];
        delete seen[item.id];
        memberIds.delete(item.id);
        continue;
      }
      if (!item.file) continue; // folder or facet-less root
      memberIds.add(item.id);
      if (!item.name) continue;
      if (!this.withinCutoff(item)) {
        // Decided from the delta page's own `createdDateTime`, before any
        // bytes move. The document would be dropped either way, but doing it
        // here is the difference between reading a file's metadata and
        // downloading it, OCR-ing it, and then discarding the result.
        droppedByCutoff++;
        continue;
      }
      if (done.has(item.id)) continue;
      files.push(item);
    }

    if (droppedByCutoff > 0) {
      log.info(`Skipped ${droppedByCutoff} files created before the cutoff, without downloading`);
    }

    const pageRead = await this.readFiles(files, largeFiles);
    for (const file of files.slice(0, pageRead.read.length)) {
      seen[file.id] = fingerprintDriveItem(file);
    }
    return {
      ...pageRead,
      deletedExternalIds: [...deletedExternalIds, ...pageRead.deletedExternalIds],
    };
  }

  /**
   * Read files in order until their documents would take the request past
   * the page budget, and fold what they came to into the documents to send,
   * the stored documents that no longer exist and the cursor's record.
   */
  private async readFiles(
    files: readonly DriveItem[],
    largeFiles: MultipartRecord,
  ): Promise<PageRead> {
    const { outcomes, taken } = await readWithinBudget(
      files,
      (file) => this.fetchAndNormalize(file),
      multipartOutcomeBytes,
      { maxBytes: this.pageDocumentBytes, concurrency: ONEDRIVE_FETCH_CONCURRENCY },
    );
    if (taken < files.length) {
      log.info(
        `OneDrive page is larger than one request carries: committing ${taken} of ${files.length} files and resuming the page`,
      );
    }
    return {
      ...settleMultipartOutcomes(outcomes, largeFiles, ONEDRIVE_MAX_RECORDED_SKIPS),
      read: files.slice(0, taken).map((file) => file.id),
      unreadable: outcomes.some((outcome) => outcome.kind === "none" && outcome.failed),
      finished: taken === files.length,
    };
  }

  /** The most bytes a file read as text may weigh. */
  private textByteCeiling(): number {
    return Math.max(ONEDRIVE_MAX_CONTENT_SIZE, this.attachmentConfig.maxSizeBytes);
  }

  /** The files recorded as too large to read, as the issue an operator sees. */
  private tooLargeIssues(largeFiles: MultipartRecord): SyncIssue[] {
    const count = tooLargeFileCount(largeFiles);
    if (count === 0) return [];
    const mib = Math.round(this.attachmentConfig.maxSizeBytes / (1024 * 1024));
    const many = count !== 1;
    return [
      {
        scope: "item",
        kind: "unknown",
        code: "onedrive-oversized-file",
        count,
        message: `${count >= ONEDRIVE_MAX_RECORDED_SKIPS ? "At least " : ""}${count} file${many ? "s are" : " is"} too large to read and ${many ? "are" : "is"} not indexed: larger than the ${mib} MiB this source downloads.`,
      },
    ];
  }

  /** A page carrying no documents, only the cursor a recovery wants to persist. */
  private emptyRewalkPage(cursor: OneDriveCursor): SyncResult<OneDriveCursor> {
    return syncPage<OneDriveCursor>([], cursor, {
      deletedExternalIds: [],
      hasMore: true,
      progress: { phase: "bootstrap", processed: 0 },
    });
  }

  private currentCutoff(): number | null {
    const cutoff = this.dataCutoff?.getTime();
    return cutoff === undefined || !Number.isFinite(cutoff) ? null : cutoff;
  }

  private cutoffWidened(previous: number | null | undefined): boolean {
    const current = this.currentCutoff();
    return (
      previous === undefined || (previous !== null && (current === null || current < previous))
    );
  }

  /**
   * Whether the item is recent enough to index under the configured cutoff.
   *
   * `createdDateTime` arrives on the delta page, so the question is answerable
   * before the file is fetched — `driveItem` delta takes no server-side filter,
   * which makes this the earliest the cutoff can be applied. An item with no
   * creation time is kept: an unreadable date is not evidence of age.
   */
  private withinCutoff(item: DriveItem): boolean {
    if (!this.dataCutoff) return true;
    if (!item.createdDateTime) return true;
    const created = Date.parse(item.createdDateTime);
    return Number.isNaN(created) || created >= this.dataCutoff.getTime();
  }

  // ── Normalization ──────────────────────────────────────────────────

  /** With `only` pictures, a picture is described without its text being read. */
  private async fetchAndNormalize(
    item: DriveItem,
    only?: ResyncContent,
  ): Promise<MultipartFileOutcome> {
    const fileId = item.id;
    const fileName = item.name;
    const rawMime = item.file?.mimeType;
    if (!fileName || !rawMime) return { kind: "none", fileId };
    // Recover the real type when OneDrive stored a generic MIME for a
    // recognizable extension (e.g. a .pkpass stored as application/octet-stream).
    const mimeType = resolveEffectiveMimeType(fileName, rawMime);
    if (!isProcessable(mimeType, this.attachmentConfig.allowedTypes)) {
      return { kind: "none", fileId };
    }

    // Skip large files before downloading. Both routes are bounded by the
    // attachment config's maxSizeBytes; the text route never by less than
    // ONEDRIVE_MAX_CONTENT_SIZE.
    const sizeCap = this.willUseAttachmentPipeline(mimeType)
      ? this.attachmentConfig.maxSizeBytes
      : this.textByteCeiling();
    if (item.size && item.size > sizeCap) return { kind: "too-large", fileId };

    // `extractContent` returns null or `"failed"` for a permanent no-content outcome and the
    // file is dropped; `"too-large"` for a file past the download ceiling. A
    // *transient* extraction-backend failure throws instead (it does not
    // collapse to null) so the page fails and retries rather than silently
    // dropping the file forever.
    const extracted = await this.extractContent(item, mimeType, only === "pictures");
    if (extracted === "failed") return { kind: "none", fileId, failed: true };
    if (extracted === "too-large") return { kind: "too-large", fileId };
    // A picture worth keeping is a document of its heading alone.
    const pictureOnly = extracted === "picture";
    if (extracted === null || (!pictureOnly && extracted.noText)) return { kind: "none", fileId };
    const textContent = pictureOnly ? "" : extracted.text;

    const path = folderPath(item);
    const headerLines = [
      // The everyday name for the file's type, not its MIME string: the raw
      // type dilutes BM25, reads as machine output in a snippet, and makes
      // "Word documents" as a natural-language filter miss this source.
      `**Type:** ${fileKindName(mimeType)}`,
      path ? `**Folder:** ${path}` : "",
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
      maxChars: ONEDRIVE_MAX_CONTENT_SIZE,
      body: textContent,
      header: headerOf,
    });

    // Hash on the unwrapped extracted text for cross-source dedup — pairs with
    // the same projection on attachment-pipeline producers (Gmail/Outlook/Drive),
    // so the same PDF in OneDrive AND attached to an email links via
    // `duplicate-content`. It is the hash of the whole text and sits on the
    // first document only.
    const extractedContentHash = computeContentHash(textContent);

    const documents = rendered.map(({ externalId, content, continuation, part, parts }) => {
      // Mentions come from the share of the text this document carries, never
      // from the heading above it.
      const people = this.buildPeople(item, content.slice(headerOf(part, parts).length));
      return {
        providerId: this.providerId,
        sourceId: this.id,
        externalId,
        title: partTitle(part, parts),
        content,
        contentHash: computeContentHash(content),
        ...(part === 1 && !pictureOnly ? { extractedContentHash } : {}),
        ...(continuation ? { continuation } : {}),
        metadata: {
          // webUrl → sourceUrl is the same URL Outlook `referenceAttachment`
          // links point at, so the reference graph can auto-resolve
          // email→OneDrive-doc links once both sides exist.
          sourceUrl: item.webUrl ?? undefined,
          tags: [],
          documentType: "file" as const,
          ...(pictureOnly
            ? { lowSignal: true, contentState: "description" as const }
            : extractionContentState(extracted)),
          people: people.length > 0 ? people : undefined,
          extra: {
            // Extractor-emitted extras first (e.g. `ocr`/`ocrPageCount`)
            // so OneDrive carries the same provenance as Drive; own keys override.
            ...(pictureOnly ? {} : extracted.extra),
            mimeType,
            folderPath: path,
            shared: !!item.shared,
            fileSize: item.size,
            ...(!pictureOnly && extracted.pages !== undefined ? { pages: extracted.pages } : {}),
            ...(!pictureOnly && extracted.truncated ? { truncated: true } : {}),
          },
        },
        sourceCreatedAt: item.createdDateTime ?? new Date().toISOString(),
        sourceUpdatedAt: item.lastModifiedDateTime ?? new Date().toISOString(),
      };
    });
    return { kind: "documents", fileId, documents };
  }

  /**
   * Map the file's actors (creator/editor + sharing facet) and content mentions
   * to person mentions. `createdBy`/`lastModifiedBy` are present on EVERY item —
   * the parity fix with Google Drive, whose `owners`/permissions yield an owner
   * for every file; the `shared` facet alone is empty for the user's own
   * (un-shared) files, so relying on it left OneDrive docs with zero
   * owner/author people.
   */
  private buildPeople(item: DriveItem, textContent: string): PersonMention[] {
    const people: PersonMention[] = [];
    const seen = new Set<string>();

    const add = (idn: DriveIdentitySet | undefined, role: PersonMention["role"]): void => {
      const user = idn?.user;
      if (!user) return;
      const email = user.email?.toLowerCase();
      const name = user.displayName ?? undefined;
      // Dedup by email when present (the strong key), else by name. An identity
      // with neither is unusable — skip it.
      const key = email ?? (name ? `name:${name.toLowerCase()}` : undefined);
      if (!key || seen.has(key)) return;
      seen.add(key);
      people.push({ role, name, emails: email ? [email] : undefined });
    };

    add(item.createdBy, "owner");
    add(item.lastModifiedBy, "author");
    add(item.shared?.owner, "owner");
    add(item.shared?.sharedBy, "author");

    for (const email of extractEmailsFromText(textContent)) {
      if (seen.has(email)) continue;
      seen.add(email);
      people.push({ role: "mentioned", emails: [email] });
    }
    for (const phone of extractPhonesFromText(textContent)) {
      people.push({ role: "mentioned", phones: [phone], allowPersonCreation: false });
    }

    return people;
  }

  /**
   * Whether `extractContent` for this MIME type routes through the shared
   * attachment pipeline (PDF / Office / EML) rather than the verbatim-text
   * download path. Picks the right size cap.
   */
  private willUseAttachmentPipeline(mimeType: string): boolean {
    if (isTextMimeType(mimeType)) return false;
    return this.attachmentConfig.allowedTypes.includes(mimeType);
  }

  /** The file's text; `"picture"` for one that held none and is still worth a document. */
  private async extractContent(
    item: DriveItem,
    mimeType: string,
    copyOnly: boolean,
  ): Promise<ExtractionResult | "too-large" | "picture" | "failed" | null> {
    const contentPath = `/me/drive/items/${item.id}/content`;
    try {
      if (isTextMimeType(mimeType)) {
        const ceiling = this.textByteCeiling();
        const bytes = await this.graph.getBytes(contentPath, ceiling);
        if (!bytes || bytes.length > ceiling) return "too-large";
        if (bytes.length === 0) return null;
        return { text: new TextDecoder().decode(bytes), truncated: false };
      }

      // Binary files (PDF, Office, EML, …) — route through the shared attachment
      // pipeline if available and the type is allow-listed.
      if (this.extractAttachment && this.attachmentConfig.enabled) {
        const check = shouldExtractAttachment(mimeType, item.size ?? null, this.attachmentConfig);
        if (!check.extract) return null;

        const bytes = await this.graph.getBytes(contentPath, this.attachmentConfig.maxSizeBytes);
        if (!bytes || bytes.length > this.attachmentConfig.maxSizeBytes) return "too-large";
        if (bytes.length === 0) {
          log.debug(
            `OneDrive item ${item.id} (${mimeType}, advertised ${item.size} bytes) returned empty bytes — treating as failed extraction`,
          );
          return "failed";
        }
        const { result, describe } = await readAttachmentWithPicture(
          { extractAttachment: this.extractAttachment, pictures: this.pictures },
          {
            externalId: item.id,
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
      // A transient extraction-backend failure must NOT collapse to a null drop
      // — that silently omits the file and advances the cursor past it, never to
      // be retried. Re-throw so the page fails and the cursor stays put.
      // A DeltaExpiredError can't arrive here (content paths aren't delta), but
      // an AuthError should propagate too. Permanent failures stay a null drop.
      if (isTransientSyncError(error)) throw error;
      if (error instanceof DeltaExpiredError || error instanceof AuthError) throw error;
      const msg = error instanceof Error ? error.message : String(error);
      log.warn(`Failed to extract content from OneDrive item ${item.id} (${mimeType}): ${msg}`);
      return "failed";
    }
  }
}
