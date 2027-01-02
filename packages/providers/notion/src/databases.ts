// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, toErrorMessage } from "@omnesis/core";
import { APIResponseError, APIErrorCode } from "@notionhq/client";
import { SnapshotEnumeration } from "@omnesis/source-sdk";
import { mapNotionApiError } from "./api-error.js";
import { mapDatabaseToSchema, extractDatabaseTitle, tableNameOf } from "./schema-mapper.js";
import {
  extractRowRecord,
  buildPropertyColumnMap,
  summarizeProperties,
} from "./property-extractor.js";
import {
  databaseExternalId,
  databaseRowToDocument,
  databaseSummaryToDocument,
  extractPageTitle,
  rowExternalId,
} from "./normalizer.js";
import {
  REREADS_PER_PASS,
  UNREAD,
  allDue,
  dueIds,
  failedRead,
  fingerprint,
  hasDue,
  isAboutOneObject,
  isFullPage,
  isNoAnswer,
  isTrashed,
  lookUpPage,
  markStale,
  plainId,
  sameEdit,
  staleIds,
  standingOf,
  unreadableIssues,
  type Ledger,
} from "./ledger.js";
import {
  INCREMENTAL_MARGIN_MS,
  MISSING_SNAPSHOT_INTERVAL_MS,
  SNAPSHOT_INTERVAL_MS,
  isSnapshotDue,
} from "./snapshot-state.js";
import {
  isInaccessibleNotionError,
  isNotionValidationError,
  mayHoldMoreValues,
  type NotionClient,
  type PageContent,
} from "./client.js";
import { propertyFiles } from "./files.js";
import { Holders, type Place } from "./holders.js";
import { StepLimit } from "./step-limit.js";
import type { AttachedFiles, FileBudget, NotionFileReader } from "./file-reader.js";
import type {
  NotionDatabasesCursor,
  DatabaseMeta,
  DatabaseWalk,
  UserMap,
  SkippedDatabase,
} from "./types.js";
import type {
  PageObjectResponse,
  DataSourceObjectResponse,
} from "@notionhq/client/build/src/api-endpoints.js";
import type {
  SnapshotClaim,
  StructuredSyncResult,
  SyncFrontier,
  SyncOptions,
  TableWrite,
} from "@omnesis/source-sdk";
import type { ProviderId, SourceId, DocumentInput, SyncIssue } from "@omnesis/types";

const log = createLogger("source:notion-databases");

// ── Tunables ───────────────────────────────────────────────────────

/**
 * Up to this many rows a database is listed in full on every pass, a hundred
 * rows to a request, which shows a row that was deleted, restored or moved and
 * a formula that changed. A larger one is asked for its edited rows, and
 * listed in full when a snapshot is due.
 */
const FULL_LISTING_ROWS = 10_000;

/**
 * Rows of one listing page whose own page is read again though nobody edited
 * them: a formula, a rollup or a related title changed. A formula that holds
 * the current time changes on every pass, so the rest wait.
 */
const RECOMPUTED_READS_PER_PAGE = 25;

// Backoff schedule for databases that returned 404/403 (transiently
// unshared, archived parent, permission propagation lag). After N
// consecutive failures, wait this many ms before retrying. Capped at the
// last entry — never permanent.
const SKIP_BACKOFF_MS = [
  60 * 60 * 1000, // 1h after 1st failure
  6 * 60 * 60 * 1000, // 6h after 2nd
  24 * 60 * 60 * 1000, // 24h after 3rd+
];

/**
 * How long a database Notion answers "not found" for is followed. By then the
 * gateway has deleted it, or its snapshots have failed for a week.
 */
const FORGET_MISSING_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Why a rewalk that started behind an incomplete discovery cannot vouch for
 * the workspace. The database is missing from the list that says what
 * "everything" is, so no per-database gap can carry it.
 */
const DISCOVERY_HOLE_REASON =
  "Notion did not describe every database, so at least one never entered the database list";

function computeSkipBackoff(failures: number): number {
  const idx = Math.min(failures - 1, SKIP_BACKOFF_MS.length - 1);
  return SKIP_BACKOFF_MS[Math.max(0, idx)]!;
}

function isFullDatabase(result: unknown): result is DataSourceObjectResponse {
  return (
    typeof result === "object" &&
    result !== null &&
    "properties" in result &&
    (result as { object?: string }).object === "data_source"
  );
}

/**
 * Transient Notion-side / network failures that the retry-aware client
 * already gave up on. Rather than letting a 500 on DB N kill the entire
 * multi-DB sync (and lose the work for DBs 1..N-1), we mark the offending
 * DB as skipped with backoff and let `recordSkipAndAdvance` move on. The
 * next sync cycle will retry the skipped DB after its cooldown.
 */
function isTransientServerError(err: unknown): boolean {
  if (APIResponseError.isAPIResponseError(err)) {
    // Anything else from the SDK is non-transient (validation, auth, …)
    // and should still throw.
    return (
      err.code === APIErrorCode.InternalServerError || err.code === APIErrorCode.ServiceUnavailable
    );
  }
  // Non-SDK errors thrown from withRetry — fetch failures, timeouts, etc.
  // Recognise by message shape (the SDK doesn't preserve a clean error type).
  if (err instanceof Error) {
    const msg = err.message;
    if (/status: 5\d\d/i.test(msg)) return true;
    if (/timeout|timed out/i.test(msg)) return true;
    if (/ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(msg)) return true;
  }
  return false;
}

/** Whether a database that failed this way is left for later while the rest goes on. */
function isSkippable(err: unknown): boolean {
  return isAboutOneObject(err) || isTransientServerError(err);
}

export class NotionDatabasesSource {
  private client: NotionClient;
  private sourceId: SourceId;
  private providerId: ProviderId;
  private dataCutoff?: string;
  private userMap?: UserMap;
  private selfUserId?: string;
  private now: () => number;
  private files?: NotionFileReader;
  private readonly movedIn: Set<string>;
  private readonly holders: Holders;
  /** The rows the sync under way has taken on to read again. */
  private claimed: string[] = [];
  private readonly fullListingRows: number;
  private readonly rereadsPerPass: number;
  /** Titles of the rows seen so far, by id, to name what a relation points at. */
  private readonly titles = new Map<string, string>();
  /** The rows that show each row's title, as the table and id of each, by its id. */
  private readonly relatedFrom = new Map<string, Map<string, string>>();

  constructor(
    client: NotionClient,
    sourceId: SourceId,
    providerId: ProviderId,
    dataCutoff?: string,
    userMap?: UserMap,
    opts: {
      nowFn?: () => number;
      selfUserId?: string;
      /** Reads the files in the rows' properties; without it rows only name them. */
      files?: NotionFileReader;
      /** Data sources the pages source has seen a page move into. */
      movedIn?: Set<string>;
      /** Which page or row shows which; shared with the pages source. */
      holders?: Holders;
      /** Instead of `FULL_LISTING_ROWS`, for tests. */
      fullListingRows?: number;
      /** Instead of `REREADS_PER_PASS`, for tests. */
      rereadsPerPass?: number;
    } = {},
  ) {
    this.client = client;
    this.sourceId = sourceId;
    this.providerId = providerId;
    this.dataCutoff = dataCutoff;
    this.userMap = userMap;
    this.selfUserId = opts.selfUserId;
    this.now = opts.nowFn ?? Date.now;
    this.files = opts.files;
    this.movedIn = opts.movedIn ?? new Set();
    this.holders = opts.holders ?? new Holders();
    this.fullListingRows = opts.fullListingRows ?? FULL_LISTING_ROWS;
    this.rereadsPerPass = opts.rereadsPerPass ?? REREADS_PER_PASS;
  }

