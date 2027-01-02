// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, toErrorMessage } from "@omnesis/core";
import { syncPage, SnapshotEnumeration } from "@omnesis/source-sdk";
import { SyncError } from "@omnesis/types";
import { mapNotionApiError } from "./api-error.js";
import { extractPageTitle as pageTitle, pageExternalId, pageToDocument } from "./normalizer.js";
import {
  REREADS_PER_PASS,
  UNREAD,
  allDue,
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
  standingOf,
  unreadableIssues,
  type Ledger,
} from "./ledger.js";
import {
  MISSING_SNAPSHOT_INTERVAL_MS,
  SNAPSHOT_INTERVAL_MS,
  isSnapshotDue,
} from "./snapshot-state.js";
import {
  isInaccessibleNotionError,
  isNotionValidationError,
  type NotionClient,
  type PageContent,
} from "./client.js";
import { Holders, type Place } from "./holders.js";
import { StepLimit } from "./step-limit.js";
import type { SyncOptions, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId } from "@omnesis/types";
import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints.js";
import type { AttachedFiles, FileBudget, NotionFileReader } from "./file-reader.js";
import type { NotionPagesCursor, UserMap } from "./types.js";

const log = createLogger("source:notion-pages");

type SearchPage = Awaited<ReturnType<NotionClient["searchPages"]>>;

/**
 * How long a page Notion answers "not found" for is left to the snapshots. By
 * then the gateway has deleted it, or its snapshots have failed for a week, and
 * the page is asked for a last time.
 */
const FORGET_MISSING_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Lookups of one pass that may find nothing to do. Pages Notion's search never
 * lists are checked this many at a time, in turns.
 */
const LOOKUPS_IN_VAIN = 200;

/** Notion parents a row by its data source, and by its database in older API versions. */
function isDatabaseRow(page: PageObjectResponse): boolean {
  return page.parent.type === "data_source_id" || page.parent.type === "database_id";
}

export class NotionPagesSource {
  private client: NotionClient;
  private sourceId: SourceId;
  private providerId: ProviderId;
  private dataCutoff?: string;
  private userMap?: UserMap;
  private selfUserId?: string;
  private files?: NotionFileReader;
  /** The pages the sync under way has taken on to read again. */
  private claimed: string[] = [];
  /** Whether the databases source can read each data source, as this pass found it. */
  private readonly readableDatabases = new Map<string, boolean | undefined>();

  constructor(
    client: NotionClient,
    sourceId: SourceId,
    providerId: ProviderId,
    dataCutoff?: string,
    userMap?: UserMap,
    /** The Notion user who owns the integration, for the `*BySelf` flags. */
    selfUserId?: string,
    /** Reads the files on the pages; without it pages only name them. */
    files?: NotionFileReader,
    /** Whether the databases source reads this workspace too. */
    private readonly databasesAreRead: () => boolean = () => true,
    /** Told the data source of a page that has become a row. */
    private readonly onMovedIntoDatabase: (dataSourceId: string) => void = () => {},
    /** Which page shows which; shared with the databases source. */
    private readonly holders = new Holders(),
  ) {
    this.client = client;
    this.sourceId = sourceId;
    this.providerId = providerId;
    this.dataCutoff = dataCutoff;
    this.userMap = userMap;
    this.selfUserId = selfUserId;
    this.files = files;
  }

  /** Read every page's files again from the next sync on. */
  startOver(): void {
    this.files?.startOver();
  }

  /**
   * The collector reads this call's failures to decide a source's state, so
   * every escaping error carries its classification rather than leaving the
   * collector to infer one from Notion's prose.
   */
  async sync(
    cursor: NotionPagesCursor | null,
    opts?: SyncOptions,
  ): Promise<SyncResult<NotionPagesCursor>> {
    this.claimed = [];
    try {
      const budget = await this.files?.begin(opts?.run);
      const result = await this.runSync(cursor, budget, opts?.signal);
      if (!this.files?.active || !budget || result.hasMore) return result;
      // A snapshot names the documents as its walk found them, so the files
      // that waited are left to the next cycle rather than added behind it.
      const waited = result.presentExternalIds
        ? { documents: [], deletedExternalIds: [] }
        : await this.readWaitingFiles(budget, opts?.signal);
      return {
        ...result,
        documents: [...result.documents, ...waited.documents],
        deletedExternalIds: [...result.deletedExternalIds, ...waited.deletedExternalIds],
        issues: [...(result.issues ?? []), ...this.files.issues()],
      };
    } catch (err) {
      this.holders.giveBack(this.claimed);
      if (opts?.signal?.aborted) throw err;
      throw mapNotionApiError(err);
    }
  }