  /** Read every row's files again from the next sync on. */
  startOver(): void {
    this.files?.startOver();
  }

  /**
   * The collector reads this call's failures to decide a source's state, so
   * every escaping error carries its classification rather than leaving the
   * collector to infer one from Notion's prose.
   */
  async syncStructured(
    cursor: NotionDatabasesCursor | null,
    opts?: SyncOptions,
  ): Promise<StructuredSyncResult<NotionDatabasesCursor>> {
    this.claimed = [];
    try {
      const budget = await this.files?.begin(opts?.run);
      const result = await this.runSyncStructured(cursor, budget, opts?.signal);
      if (!this.files || !budget || result.hasMore) return result;
      if (result.presentExternalIds) await this.files.retain(result.presentExternalIds);
      if (!this.files.active) return result;
      // A snapshot names the documents as its walk found them, so the files
      // that waited are left to the next cycle rather than added behind it.
      const waited =
        result.presentExternalIds || result.presentClaims
          ? { documents: [], deletedExternalIds: [] }
          : await this.readWaitingFiles(result.cursor.databases, budget, opts?.signal);
      return {
        ...result,
        documents: [...(result.documents ?? []), ...waited.documents],
        deletedExternalIds: [...(result.deletedExternalIds ?? []), ...waited.deletedExternalIds],
        issues: [...(result.issues ?? []), ...this.files.issues()],
      };
    } catch (err) {
      this.holders.giveBack(this.claimed);
      if (opts?.signal?.aborted) throw err;
      throw mapNotionApiError(err);
    }
  }

  /** A row as its document, with the documents of its files. */
  private async renderRow(
    page: PageObjectResponse,
    content: PageContent,
    db: DatabaseMeta,
    budget: FileBudget | undefined,
    signal: AbortSignal | undefined,
  ): Promise<AttachedFiles> {
    await this.learnRelatedTitles(page, signal);
    const names = { users: this.userMap, titles: this.titles };
    const rowDoc = databaseRowToDocument(
      page,
      Object.entries(summarizeProperties(page, names)).map(([name, value]) => ({ name, value })),
      db.title,
      this.sourceId,
      this.providerId,
      this.userMap,
      {
        selfUserId: this.selfUserId,
        databaseId: db.id,
        dataSourceId: db.dataSourceId,
        body: content,
      },
    );
    const parent = { ...rowDoc, partitionKey: db.id };
    if (!this.files || !budget) return { parent, documents: [], deletedExternalIds: [] };
    return this.files.attach(
      parent,
      {
        notionId: page.id,
        editedAt: page.last_edited_time,
        files: [...propertyFiles(page), ...content.files],
        complete: content.complete,
      },
      budget,
      signal,
    );
  }

  /**
   * Read the rows whose files wait for their turn or another attempt. A file's
   * address expires, so its row is read again for a fresh one. Nothing here
   * fails the sync, whose own rows are already read.
   */
  private async readWaitingFiles(
    databases: readonly DatabaseMeta[],
    budget: FileBudget,
    signal: AbortSignal | undefined,
  ): Promise<Pick<AttachedFiles, "documents" | "deletedExternalIds">> {
    const files = this.files!;
    const documents: DocumentInput[] = [];
    const deletedExternalIds: string[] = [];
    for (const { parentId, notionId } of files.waiting()) {
      if (!files.hasRoom(budget)) break;
      signal?.throwIfAborted();
      try {
        const page = await this.client.getPage(notionId);
        const db = isFullPage(page) ? this.homeOf(page, databases) : undefined;
        if (!isFullPage(page) || !db || isTrashed(page) || this.isTooOld(page)) {
          await files.postpone(parentId);
          continue;
        }
        const whole = mayHoldMoreValues(page) ? await this.client.completeProperties(page) : page;
        const content = await this.client.getPageContent(page.id);
        const read = await this.renderRow(whole, content, db, budget, signal);
        documents.push(read.parent, ...read.documents);
        deletedExternalIds.push(...read.deletedExternalIds);
      } catch (err) {
        if (signal?.aborted) throw err;
        if (!isInaccessibleNotionError(err)) {
          log.warn(`Files that wait are left for the next sync: ${toErrorMessage(err)}`);
          break;
        }
        await files.postpone(parentId);
      }
    }
    return { documents, deletedExternalIds };
  }

  /** The database a row is in, among those this pass reads. */
  private homeOf(
    page: PageObjectResponse,
    databases: readonly DatabaseMeta[],
  ): DatabaseMeta | undefined {
    const { parent } = page;
    if (parent.type === "data_source_id") {
      const { data_source_id: id, database_id: databaseId } = parent;
      return databases.find((db) =>
        db.dataSourceId ? db.dataSourceId === id : db.id === databaseId,
      );
    }
    if (parent.type === "database_id") return databases.find((db) => db.id === parent.database_id);
    return undefined;
  }

  /** Notion gives a relation as ids. Look up the titles that are not known yet. */
  private async learnRelatedTitles(
    page: PageObjectResponse,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const related = Object.values(page.properties).flatMap((property) =>
      property.type === "relation" ? property.relation.map(({ id }) => plainId(id)) : [],
    );
    for (const id of new Set(related)) {
      if (this.titles.has(id)) continue;
      signal?.throwIfAborted();
      const found = await lookUpPage(this.client, id);
      // One Notion did not answer for is asked about again next time.
      if (found.kind === "exists") this.titles.set(id, extractPageTitle(found.page));
      else if (found.kind !== "unknown") this.titles.set(id, "");
    }
  }

  /**
   * Note which rows a listed row names, and have those that name it read again
   * when it was renamed, which Notion does not count as an edit of them.
   */
  private followTitles(
    page: PageObjectResponse,
    table: string,
    ledger: Ledger,
    others: Record<string, Ledger>,
  ): void {
    const id = plainId(page.id);
    for (const property of Object.values(page.properties)) {
      if (property.type !== "relation") continue;
      for (const related of property.relation) {
        const key = plainId(related.id);
        const from = this.relatedFrom.get(key) ?? new Map<string, string>();
        this.relatedFrom.set(key, from.set(id, table));
      }
    }
    const before = this.titles.get(id);
    const title = extractPageTitle(page);
    this.titles.set(id, title);
    if (before === undefined || before === title) return;
    for (const [row, home] of this.relatedFrom.get(id) ?? []) {
      if (home === table) markStale(ledger, row);
      else if (others[home]) markStale((others[home] = { ...others[home] }), row);
    }
  }

  private isTooOld(page: PageObjectResponse): boolean {
    return this.dataCutoff !== undefined && page.created_time < this.dataCutoff;
  }

  private async runSyncStructured(
    cursor: NotionDatabasesCursor | null,
    budget: FileBudget | undefined,
    signal: AbortSignal | undefined,
  ): Promise<StructuredSyncResult<NotionDatabasesCursor>> {
    if (!cursor) {
      return this.discoverPhase({
        phase: "discover",
        databases: [],
        currentDbIndex: 0,
        passStartedAt: new Date(this.now()).toISOString(),
      });
    }
    if (cursor.phase === "discover") {
      return this.discoverPhase(cursor);
    }
    if (cursor.phase === "sync-db") {
      return this.syncDbPhase(cursor, budget, signal);
    }
    // phase === "done": a new pass, which lists the databases first.
    return this.discoverPhase({
      ...cursor,
      phase: "discover",
      passStartedAt: new Date(this.now()).toISOString(),
      // Of a database named twice the last one counts, which is the newer.
      previousDatabases: [
        ...new Map(
          [...(cursor.previousDatabases ?? []), ...cursor.databases].map((db) => [db.id, db]),
        ).values(),
      ],
      databases: [],
      currentDbIndex: 0,
      discoveryCursor: undefined,
      discoveryIncomplete: undefined,
    });
  }

  // ── Discovery Phase ─────────────────────────────────────────────────

  private async discoverPhase(
    cursor: NotionDatabasesCursor | null,
  ): Promise<StructuredSyncResult<NotionDatabasesCursor>> {
    const currentCursor: NotionDatabasesCursor = cursor ?? {
      phase: "discover",
      databases: [],
      currentDbIndex: 0,
    };

    let response;
    try {
      response = await this.client.searchDatabases(currentCursor.discoveryCursor);
    } catch (err) {
      if (!currentCursor.discoveryCursor || !isNotionValidationError(err)) throw err;
      log.warn("Notion no longer accepts the saved place in the list of databases; starting over");
      // The second time in a row, the next sync does.
      const hasMore = !currentCursor.discoveryStartedOver;
      return {
        cursor: {
          ...currentCursor,
          databases: [],
          discoveryCursor: undefined,
          discoveryIncomplete: undefined,
          discoveryStartedOver: hasMore || undefined,
        },
        hasMore,
      };
    }

    const found: DatabaseMeta[] = [...currentCursor.databases];

    let undescribedDatabases = 0;
    for (const result of response.results) {
      if (!isFullDatabase(result)) {
        // A database Notion acknowledged but would not describe never enters
        // the walk list, so a later rewalk cannot even know it is missing. It
        // is a hole in the enumeration, not an absence.
        undescribedDatabases++;
        continue;
      }

      // Skip archived or trashed databases
      if (isTrashed(result)) continue;
      found.push(metaOf(result));
    }

    if (response.has_more && response.next_cursor) {
      // More databases to discover
      const newCursor: NotionDatabasesCursor = {
        ...currentCursor,
        phase: "discover",
        databases: found,
        discoveryCursor: response.next_cursor,
        discoveryIncomplete: this.carryDiscoveryHole(currentCursor, undescribedDatabases),
      };

      log.info(`Discovered ${found.length} databases so far (has more)`);

      return {
        cursor: newCursor,
        hasMore: true,
      };
    }

    // Discovery complete — transition to sync-db
    const newDatabases = await this.nameDataSources(found, currentCursor.previousDatabases ?? []);
    log.info(`Discovery complete: ${newDatabases.length} databases found`);

    const discoveryHole =
      response.has_more ||
      response.request_status?.type === "incomplete" ||
      this.carryDiscoveryHole(currentCursor, undescribedDatabases) === true;
    const gone = await this.settleAbsentDatabases(currentCursor, newDatabases, discoveryHole);
    const known = new Set(newDatabases.map((d) => d.id));
    const now = this.now();
    const { rows } = gone;
    // The first pass has the pages read anyway.
    if (currentCursor.lastSyncTime !== undefined) {
      await this.touchHolders(currentCursor.previousDatabases ?? [], newDatabases, gone.unsettled);
    }
    for (const [table, ledger] of Object.entries(rows)) {
      const stale = this.holders.claim((id) => ledger[id] !== undefined);
      if (stale.length === 0) continue;
      this.claimed.push(...stale);
      rows[table] = { ...ledger };
      for (const id of stale) markStale(rows[table], id);
    }
    const missingSince: Record<string, string> = {};
    for (const id of [...(currentCursor.missingDatabaseIds ?? []), ...gone.missing]) {
      if (known.has(id)) continue;
      const since = currentCursor.missingSince?.[id] ?? new Date(now).toISOString();
      if (now - Date.parse(since) < FORGET_MISSING_MS) missingSince[id] = since;
      else delete rows[tableNameOf(id)];
    }
    const missingDatabaseIds = Object.keys(missingSince);
    const removal = {
      ...(gone.deletedExternalIds.length > 0
        ? { deletedExternalIds: gone.deletedExternalIds }
        : {}),
      ...(gone.analytics.length > 0 ? { analytics: gone.analytics } : {}),
    };

    if (newDatabases.length === 0) {
      // Through `finishRewalk` like every other exit to `done`. A rewalk that
      // was in flight when discovery came back empty would otherwise reach a
      // terminal cursor still believing it was mid-rewalk, holding an
      // accumulator nothing would ever read or clear.
      const finished = this.finishRewalk({
        ...currentCursor,
        phase: "done",
        databases: [],
        currentDbIndex: 0,
        inSnapshotMode: true,
        missingDatabaseIds,
        missingSince,
        rows,
        summaryHashes: undefined,
        skippedDbs: undefined,
        previousDatabases: gone.unsettled,
        unsettledSince: gone.unsettledSince,
        snapshot: discoveryHole ? { blindSpot: DISCOVERY_HOLE_REASON } : {},
        discoveryCursor: undefined,
        discoveryStartedOver: undefined,
        discoveryIncomplete: discoveryHole || undefined,
      });
      return {
        cursor: finished.cursor,
        hasMore: false,
        presentExternalIds: finished.presentExternalIds,
        ...(finished.presentExternalIds !== undefined
          ? { membershipCoverage: "all-history" as const }
          : {}),
        presentClaims: finished.presentClaims,
        ...removal,
        analytics: [...(removal.analytics ?? []), ...(finished.analytics ?? [])],
        // A workspace without databases has nothing to withhold.
        issues: discoveryHole || missingDatabaseIds.length > 0 ? finished.issues : [],
      };
    }

    // Trim summaryHashes / skippedDbs to only databases that still exist —
    // entries for deleted DBs would otherwise grow forever.
    const trimmedSummaryHashes = trimMap(currentCursor.summaryHashes, known);
    const trimmedSkippedDbs = trimMap(currentCursor.skippedDbs, known);

    // Once a day the turn of every row comes to be read again, and every row
    // is written again. Everything is named to the gateway once a day too, and
    // more often while a database is missing or cannot be read.
    const everythingIsDue = isSnapshotDue(currentCursor.lastReadAt, SNAPSHOT_INTERVAL_MS, now);
    const inSnapshotMode =
      everythingIsDue ||
      Boolean(currentCursor.inSnapshotMode) ||
      gone.missing.length > 0 ||
      isSnapshotDue(
        currentCursor.lastSnapshotAt,
        missingDatabaseIds.length > 0 || trimmedSkippedDbs || discoveryHole
          ? MISSING_SNAPSHOT_INTERVAL_MS
          : SNAPSHOT_INTERVAL_MS,
        now,
      );
    if (discoveryHole && inSnapshotMode) {
      log.warn(
        "Discovery could not describe at least one database — the rewalk starting now cannot " +
          "enumerate it, so its snapshot will be withheld.",
      );
    }

    // The smallest first, so that a large one does not use up the rereads of
    // every pass while the others wait.
    const sizeOf = ({ id }: DatabaseMeta) => Object.keys(rows[tableNameOf(id)] ?? {}).length;
    const sizes = new Map(newDatabases.map((db) => [db, sizeOf(db)]));
    newDatabases.sort((a, b) => sizes.get(a)! - sizes.get(b)!);

    const syncCursor: NotionDatabasesCursor = {
      phase: "sync-db",
      databases: newDatabases,
      missingDatabaseIds,
      missingSince,
      previousDatabases: gone.unsettled,
      unsettledSince: gone.unsettledSince,
      currentDbIndex: 0,
      lastSyncTime: currentCursor.lastSyncTime,
      passStartedAt: currentCursor.passStartedAt,
      discoveryCursor: undefined,
      skippedDbs: trimmedSkippedDbs,
      summaryHashes: everythingIsDue ? undefined : trimmedSummaryHashes,
      lastSnapshotAt: currentCursor.lastSnapshotAt,
      lastReadAt: everythingIsDue ? new Date(now).toISOString() : currentCursor.lastReadAt,
      rereadsLeft: this.rereadsPerPass,
      relist: [
        ...new Set([
          ...(currentCursor.relist ?? []).filter((id) => known.has(id)),
          ...newDatabases
            .filter(({ dataSourceId }) => dataSourceId && this.movedIn.has(dataSourceId))
            .map(({ id }) => id),
        ]),
      ],
      inSnapshotMode,
      // A rewalk starting behind a discovery that could not describe every
      // database it was handed is already incomplete on its first step: the
      // database it is missing is missing from the list that says what
      // "everything" is, so no partition can carry it.
      snapshot: inSnapshotMode
        ? discoveryHole
          ? { blindSpot: DISCOVERY_HOLE_REASON }
          : {}
        : undefined,
      discoveryIncomplete: discoveryHole || undefined,
      rows: everythingIsDue
        ? Object.fromEntries(
            // A large database, or one out of reach, first ends the turns it is at.
            Object.entries(rows).map(([table, ledger]) => [
              table,
              hasDue(ledger) ? ledger : allDue(ledger),
            ]),
          )
        : rows,
    };

    return {
      cursor: syncCursor,
      hasMore: true,
      ...removal,
    };
  }