  /** A page as its document, with the documents of its files. */
  private async render(
    page: PageObjectResponse,
    content: PageContent,
    budget: FileBudget | undefined,
    signal: AbortSignal | undefined,
  ): Promise<AttachedFiles> {
    const parent = pageToDocument(
      page,
      content,
      this.sourceId,
      this.providerId,
      this.userMap,
      this.selfUserId,
    );
    if (!this.files || !budget) return { parent, documents: [], deletedExternalIds: [] };
    return this.files.attach(
      parent,
      {
        notionId: page.id,
        editedAt: page.last_edited_time,
        files: content.files,
        complete: content.complete,
      },
      budget,
      signal,
    );
  }

  /**
   * Read the pages whose files wait for their turn or another attempt. A file's
   * address expires, so its page is read again for a fresh one. Nothing here
   * fails the sync, whose own pages are already read.
   */
  private async readWaitingFiles(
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
        if (
          !isFullPage(page) ||
          isTrashed(page) ||
          this.isTooOld(page) ||
          (isDatabaseRow(page) && (await this.isReadAsRow(page)) !== false)
        ) {
          await files.postpone(parentId);
          continue;
        }
        const content = await this.client.getPageContent(page.id);
        const read = await this.render(page, content, budget, signal);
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

  private isTooOld(page: PageObjectResponse): boolean {
    return this.dataCutoff !== undefined && page.created_time < this.dataCutoff;
  }

  /** Whether the listing may resume at a page Notion named for it. */
  private checkPagination(response: SearchPage, cursor: NotionPagesCursor): void {
    const next = response.next_cursor;
    const pageCursors = cursor.pageCursors ?? [];
    if (
      typeof response.has_more !== "boolean" ||
      (response.has_more
        ? typeof next !== "string" ||
          next.trim().length === 0 ||
          next.length > 1024 ||
          next === cursor.startCursor ||
          pageCursors.includes(next) ||
          pageCursors.length >= 10_000
        : next !== null && next !== undefined)
    ) {
      throw new SyncError(
        "transient",
        "Notion search returned invalid or repeated pagination; reconciliation withheld",
      );
    }
  }

  /** The ledger entry of a page as it is listed now. */
  private fingerprintOf(page: PageObjectResponse): string {
    return fingerprint(
      page.last_edited_time,
      [pageTitle(page), page.url, page.parent, page.last_edited_by.id],
      Date.now(),
    );
  }

  /**
   * Whether the databases source reads a row: undefined when that cannot be
   * told now. A row can be shared without its database, and the databases
   * source may not have been added; such a row is read as the page it also is.
   */
  private async isReadAsRow(
    page: PageObjectResponse,
    limit?: StepLimit,
  ): Promise<boolean | undefined> {
    const { parent } = page;
    if (!this.databasesAreRead()) return false;
    if (parent.type !== "data_source_id") return true;
    const { data_source_id: id, database_id: databaseId } = parent;
    if (this.readableDatabases.has(id)) return this.readableDatabases.get(id);
    try {
      await this.client.getDatabase(databaseId, id);
      this.readableDatabases.set(id, true);
    } catch (err) {
      if (isInaccessibleNotionError(err)) this.readableDatabases.set(id, false);
      else if (!isAboutOneObject(err)) throw err;
      else {
        this.readableDatabases.set(id, undefined);
        if (isNoAnswer(err)) limit?.failed();
      }
    }
    return this.readableDatabases.get(id);
  }

  /** What one step gathers, and the ways it deals with a page. */
  private openStep(
    cursor: NotionPagesCursor,
    budget: FileBudget | undefined,
    signal: AbortSignal | undefined,
  ) {
    const step = {
      known: { ...cursor.known } as Ledger,
      documents: [] as DocumentInput[],
      deletedExternalIds: [] as string[],
      listedIds: [] as string[],
      rereadsLeft: cursor.rereadsLeft ?? 0,
      refused: cursor.refused,
      unreadable: 0,
      limit: new StepLimit(),
      /** Forget a page and delete its documents. */
      retire: (id: string) => {
        const externalId = pageExternalId(id);
        step.deletedExternalIds.push(externalId, ...(this.files?.presentIds(externalId) ?? []));
        delete step.known[id];
      },
      /** A page that is a database's row now belongs to the databases source. */
      handOver: async (page: PageObjectResponse) => {
        const id = plainId(page.id);
        if (step.known[id] !== undefined) {
          if (page.parent.type === "data_source_id") {
            this.onMovedIntoDatabase(page.parent.data_source_id);
          }
          await step.touchHolders(id);
        }
        step.retire(id);
      },
      /** Have the pages that show this one by title read again. */
      touchHolders: async (id: string, place?: Place) => {
        // The first pass reads every page anyway.
        if (cursor.lastSnapshotAt === undefined) return;
        await this.holders.changed(this.client, id, place);
        step.claimStale();
      },
      /** Take on the pages to read again, whichever source found them. */
      claimStale: () => {
        const ids = this.holders.claim((id) => step.known[id] !== undefined);
        this.claimed.push(...ids);
        for (const id of ids) markStale(step.known, id);
      },
      /** Name a page's documents in the snapshot, with those of the files on it. */
      present: (id: string, listed?: PageContent["files"]) => {
        const externalId = pageExternalId(id);
        step.listedIds.push(externalId);
        if (cursor.snapshotMode && this.files) {
          step.listedIds.push(...this.files.presentIds(externalId, listed));
        }
      },
      readIfChanged: async (page: PageObjectResponse) => {
        signal?.throwIfAborted();
        const id = plainId(page.id);
        const before = step.known[id];
        // The retention window is a choice made here, not a deletion in Notion.
        if (this.isTooOld(page)) {
          step.known[id] = UNREAD;
          step.present(id);
          return;
        }
        const entry = this.fingerprintOf(page);
        const standing = standingOf(before, entry, Date.now());
        if (
          standing === "current" ||
          standing === "waiting" ||
          (standing === "due" && step.rereadsLeft <= 0)
        ) {
          step.present(id);
          return;
        }
        if (standing === "due") step.rereadsLeft--;
        // A page that was just listed can be gone by the time it is read, and
        // Notion fails to serve some pages at all. It is still named as
        // present, so a failed read deletes nothing, and the rest goes on.
        let content: PageContent;
        try {
          content = await this.client.getPageContent(page.id);
        } catch (err) {
          if (!isAboutOneObject(err)) throw err;
          const { kind } = mapNotionApiError(err);
          if (kind === "permission") step.refused = true;
          if (isNoAnswer(err)) step.limit.failed();
          step.unreadable++;
          log.warn(`Page ${page.id} is not readable and is tried again later: ${kind}`);
          step.known[id] = failedRead(before, Date.now());
          step.present(id);
          return;
        }
        step.limit.succeeded();
        this.holders.learn(id, content.children);
        const rendered = await this.render(page, content, budget, signal);
        step.documents.push(rendered.parent, ...rendered.documents);
        step.deletedExternalIds.push(...rendered.deletedExternalIds);
        step.known[id] = entry;
        step.present(id, content.files);
        if (standing === "changed" && !before?.startsWith(UNREAD)) {
          await step.touchHolders(id, page.parent);
        }
      },
    };
    return step;
  }

  /**
   * One step of a pass: a page of the workspace's listing, and the content of
   * what is new or changed on it. Once the listing is complete, further steps
   * look up what it left out.
   *
   * Every pass lists the whole workspace, a hundred pages to a request, since
   * an edit time does not tell a page that was deleted, restored or moved.
   * Once a day the turn of every page comes to be read again, for what neither
   * the listing nor the edit time shows, such as a renamed page that is
   * mentioned.
   */
  private async runSync(
    stored: NotionPagesCursor | null,
    budget: FileBudget | undefined,
    signal: AbortSignal | undefined,
  ): Promise<SyncResult<NotionPagesCursor>> {
    if (stored?.settling) return this.settle(stored, this.openStep(stored, budget, signal), signal);
    // A step can end before the first part of the listing is dealt with.
    const underWay = stored?.startCursor !== undefined || stored?.handled !== undefined;
    let cursor = underWay ? stored : this.startPass(stored ?? {});

    let response: SearchPage;
    try {
      response = await this.client.searchPages(cursor.startCursor);
    } catch (err) {
      if (!cursor.startCursor || !isNotionValidationError(err)) throw err;
      // Notion forgets where a listing was after a while. It starts over, and
      // what was read stays read.
      const again = { ...cursor, startCursor: undefined, startedOver: undefined };
      if (cursor.startedOver) {
        log.warn("Notion keeps losing the place in the listing; the next sync starts it over");
        return syncPage([], again, { hasMore: false });
      }
      log.warn("Notion no longer accepts the saved place in the listing; starting it over");
      cursor = { ...this.startPass(again), startedOver: true };
      response = await this.client.searchPages(undefined);
    }
    this.checkPagination(response, cursor);

    const step = this.openStep(cursor, budget, signal);
    let skippedPartial = 0;
    let skippedRows = 0;

    step.claimStale();
    const handled = new Set(cursor.handled);
    for (const result of response.results) {
      if (handled.has(result.id)) continue;
      const reached = step.limit.reached;
      if (reached) {
        // The same part of the listing is asked for again, and what was dealt
        // with is passed over.
        return syncPage(
          step.documents,
          {
            ...cursor,
            known: step.known,
            rereadsLeft: step.rereadsLeft,
            refused: step.refused,
            snapshotIds: [...(cursor.snapshotIds ?? []), ...step.listedIds],
            snapshotDirty: cursor.snapshotDirty || skippedPartial > 0 || undefined,
            handled: [...handled],
          },
          { hasMore: reached === "pause", deletedExternalIds: step.deletedExternalIds },
        );
      }
      handled.add(result.id);
      const id = plainId(result.id);
      if (!isFullPage(result)) {
        // Notion says it exists and nothing else, so a snapshot without it
        // would be wrong.
        skippedPartial++;
        step.listedIds.push(pageExternalId(id));
        if (step.known[id] !== undefined) step.known[id] = UNREAD;
        continue;
      }
      if (isTrashed(result)) {
        if (step.known[id] !== undefined) {
          await step.touchHolders(id, result.parent);
          step.retire(id);
        }
        continue;
      }
      const readAsRow = isDatabaseRow(result) ? await this.isReadAsRow(result, step.limit) : false;
      if (readAsRow) {
        skippedRows++;
        if (step.known[id] !== undefined || cursor.retireRowCopies) {
          await step.handOver(result);
        }
      } else if (readAsRow === undefined) {
        step.present(id);
      } else {
        await step.readIfChanged(result);
      }
    }

    const incomplete = response.request_status?.type === "incomplete";
    const snapshotIds = [...(cursor.snapshotIds ?? []), ...step.listedIds];
    if (skippedPartial || skippedRows || step.unreadable) {
      log.info(
        `Skipped: ${skippedPartial} partial, ${skippedRows} db rows, ${step.unreadable} unreadable`,
      );
    }
    const listed: NotionPagesCursor = {
      ...cursor,
      known: step.known,
      rereadsLeft: step.rereadsLeft,
      refused: step.refused,
      handled: undefined,
      snapshotDirty: cursor.snapshotDirty || skippedPartial > 0 || incomplete || undefined,
    };

    if (response.has_more) {
      const next = response.next_cursor!;
      log.info(
        `Synced ${step.documents.length} documents (${snapshotIds.length} ids listed so far)`,
      );
      return syncPage(
        step.documents,
        {
          ...listed,
          snapshotIds,
          startCursor: next,
          pageCursors: [...(cursor.pageCursors ?? []), next],
        },
        { hasMore: true, deletedExternalIds: step.deletedExternalIds },
      );
    }
    return this.settle(
      {
        ...listed,
        startCursor: undefined,
        pageCursors: undefined,
        startedOver: undefined,
        settling: true,
      },
      step,
      signal,
    );
  }

  /**
   * Find out what became of the pages the finished listing left out, and end
   * the pass. What Notion says is gone is settled however much of it there is.
   * What turns out to be there all the same is looked up in turns, a limited
   * number in a pass.
   */
  private async settle(
    cursor: NotionPagesCursor,
    step: ReturnType<NotionPagesSource["openStep"]>,
    signal: AbortSignal | undefined,
  ): Promise<SyncResult<NotionPagesCursor>> {
    const { known } = step;
    const listed = new Set([...(cursor.snapshotIds ?? []), ...step.listedIds]);
    const isListed = (id: string) => listed.has(pageExternalId(id));
    const missing = Object.fromEntries(
      // One that is listed again has come back.
      Object.entries(cursor.missing ?? {}).filter(([id]) => !isListed(id) && known[id]),
    );
    const missingFor = (id: string) => Date.now() - Date.parse(missing[id]!);
    const recheck =
      cursor.recheck ??
      Object.keys(missing).filter(
        (id) => cursor.snapshotMode || missingFor(id) >= FORGET_MISSING_MS,
      );

    /** Hand over what was settled so far. */
    const pause = (reached: "pause" | "stop", place: Partial<NotionPagesCursor>) =>
      syncPage(
        step.documents,
        {
          ...cursor,
          known,
          missing,
          rereadsLeft: step.rereadsLeft,
          refused: step.refused,
          snapshotIds: [...(cursor.snapshotIds ?? []), ...step.listedIds],
          ...place,
        },
        { hasMore: reached === "pause", deletedExternalIds: step.deletedExternalIds },
      );
    /** Deal with a page that is there though the listing left it out. */
    const settleFound = async (page: PageObjectResponse) => {
      const readAsRow = isDatabaseRow(page) ? await this.isReadAsRow(page, step.limit) : false;
      if (readAsRow) await step.handOver(page);
      // Notion's search lags behind a move, and can leave a page out.
      else if (readAsRow === false) await step.readIfChanged(page);
      else step.present(plainId(page.id));
      return readAsRow === true;
    };

    for (const [index, id] of recheck.entries()) {
      if (missing[id] === undefined) continue;
      if (step.limit.reached) {
        return pause(step.limit.reached, { recheck: recheck.slice(index) });
      }
      signal?.throwIfAborted();
      const found = await lookUpPage(this.client, id);
      step.limit.lookedUp(found.kind !== "unknown");
      if (found.kind === "unknown") {
        step.present(id);
        continue;
      }
      if (found.kind === "not-found") {
        if (missingFor(id) < FORGET_MISSING_MS) continue;
        await step.touchHolders(id);
        step.retire(id);
      } else if (found.kind === "trashed") {
        await step.touchHolders(id, found.page.parent);
        step.retire(id);
      } else {
        await settleFound(found.page);
      }
      delete missing[id];
    }

    let lookupsLeft = cursor.lookupsLeft ?? LOOKUPS_IN_VAIN;
    let { lookedUpTo } = cursor;
    const absent = Object.keys(known)
      .filter((id) => !isListed(id) && !missing[id])
      .sort();
    const from = absent.findIndex((id) => lookedUpTo === undefined || id > lookedUpTo);
    const inTurn = from > 0 ? [...absent.slice(from), ...absent.slice(0, from)] : absent;
    for (const id of inTurn) {
      if (lookupsLeft <= 0) {
        step.present(id);
        continue;
      }
      if (step.limit.reached) {
        return pause(step.limit.reached, { recheck: [], lookupsLeft, lookedUpTo });
      }
      signal?.throwIfAborted();
      const found = await lookUpPage(this.client, id);
      step.limit.lookedUp(found.kind !== "unknown");
      if (found.kind === "trashed") {
        await step.touchHolders(id, found.page.parent);
        step.retire(id);
        continue;
      }
      if (found.kind === "not-found") {
        await step.touchHolders(id);
        // Deleted for good or no longer shared. Snapshots that leave it out let
        // the gateway delete it once that has lasted.
        missing[id] = new Date().toISOString();
        // It is read again if it comes back: the gateway may have deleted it.
        known[id] = UNREAD;
        continue;
      }
      if (found.kind === "exists" && (await settleFound(found.page))) continue;
      lookupsLeft--;
      lookedUpTo = id;
      if (found.kind === "unknown") {
        known[id] = failedRead(known[id], Date.now());
        step.present(id);
      }
    }

    const { documents, deletedExternalIds } = step;
    const presentExternalIds = [...(cursor.snapshotIds ?? []), ...step.listedIds];
    const entries = Object.values(known);
    if (
      step.refused &&
      entries.every((entry) => entry.startsWith(UNREAD)) &&
      (await this.isContentRefused(Object.keys(known).find((id) => !missing[id])))
    ) {
      throw new SyncError(
        "permission",
        "Notion does not let Omnesis read the content of any page. Give the connection the " +
          "capability to read content in Notion, or connect it again.",
      );
    }

    const finished: NotionPagesCursor = {
      known,
      lastReadAt: cursor.lastReadAt,
      lastSnapshotAt: cursor.lastSnapshotAt,
      ...(lookedUpTo === undefined ? {} : { lookedUpTo }),
      ...(Object.keys(missing).length > 0 ? { missing } : {}),
    };
    log.info(
      `Listed ${entries.length} pages: ${documents.length} documents, ` +
        `${deletedExternalIds.length} deletions, ${Object.keys(missing).length} not found`,
    );
    const issues = unreadableIssues("pages", [known]);

    if (!cursor.snapshotMode) {
      return syncPage(documents, finished, {
        deletedExternalIds,
        ...(issues.length > 0 ? { issues } : {}),
      });
    }
    if (cursor.snapshotDirty) {
      const issue = new SnapshotEnumeration(["pages"])
        .gap("pages", "Notion search did not describe every page")
        .withheldIssue();
      log.warn("Notion search did not describe every page; its snapshot is withheld this time");
      // The mark does not move, so the next pass tries again.
      return syncPage(documents, finished, {
        deletedExternalIds,
        issues: issue ? [issue, ...issues] : issues,
      });
    }
    finished.lastSnapshotAt = new Date().toISOString();
    await this.files?.retain(presentExternalIds);
    return syncPage(documents, finished, {
      deletedExternalIds,
      presentExternalIds,
      membershipCoverage: "all-history",
      issues,
    });
  }

  /**
   * Ask for a page's content once more. A sync that fails keeps the bookmark it
   * started from, so the refusals noted there can be older than a repair.
   */
  private async isContentRefused(id: string | undefined): Promise<boolean> {
    if (id === undefined) return false;
    try {
      await this.client.getPageContent(id);
      return false;
    } catch (err) {
      if (!isAboutOneObject(err)) throw err;
      return mapNotionApiError(err).kind === "permission";
    }
  }

  /** Decide what the pass that starts now reads and asserts. */
  private startPass(cursor: NotionPagesCursor): NotionPagesCursor {
    this.readableDatabases.clear();
    const everythingIsDue =
      isSnapshotDue(cursor.lastReadAt, SNAPSHOT_INTERVAL_MS) && !hasDue(cursor.known ?? {});
    return {
      ...cursor,
      ...(everythingIsDue
        ? { known: allDue(cursor.known ?? {}), lastReadAt: new Date().toISOString() }
        : {}),
      startCursor: undefined,
      pageCursors: undefined,
      snapshotIds: undefined,
      snapshotDirty: undefined,
      refused: undefined,
      handled: undefined,
      recheck: undefined,
      lookupsLeft: LOOKUPS_IN_VAIN,
      rereadsLeft: REREADS_PER_PASS,
      snapshotMode: isSnapshotDue(
        cursor.lastSnapshotAt,
        cursor.missing ? MISSING_SNAPSHOT_INTERVAL_MS : SNAPSHOT_INTERVAL_MS,
      ),
    };
  }
}