  /**
   * Give each data source the id its table and documents are named after. A
   * database nearly always holds one, which goes by the database's own id. Of
   * several the first does, and the others go by their own. A data source keeps
   * the id it has had, whatever the listing leaves out today.
   */
  private async nameDataSources(
    found: readonly DatabaseMeta[],
    previous: readonly DatabaseMeta[],
  ): Promise<DatabaseMeta[]> {
    const names = new Map<string, string>();
    const taken = new Set<string>();
    for (const { id, dataSourceId } of previous) {
      if (!dataSourceId || taken.has(id)) continue;
      names.set(dataSourceId, id);
      taken.add(id);
    }
    const unnamed = new Map<string, DatabaseMeta[]>();
    for (const db of found) {
      if (!db.dataSourceId || names.has(db.dataSourceId)) continue;
      unnamed.set(db.id, [...(unnamed.get(db.id) ?? []), db]);
    }
    for (const [databaseId, members] of unnamed) {
      let first = members[0]!.dataSourceId;
      if (members.length > 1) {
        try {
          const order = await this.client.getDataSourceIds(databaseId);
          first = order.find((id) => members.some((db) => db.dataSourceId === id)) ?? first;
        } catch (err) {
          if (!isAboutOneObject(err)) throw err;
        }
      }
      for (const { dataSourceId } of members) {
        if (!dataSourceId) continue;
        const own = dataSourceId !== first || taken.has(databaseId);
        names.set(dataSourceId, own ? dataSourceId : databaseId);
      }
    }
    return found.map((db) => ({ ...db, id: names.get(db.dataSourceId ?? "") ?? db.id }));
  }

  /** Have the pages read again that show a database which came, went, moved or was renamed. */
  private async touchHolders(
    before: readonly DatabaseMeta[],
    now: readonly DatabaseMeta[],
    unsettled: readonly DatabaseMeta[] = [],
  ): Promise<void> {
    const old = new Map(before.map((db) => [db.id, db]));
    for (const db of now) {
      const was = old.get(db.id);
      old.delete(db.id);
      if (was && was.title === db.title && isSamePlace(was.place, db.place)) continue;
      await this.holders.changed(this.client, db.id, db.place);
    }
    for (const { id } of unsettled) old.delete(id);
    for (const db of old.values()) await this.holders.changed(this.client, db.id, db.place);
  }

  /**
   * Find out what became of the databases the discovery no longer lists, and
   * put those that are there all the same back on the list, as right after a
   * move. One in the trash is deleted now with its rows. One Notion does not
   * find is left to the snapshots. While no discovery is complete there are none
   * that could delete it, so it is deleted once it has stayed away for a week.
   */
  private async settleAbsentDatabases(
    cursor: NotionDatabasesCursor,
    databases: DatabaseMeta[],
    incomplete: boolean,
  ) {
    const rows = { ...cursor.rows };
    const missing: string[] = [];
    const unsettled: DatabaseMeta[] = [];
    const unsettledSince: Record<string, string> = {};
    const deletedExternalIds: string[] = [];
    const analytics: TableWrite[] = [];
    const listed = new Set(databases.map((db) => db.id));
    const before = new Map(cursor.previousDatabases?.map((db) => [db.id, db]));
    for (const db of before.values()) {
      if (listed.has(db.id) || cursor.missingDatabaseIds?.includes(db.id)) continue;
      const table = tableNameOf(db.id);
      let found;
      let gone = false;
      try {
        found = await this.client.getDatabase(db.id, db.dataSourceId);
      } catch (err) {
        if (isInaccessibleNotionError(err)) {
          if (!incomplete) {
            missing.push(db.id);
            // The empty record keeps the table in the snapshots.
            if (rows[table]) rows[table] = {};
            continue;
          }
          const since = cursor.unsettledSince?.[db.id] ?? new Date(this.now()).toISOString();
          if (this.now() - Date.parse(since) < FORGET_MISSING_MS) {
            unsettled.push(db);
            unsettledSince[db.id] = since;
            continue;
          }
          gone = true;
        } else if (!isSkippable(err)) throw err;
      }
      if (!gone && (!found || !isFullDatabase(found) || !isTrashed(found))) {
        databases.push(db);
        continue;
      }
      const ids = Object.keys(rows[table] ?? {});
      const emptyOnRecord = rows[table] !== undefined && ids.length === 0;
      delete rows[table];
      // A row that was moved to another database before keeps its document.
      const elsewhere = new Set(Object.values(rows).flatMap((ledger) => Object.keys(ledger)));
      log.info(
        `Db "${db.title}" is ${gone ? "gone" : "in the trash"}: deleting it and its ${ids.length} rows`,
      );
      deletedExternalIds.push(
        databaseExternalId(db.id),
        ...ids.filter((id) => !elsewhere.has(id)).flatMap((id) => this.documentsOfRow(id)),
      );
      if (ids.length > 0) {
        analytics.push({ tableName: table, records: [], deletedKeys: ids.map((id) => ({ id })) });
      } else if (emptyOnRecord) {
        // Its table may hold rows an earlier version left no record of, which
        // the snapshots delete by naming none.
        missing.push(db.id);
        rows[table] = {};
      }
    }
    return {
      rows,
      missing,
      unsettled: unsettled.length > 0 ? unsettled : undefined,
      unsettledSince: unsettled.length > 0 ? unsettledSince : undefined,
      deletedExternalIds,
      analytics,
    };
  }

  /** The documents a row has: its own and those of its files. */
  private documentsOfRow(id: string): string[] {
    const externalId = rowExternalId(id);
    return [externalId, ...(this.files?.presentIds(externalId) ?? [])];
  }

  // ── Sync Db Phase ─────────────────────────────────────────────

  private async syncDbPhase(
    cursor: NotionDatabasesCursor,
    budget: FileBudget | undefined,
    signal: AbortSignal | undefined,
  ): Promise<StructuredSyncResult<NotionDatabasesCursor>> {
    const db = cursor.databases[cursor.currentDbIndex];
    if (!db) {
      return this.transitionToDone(cursor);
    }

    // Skip-list short-circuit: if this DB is in backoff and the cooldown
    // has not elapsed, advance immediately. If it has elapsed, drop the
    // entry and give the DB a fresh attempt.
    const skipEntry = cursor.skippedDbs?.[db.id];
    if (skipEntry) {
      const retryAfterMs = new Date(skipEntry.retryAfter).getTime();
      if (this.now() < retryAfterMs) {
        log.warn(
          `Skipping db "${db.title}" (${db.id}) — in backoff until ${skipEntry.retryAfter} (${skipEntry.failures} failures, last: ${skipEntry.lastError})`,
        );
        return this.advanceToNextDb(
          this.gapDatabase(cursor, db.id, `in backoff until ${skipEntry.retryAfter}`),
        );
      }
    }

    // Fetch the full database schema
    let dbResponse;
    try {
      dbResponse = await this.client.getDatabase(db.id, db.dataSourceId);
    } catch (err) {
      if (isSkippable(err)) {
        // Transient 5xx / network errors get the same skip-with-backoff
        // treatment as 404s — the next sync retries this DB after the
        // cooldown rather than failing the entire multi-DB sync and
        // losing the work for DBs 1..N-1.
        return this.recordSkipAndAdvance(cursor, db, err, "retrieve");
      }
      throw err;
    }
    if (!isFullDatabase(dbResponse)) {
      log.warn(`Db ${db.id} is not accessible, skipping`);
      return this.advanceToNextDb(
        this.gapDatabase(cursor, db.id, "Notion returned it as a partial object"),
      );
    }

    const fullDb = dbResponse;
    const schema = mapDatabaseToSchema(fullDb, db.id);
    const title = extractDatabaseTitle(fullDb);
    const propertyColumnMap = buildPropertyColumnMap(fullDb);

    const summaryDoc = databaseSummaryToDocument(
      fullDb,
      schema,
      this.sourceId,
      this.providerId,
      this.userMap,
      this.selfUserId,
      db.id,
    );
    const ledger: Ledger = { ...cursor.rows?.[schema.tableName] };
    /** The ledgers of the other databases, without this one's. */
    const otherRows = { ...cursor.rows };
    delete otherRows[schema.tableName];
    const walk: DatabaseWalk = { ...(cursor.walk ?? { full: false }) };
    if (!cursor.walk) {
      walk.changed = cursor.summaryHashes?.[db.id] !== summaryDoc.contentHash;
      walk.full =
        walk.changed ||
        Boolean(cursor.inSnapshotMode) ||
        cursor.lastSyncTime === undefined ||
        skipEntry !== undefined ||
        cursor.rows?.[schema.tableName] === undefined ||
        cursor.relist?.includes(db.id) === true ||
        Object.keys(ledger).length <= this.fullListingRows;
    }

    // The rows of one page of the listing; none are left to list once what the
    // listing left out is being looked up.
    let response: Awaited<ReturnType<NotionClient["queryDatabase"]>> | undefined;
    try {
      if (!walk.settling) {
        response = await this.client.queryDatabase(
          db.id,
          cursor.dbPageCursor,
          walk.full ? undefined : applyIncrementalMargin(cursor.lastSyncTime),
          db.dataSourceId,
          walk.createdFrom,
        );
      }
    } catch (err) {
      if (cursor.dbPageCursor && !walk.startedOver && isNotionValidationError(err)) {
        // Notion forgets where a listing was after a while. The database is
        // listed from the start, and what was read stays read. If that happens
        // again the database waits like one that cannot be listed.
        log.warn(`Db "${db.title}": the saved place in its rows has expired; listing it again`);
        return {
          cursor: {
            ...cursor,
            dbPageCursor: undefined,
            listedRows: undefined,
            handledRows: undefined,
            walk: { ...walk, createdFrom: undefined, startedOver: true },
          },
          hasMore: true,
        };
      }
      if (isSkippable(err)) return this.recordSkipAndAdvance(cursor, db, err, "query");
      throw err;
    }

    const records: Record<string, unknown>[] = [];
    const documents: DocumentInput[] = [];
    const deletedExternalIds: string[] = [];
    let nextSummaryHash: string | undefined;
    // Snapshot accumulator for THIS page — added to this database's partition
    // of the rewalk's enumeration below. We collect every row + summary
    // external_id we see so the gateway can diff against its known set on
    // rewalk completion.
    const snapshotIdsThisPage: string[] = [];
    /** Rows that exist, by their id in the analytics table. */
    const listedRows: string[] = [];
    const limit = new StepLimit();
    let rereadsLeft = cursor.rereadsLeft ?? 0;

    // Emit summary document on the first page of each database — but only
    // when the schema/title has actually changed since we last emitted it.
    if (!cursor.dbPageCursor && !cursor.emittedSummary) {
      // Track the summary's externalId for the snapshot regardless of
      // whether we re-emit the doc this cycle — it's a "currently
      // present" anchor for this DB.
      if (cursor.inSnapshotMode) {
        snapshotIdsThisPage.push(summaryDoc.externalId);
      }
      if (cursor.summaryHashes?.[db.id] !== summaryDoc.contentHash) {
        documents.push({ ...summaryDoc, partitionKey: db.id });
        nextSummaryHash = summaryDoc.contentHash;
      }
    }

    /** Note that a row exists; `files` are those a read found on it now. */
    const present = (id: string, files?: ReturnType<typeof propertyFiles>) => {
      listedRows.push(id);
      if (!cursor.inSnapshotMode) return;
      const externalId = rowExternalId(id);
      snapshotIdsThisPage.push(externalId, ...(this.files?.presentIds(externalId, files) ?? []));
    };
    let recomputed = 0;
    const readIfChanged = async (listed: PageObjectResponse) => {
      signal?.throwIfAborted();
      const id = plainId(listed.id);
      this.followTitles(listed, schema.tableName, ledger, otherRows);
      // The retention window is a choice made here, not a deletion in Notion.
      if (this.isTooOld(listed)) {
        ledger[id] = UNREAD;
        present(id);
        return;
      }
      const entry = fingerprint(
        listed.last_edited_time,
        [title, listed.url, listed.last_edited_by.id, summarizeProperties(listed)],
        this.now(),
      );
      const before = ledger[id];
      const standing = standingOf(before, entry, this.now());
      const read = standing === "changed" || (standing === "due" && rereadsLeft > 0);
      if (!read && !walk.changed && standing !== "waiting") {
        present(id);
        return;
      }
      /** Leave the row's document as it is, and read the row again later. */
      const putOff = (err: unknown) => {
        const { kind } = mapNotionApiError(err);
        if (isNoAnswer(err)) limit.failed();
        log.warn(`Row ${listed.id} is not readable and is tried again later: ${kind}`);
        ledger[id] = failedRead(before, this.now());
      };
      let page = listed;
      let whole = true;
      try {
        if (mayHoldMoreValues(listed)) {
          if (standing === "waiting") whole = false;
          else {
            page = await this.client.completeProperties(listed);
            limit.succeeded();
          }
        }
      } catch (err) {
        if (!isAboutOneObject(err)) throw err;
        putOff(err);
        whole = false;
      }
      // A table that has the row's whole values keeps them over cut ones.
      if (whole || before === undefined) {
        records.push(extractRowRecord(page, schema, propertyColumnMap, this.userMap));
      }
      const onlyRecomputed = standing === "changed" && !walk.changed && sameEdit(before, entry);
      if (!whole || !read || (onlyRecomputed && ++recomputed > RECOMPUTED_READS_PER_PAGE)) {
        present(id);
        return;
      }
      if (standing === "due") rereadsLeft--;

      // A row the query just listed can be gone by the time its page is read,
      // and Notion fails to serve some pages at all. Its properties are kept in
      // the table, and its document stays as it was rather than losing what the
      // page said.
      let content: PageContent;
      try {
        content = await this.client.getPageContent(page.id);
      } catch (err) {
        if (!isAboutOneObject(err)) throw err;
        putOff(err);
        present(id, propertyFiles(page));
        return;
      }
      limit.succeeded();
      this.holders.learn(id, content.children);
      const row = await this.renderRow(page, content, { ...db, title }, budget, signal);
      documents.push(row.parent, ...row.documents);
      deletedExternalIds.push(...row.deletedExternalIds);
      ledger[id] = entry;
      present(id, [...propertyFiles(page), ...content.files]);
    };

    /** Hand over what was read so far. `place` says where the next step goes on. */
    const pause = (
      reached: "pause" | "stop",
      place: Partial<NotionDatabasesCursor>,
    ): StructuredSyncResult<NotionDatabasesCursor> => ({
      analytics: [
        {
          tableName: schema.tableName,
          records,
          schema,
          ...(deletedKeys.length > 0 ? { deletedKeys } : {}),
        },
      ],
      documents,
      ...(deletedExternalIds.length > 0 ? { deletedExternalIds } : {}),
      cursor: {
        ...cursor,
        ...(nextSummaryHash === undefined
          ? {}
          : { summaryHashes: { ...cursor.summaryHashes, [db.id]: nextSummaryHash } }),
        rows: { ...otherRows, [schema.tableName]: ledger },
        rereadsLeft,
        walk,
        ...place,
      },
      hasMore: reached === "pause",
    });
    const deletedKeys: { id: string }[] = [];

    const handled = new Set(cursor.handledRows);
    for (const result of response?.results ?? []) {
      if (handled.has(result.id)) continue;
      if (limit.reached) {
        // The same part of the listing is asked for again, and what was dealt
        // with is passed over.
        return pause(limit.reached, {
          emittedSummary: true,
          handledRows: [...handled],
          listedRows: walk.full ? [...(cursor.listedRows ?? []), ...listedRows] : undefined,
          snapshot: cursor.inSnapshotMode
            ? this.resumeSnapshot(cursor).add(db.id, snapshotIdsThisPage).toLedger()
            : cursor.snapshot,
        });
      }
      handled.add(result.id);
      if (isFullPage(result)) {
        await readIfChanged(result);
        continue;
      }
      // Notion says the row exists and nothing else, so nothing is read or
      // deleted on its account.
      const id = plainId(result.id);
      ledger[id] = UNREAD;
      present(id);
    }

    // Notion ends a long listing early and says so. The rows are listed by when
    // they were created, so it goes on from the last one.
    const cut = response?.request_status?.type === "incomplete" && !response.has_more;
    const last = response?.results.findLast(isFullPage)?.created_time;
    const goesOnFrom = cut && last && last !== walk.createdFrom ? last : undefined;

    // A listing that stops without an end names fewer rows than there are, so
    // nothing may be concluded from what it leaves out.
    const truncated =
      (response?.has_more === true && !response.next_cursor) || (cut && goesOnFrom === undefined);
    const ended = !goesOnFrom && !(response?.has_more && response.next_cursor);

    const moved = new Set(cursor.relist);
    if (ended && !truncated) {
      if (walk.full) {
        if (moved.delete(db.id) && db.dataSourceId) this.movedIn.delete(db.dataSourceId);
      }
      const all = new Set([...(cursor.listedRows ?? []), ...listedRows]);
      // What a full listing left out. A listing of the edited rows shows
      // nothing of the others, so those that show an old title and those whose
      // turn has come are asked for.
      const absent =
        walk.settling ??
        (walk.full
          ? Object.keys(ledger).filter((id) => !all.has(id))
          : [
              ...staleIds(ledger).slice(0, this.rereadsPerPass),
              ...dueIds(ledger).slice(0, Math.max(0, rereadsLeft)),
            ]);
      for (const [index, id] of absent.entries()) {
        if (limit.reached) {
          return pause(limit.reached, {
            dbPageCursor: undefined,
            emittedSummary: true,
            walk: { ...walk, settling: absent.slice(index) },
            listedRows: undefined,
            handledRows: undefined,
            relist: [...moved],
            snapshot: cursor.inSnapshotMode
              ? this.resumeSnapshot(cursor).add(db.id, snapshotIdsThisPage).toLedger()
              : cursor.snapshot,
          });
        }
        signal?.throwIfAborted();
        const found = await lookUpPage(this.client, id);
        limit.lookedUp(found.kind !== "unknown");
        if (found.kind === "unknown") {
          ledger[id] = failedRead(ledger[id], this.now());
          present(id);
          continue;
        }
        const home =
          found.kind === "exists" ? this.homeOf(found.page, cursor.databases) : undefined;
        if (found.kind === "exists" && home === db) {
          await readIfChanged(found.page);
          continue;
        }
        if (found.kind === "not-found" && !walk.full) {
          // One answer is not enough to delete a row no listing left out.
          moved.add(db.id);
          continue;
        }
        // In the trash, deleted for good, or somewhere else. In another
        // database it keeps its document, which that database writes again.
        deletedKeys.push({ id });
        if (home) moved.add(home.id);
        else deletedExternalIds.push(...this.documentsOfRow(id));
        delete ledger[id];
      }
      if (deletedKeys.length > 0) {
        log.info(`Db "${title}": ${deletedKeys.length} rows are no longer in it`);
      }
    }

    // ── Cursor update ────────────────────────────────────────────────

    // First: drop the skip-list entry if present (we just succeeded).
    let nextSkippedDbs = cursor.skippedDbs;
    if (nextSkippedDbs?.[db.id]) {
      const copy = { ...nextSkippedDbs };
      delete copy[db.id];
      nextSkippedDbs = Object.keys(copy).length > 0 ? copy : undefined;
    }

    // Update the summary hash map if we emitted a new summary doc.
    let nextSummaryHashes = cursor.summaryHashes;
    if (nextSummaryHash !== undefined) {
      nextSummaryHashes = { ...(cursor.summaryHashes ?? {}), [db.id]: nextSummaryHash };
    }

    let updatedCursor: NotionDatabasesCursor;
    // Accumulate this page's ids into the rewalk's enumeration, under this
    // database. Adding is not vouching: the database is covered below, on the
    // page that ends it, and only a covered one becomes a claim.
    const snapshotAfterPage = cursor.inSnapshotMode
      ? this.resumeSnapshot(cursor).add(db.id, snapshotIdsThisPage)
      : undefined;

    const shared = {
      ...cursor,
      skippedDbs: nextSkippedDbs,
      summaryHashes: nextSummaryHashes,
      rows: { ...otherRows, [schema.tableName]: ledger },
      rereadsLeft,
      handledRows: undefined,
      relist: moved.size > 0 ? [...moved] : undefined,
    };
    if (!ended) {
      // More rows in this database
      updatedCursor = {
        ...shared,
        dbPageCursor: goesOnFrom ? undefined : response!.next_cursor!,
        emittedSummary: true,
        walk: goesOnFrom ? { ...walk, createdFrom: goesOnFrom } : walk,
        listedRows: walk.full ? [...(cursor.listedRows ?? []), ...listedRows] : undefined,
        snapshot: snapshotAfterPage?.toLedger() ?? cursor.snapshot,
      };
    } else {
      // The ids gathered under this database are its complete set, which is
      // what lets it be claimed. Every other way out of it (a skip, a backoff,
      // a partial object) leaves before here and so leaves it uncovered. The
      // gap of a truncated listing withholds it whatever else happens.
      if (truncated) {
        snapshotAfterPage?.gap(db.id, "the row listing stopped before its end");
      }
      snapshotAfterPage?.cover(db.id);

      const nextIndex = cursor.currentDbIndex + 1;
      const done = nextIndex >= cursor.databases.length;
      updatedCursor = {
        ...shared,
        ...(done ? endOfPass(cursor) : {}),
        currentDbIndex: nextIndex,
        dbPageCursor: undefined,
        emittedSummary: false,
        walk: undefined,
        listedRows: undefined,
        snapshot: snapshotAfterPage?.toLedger() ?? cursor.snapshot,
      };
    }

    const hasMore = updatedCursor.phase !== "done";

    log.info(
      `Db "${db.title}": ${records.length} rows, ${documents.length} docs (hasMore=${hasMore})`,
    );

    // A rewalk that has walked past the last database closes here.
    const finished = this.finishRewalk(updatedCursor);

    return {
      analytics: [
        {
          tableName: schema.tableName,
          records,
          schema,
          presentKeys: finished.analytics?.find((write) => write.tableName === schema.tableName)
            ?.presentKeys,
          ...(deletedKeys.length > 0 ? { deletedKeys } : {}),
        },
        ...(finished.analytics ?? []).filter((write) => write.tableName !== schema.tableName),
      ],
      documents,
      ...(deletedExternalIds.length > 0 ? { deletedExternalIds } : {}),
      cursor: finished.cursor,
      hasMore,
      ...(hasMore ? {} : { frontier: skippedDatabases(finished.cursor) }),
      presentExternalIds: finished.presentExternalIds,
      ...(finished.presentExternalIds !== undefined
        ? { membershipCoverage: "all-history" as const }
        : {}),
      presentClaims: finished.presentClaims,
      issues: hasMore ? finished.issues : issuesOf(finished),
    };
  }

  /**
   * Close out a rewalk that has reached the end of the database list, and
   * decide what it may assert about what still exists.
   *
   * The workspace-wide form (`presentExternalIds`) is an instruction to delete
   * every Notion document the enumeration does not name, so it is earned only
   * by a rewalk that read every database it discovered *and* was handed a
   * discovery that could describe them all. One database in a 403 backoff
   * used to withhold it for the whole workspace, for as long as the backoff
   * lasted — a database unshared by accident could suspend deletion detection
   * for every other one indefinitely.
   *
   * A rewalk that fell short still knows exactly which databases it read to
   * the end, and says so with a claim each. The gateway sweeps only documents
   * whose `partitionKey` names a claimed database, so the unread one's summary
   * and rows are left untouched — which is what withholding was protecting,
   * without stopping the rest.
   *
   * Returns the cursor unchanged for a cycle that is not a rewalk.
   */
  private finishRewalk(cursor: NotionDatabasesCursor): {
    cursor: NotionDatabasesCursor;
    presentExternalIds?: string[];
    presentClaims?: SnapshotClaim[];
    analytics?: TableWrite[];
    issues?: SyncIssue[];
  } {
    if (cursor.phase !== "done" || !cursor.inSnapshotMode) return { cursor };

    const snapshot = this.resumeSnapshot(cursor);
    const analytics = snapshot.claims().flatMap(({ partition }) => {
      const tableName = tableNameOf(partition);
      const rows = cursor.rows?.[tableName];
      return rows === undefined
        ? []
        : [{ tableName, records: [], presentKeys: Object.keys(rows).map((id) => ({ id })) }];
    });

    const cleared: NotionDatabasesCursor = {
      ...cursor,
      inSnapshotMode: false,
      snapshot: undefined,
    };

    if (snapshot.complete) {
      const ids = snapshot.result() ?? [];
      log.info(
        `Snapshot rewalk complete: ${ids.length} ids enumerated across ${cursor.databases.length} dbs`,
      );
      return {
        cursor: { ...cleared, lastSnapshotAt: new Date(this.now()).toISOString() },
        presentExternalIds: ids,
        analytics,
        issues: [],
      };
    }

    const claims = snapshot.claims().map((claim) => ({
      ...claim,
      membershipCoverage: "all-history" as const,
    }));
    const issue = snapshot.withheldIssue();
    const issues = issue ? [issue] : [];
    log.warn(snapshot.withheldReason() ?? "Snapshot withheld.");
    if (claims.length === 0) {
      log.warn(
        "Snapshot rewalk read no database to completion — no deletions detected this cycle.",
      );
      // No lastSnapshotAt stamp: the next cycle re-attempts the full rewalk.
      return { cursor: cleared, issues };
    }
    log.info(
      `Claiming ${claims.length} of ${cursor.databases.length} dbs read in full — deletion detection proceeds inside them and is deferred for the rest.`,
    );
    // Each database that was read has been asserted. The next snapshot comes
    // sooner than usual, for the others.
    return {
      cursor: { ...cleared, lastSnapshotAt: new Date(this.now()).toISOString() },
      presentClaims: claims,
      analytics,
      issues,
    };
  }

  // ── Helpers ─────────────────────────────────────────────────────────

  /**
   * End the cycle at the last database, whatever brought it here.
   *
   * A rewalk closes through this too, because it is the exit a skipped last
   * database takes: `advanceToNextDb` walks past the end of the list and the
   * row-query path never runs again. A cycle that only closed the rewalk on
   * the query path would leave `inSnapshotMode` set with a full accumulator
   * and assert nothing at all — every database read to the end, and no
   * deletion detected anywhere, because the last one was in a backoff.
   */
  private transitionToDone(
    cursor: NotionDatabasesCursor,
  ): StructuredSyncResult<NotionDatabasesCursor> {
    const finished = this.finishRewalk({
      ...cursor,
      ...endOfPass(cursor),
    });
    return {
      cursor: finished.cursor,
      hasMore: false,
      frontier: skippedDatabases(finished.cursor),
      presentExternalIds: finished.presentExternalIds,
      ...(finished.presentExternalIds !== undefined
        ? { membershipCoverage: "all-history" as const }
        : {}),
      presentClaims: finished.presentClaims,
      analytics: finished.analytics,
      issues: issuesOf(finished),
    };
  }

  /**
   * Record that the in-progress rewalk could not read one database.
   *
   * Every path that leaves a database unread has to go through here. A rewalk
   * that skipped one and finished anyway would emit a snapshot naming only the
   * databases it did read, and the gateway would delete the skipped one's
   * summary document and every row document under it — a backoff cooldown,
   * which is the ordinary consequence of one transient 5xx, turning into a
   * permanent deletion.
   *
   * The gap is per database, so the rest of the workspace is unaffected: those
   * databases are still claimed by name and deletions inside them are still
   * detected this cycle.
   */
  private gapDatabase(
    cursor: NotionDatabasesCursor,
    databaseId: string,
    reason: string,
  ): NotionDatabasesCursor {
    return this.withSnapshot(cursor, (snapshot) => snapshot.gap(databaseId, reason));
  }

  /**
   * Apply `mutate` to this rewalk's enumeration and hand back the cursor
   * holding the result. A cycle that is not a rewalk has no enumeration and is
   * returned untouched.
   *
   * The partitions come from the cursor's database list rather than from the
   * stored ledger, so the cycle's own idea of what the workspace holds is
   * always what the enumeration is judged against.
   */
  private withSnapshot(
    cursor: NotionDatabasesCursor,
    mutate: (snapshot: SnapshotEnumeration) => void,
  ): NotionDatabasesCursor {
    if (!cursor.inSnapshotMode) return cursor;
    const snapshot = this.resumeSnapshot(cursor);
    mutate(snapshot);
    return { ...cursor, snapshot: snapshot.toLedger() };
  }

  /** This rewalk's enumeration so far, judged against the databases it holds now. */
  private resumeSnapshot(cursor: NotionDatabasesCursor): SnapshotEnumeration {
    const missing =
      cursor.snapshot?.blindSpot || cursor.discoveryIncomplete
        ? []
        : (cursor.missingDatabaseIds ?? []);
    const snapshot = SnapshotEnumeration.resume(
      [...cursor.databases.map((db) => db.id), ...missing],
      cursor.snapshot,
    );
    for (const id of missing) snapshot.cover(id, []);
    return snapshot;
  }

  /**
   * Accumulate a discovery-phase hole across the pages of one discovery pass.
   *
   * Deliberately not gated on `inSnapshotMode`: discovery runs before the cycle
   * knows whether it will rewalk, so a mode test here reads false on every
   * ordinary discovery and the hole is silently dropped. Whether the hole
   * matters is decided once, at the transition into the walk.
   */
  private carryDiscoveryHole(
    cursor: NotionDatabasesCursor,
    undescribed: number,
  ): boolean | undefined {
    if (undescribed > 0) {
      log.warn(
        `${undescribed} database(s) came back as partial objects during discovery — they cannot ` +
          `be enumerated, so a rewalk built on this discovery will withhold its snapshot.`,
      );
      return true;
    }
    return cursor.discoveryIncomplete;
  }

  private advanceToNextDb(
    cursor: NotionDatabasesCursor,
  ): StructuredSyncResult<NotionDatabasesCursor> {
    const nextIndex = cursor.currentDbIndex + 1;
    if (nextIndex >= cursor.databases.length) {
      return this.transitionToDone(cursor);
    }

    const updatedCursor: NotionDatabasesCursor = {
      ...cursor,
      currentDbIndex: nextIndex,
      dbPageCursor: undefined,
      emittedSummary: false,
      walk: undefined,
      listedRows: undefined,
      handledRows: undefined,
    };

    return {
      cursor: updatedCursor,
      hasMore: true,
    };
  }

  /** Record a skip-list entry for `db`, then advance to the next DB. */
  private recordSkipAndAdvance(
    cursor: NotionDatabasesCursor,
    db: DatabaseMeta,
    err: unknown,
    stage: "retrieve" | "query",
  ): StructuredSyncResult<NotionDatabasesCursor> {
    const errCode = APIResponseError.isAPIResponseError(err) ? err.code : "unknown";
    const prev = cursor.skippedDbs?.[db.id];
    const failures = (prev?.failures ?? 0) + 1;
    const backoffMs = computeSkipBackoff(failures);
    const retryAfter = new Date(this.now() + backoffMs).toISOString();
    const entry: SkippedDatabase = {
      failures,
      retryAfter,
      lastError: `${stage}:${errCode}`,
    };

    log.warn(
      `Db "${db.title}" (${db.id}) inaccessible on ${stage} (${errCode}) — skipping until ${retryAfter} (${failures} failures).`,
    );

    const nextSkippedDbs = { ...(cursor.skippedDbs ?? {}), [db.id]: entry };
    // During a rewalk this database is a gap: the enumeration is missing its
    // rows, so it is not vouched for and the gateway leaves its documents
    // alone. The databases read either side of it are unaffected.
    return this.advanceToNextDb(
      this.gapDatabase(
        { ...cursor, skippedDbs: nextSkippedDbs },
        db.id,
        `${stage} failed (${errCode})`,
      ),
    );
  }
}

/** The databases a finished cycle left out because Notion would not serve them, by title. */
function skippedDatabases(cursor: NotionDatabasesCursor): SyncFrontier | undefined {
  const gaps = cursor.databases.filter((db) => cursor.skippedDbs?.[db.id]).map((db) => db.title);
  return gaps.length > 0 ? { gaps } : undefined;
}

/** What a finished pass reports: what its snapshot left out, and the rows it could not read. */
function issuesOf(finished: {
  cursor: NotionDatabasesCursor;
  issues?: SyncIssue[];
}): SyncIssue[] | undefined {
  const unreadable = unreadableIssues("rows", Object.values(finished.cursor.rows ?? {}));
  return finished.issues || unreadable.length > 0
    ? [...(finished.issues ?? []), ...unreadable]
    : undefined;
}

/** What the end of a pass records, whichever database it ended on. */
function endOfPass(cursor: NotionDatabasesCursor): Partial<NotionDatabasesCursor> {
  return {
    phase: "done",
    lastSyncTime: cursor.passStartedAt ?? cursor.lastSyncTime,
    passStartedAt: undefined,
    rereadsLeft: undefined,
  };
}

/** Whether two listings put a database in the same place, as far as they say. */
function isSamePlace(was: Place | undefined, now: Place | undefined): boolean {
  return !was || !now || (was.page_id === now.page_id && was.block_id === now.block_id);
}

function metaOf(source: DataSourceObjectResponse): DatabaseMeta {
  return {
    id: source.parent.database_id ?? source.id,
    dataSourceId: source.id,
    title: extractDatabaseTitle(source),
    lastEditedTime: source.last_edited_time,
    place: source.database_parent,
  };
}

/** Subtract `INCREMENTAL_MARGIN_MS` from a timestamp; returns undefined if input is undefined. */
function applyIncrementalMargin(lastSyncTime?: string): string | undefined {
  if (!lastSyncTime) return undefined;
  const ms = new Date(lastSyncTime).getTime() - INCREMENTAL_MARGIN_MS;
  return new Date(ms).toISOString();
}

/** Return a copy of `map` with only keys present in `keep`. Returns undefined
 *  if the input was undefined; an empty object becomes undefined too. */
function trimMap<V>(
  map: Record<string, V> | undefined,
  keep: Set<string>,
): Record<string, V> | undefined {
  if (!map) return undefined;
  const out: Record<string, V> = {};
  let hadAny = false;
  for (const [k, v] of Object.entries(map)) {
    if (keep.has(k)) {
      out[k] = v;
      hadAny = true;
    }
  }
  return hadAny ? out : undefined;
}
