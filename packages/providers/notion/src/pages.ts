// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, toErrorMessage } from "@omnesis/core";
import { syncPage, SnapshotEnumeration } from "@omnesis/source-sdk";
import { SyncError } from "@omnesis/types";
import { mapNotionApiError } from "./api-error.js";
import { extractPageTitle as pageTitle, pageExternalId, pageToDocument } from "./normalizer.js";
import {
  LOOKUPS_PER_PASS,
  UNREAD,
  fingerprint,
  isFullPage,
  isTrashed,
  isUnchanged,
  lookUpPage,
  plainId,
  type Ledger,
} from "./ledger.js";
import {
  MISSING_SNAPSHOT_INTERVAL_MS,
  SNAPSHOT_INTERVAL_MS,
  isSnapshotDue,
} from "./snapshot-state.js";
import {
  isInaccessibleNotionError,
  isNotionObjectNotFound,
  isNotionValidationError,
  type NotionClient,
  type PageContent,
} from "./client.js";
import type { SyncOptions, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId } from "@omnesis/types";
import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints.js";
import type { AttachedFiles, FileBudget, NotionFileReader } from "./file-reader.js";
import type { NotionPagesCursor, UserMap } from "./types.js";

const log = createLogger("source:notion-pages");

type SearchPage = Awaited<ReturnType<NotionClient["searchPages"]>>;

/**
 * How long a page Notion answers "not found" for is followed. By then the
 * gateway has deleted it, or its snapshots have failed for a week.
 */
const FORGET_MISSING_MS = 7 * 24 * 60 * 60 * 1000;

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
        if (!isFullPage(page) || isTrashed(page) || this.isTooOld(page)) {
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
   * One step of a pass: a page of the workspace's listing, and the content of
   * what is new or changed on it. The step that ends the listing also settles
   * what the listing left out.
   *
   * Every pass lists the whole workspace, a hundred pages to a request, since
   * an edit time does not tell a page that was deleted, restored or moved.
   * Once a day a pass also reads every page again, for what neither the
   * listing nor the edit time shows, such as a renamed page that is mentioned.
   */
  private async runSync(
    stored: NotionPagesCursor | null,
    budget: FileBudget | undefined,
    signal: AbortSignal | undefined,
  ): Promise<SyncResult<NotionPagesCursor>> {
    let cursor = stored?.startCursor ? stored : this.startPass(stored ?? {});

    let response: SearchPage;
    try {
      response = await this.client.searchPages(cursor.startCursor);
    } catch (err) {
      if (!cursor.startCursor || !isNotionValidationError(err)) throw err;
      // Notion forgets where a listing was after a while. It starts over, and
      // what was read stays read.
      log.warn("Notion no longer accepts the saved place in the listing; starting it over");
      cursor = this.startPass({ ...cursor, startCursor: undefined });
      response = await this.client.searchPages(undefined);
    }
    this.checkPagination(response, cursor);

    const known: Ledger = { ...cursor.known };
    const documents: DocumentInput[] = [];
    const deletedExternalIds: string[] = [];
    const listedIds: string[] = [];
    let skippedPartial = 0;
    let skippedUnreadable = 0;
    let skippedRows = 0;

    /** Forget a page and delete its documents. */
    const retire = (id: string) => {
      const externalId = pageExternalId(id);
      deletedExternalIds.push(externalId, ...(this.files?.presentIds(externalId) ?? []));
      delete known[id];
    };
    /** Name a page's documents in the snapshot, with those of the files on it. */
    const present = (id: string, listed?: PageContent["files"]) => {
      const externalId = pageExternalId(id);
      listedIds.push(externalId);
      if (cursor.snapshotMode && this.files) {
        listedIds.push(...this.files.presentIds(externalId, listed));
      }
    };
    const readIfChanged = async (page: PageObjectResponse) => {
      signal?.throwIfAborted();
      const id = plainId(page.id);
      // The retention window is a choice made here, not a deletion in Notion.
      if (this.isTooOld(page)) {
        known[id] ??= UNREAD;
        present(id);
        return;
      }
      const entry = this.fingerprintOf(page);
      // The gateway may have deleted a page that could not be found for a while.
      const wasMissing = cursor.missing?.[id] !== undefined;
      if (!cursor.rereading && !wasMissing && isUnchanged(known[id], entry)) {
        present(id);
        return;
      }
      // A page that was just listed can be gone by the time it is read. It is
      // still named as present, so one failed read deletes nothing, and the
      // next pass tries it again. A restricted page is a missing capability
      // rather than a vanished page, so it fails the run.
      let content: PageContent;
      try {
        content = await this.client.getPageContent(page.id);
      } catch (err) {
        if (!isNotionObjectNotFound(err)) throw err;
        skippedUnreadable++;
        log.warn(`Page ${page.id} is not readable; skipped this run`);
        known[id] = UNREAD;
        present(id);
        return;
      }
      const rendered = await this.render(page, content, budget, signal);
      documents.push(rendered.parent, ...rendered.documents);
      deletedExternalIds.push(...rendered.deletedExternalIds);
      known[id] = entry;
      present(id, content.files);
    };

    for (const result of response.results) {
      if (!isFullPage(result)) {
        // Notion says it exists and nothing else, so a snapshot without it
        // would be wrong.
        skippedPartial++;
        listedIds.push(pageExternalId(plainId(result.id)));
        continue;
      }
      const id = plainId(result.id);
      // A database's rows belong to the databases source.
      if (isDatabaseRow(result)) {
        skippedRows++;
        if (known[id] !== undefined || cursor.retireRowCopies) retire(id);
        continue;
      }
      if (isTrashed(result)) {
        if (known[id] !== undefined) retire(id);
        continue;
      }
      await readIfChanged(result);
    }

    const incomplete = response.request_status?.type === "incomplete";
    const snapshotDirty = Boolean(cursor.snapshotDirty) || skippedPartial > 0 || incomplete;
    const snapshotIds = [...(cursor.snapshotIds ?? []), ...listedIds];

    if (skippedPartial || skippedRows || skippedUnreadable) {
      log.info(
        `Skipped: ${skippedPartial} partial, ${skippedRows} db rows, ${skippedUnreadable} unreadable`,
      );
    }

    if (response.has_more) {
      const next = response.next_cursor!;
      log.info(`Synced ${documents.length} documents (${snapshotIds.length} ids listed so far)`);
      return syncPage(
        documents,
        {
          ...cursor,
          known,
          snapshotIds,
          snapshotDirty: snapshotDirty || undefined,
          startCursor: next,
          pageCursors: [...(cursor.pageCursors ?? []), next],
        },
        { hasMore: true, deletedExternalIds },
      );
    }

    // ── The listing is complete ─────────────────────────────────────

    const listed = new Set(snapshotIds);
    const missing: Record<string, string> = {};
    let lookups = 0;
    for (const id of incomplete ? [] : Object.keys(known)) {
      if (listed.has(pageExternalId(id))) continue;
      const since = cursor.missing?.[id];
      if (since) {
        // Already looked up. It comes back by being listed again.
        if (Date.now() - Date.parse(since) < FORGET_MISSING_MS) missing[id] = since;
        else delete known[id];
        continue;
      }
      if (lookups++ >= LOOKUPS_PER_PASS) {
        present(id);
        continue;
      }
      signal?.throwIfAborted();
      const found = await lookUpPage(this.client, id);
      if (found.kind === "trashed") {
        retire(id);
      } else if (found.kind === "not-found") {
        // Deleted for good or no longer shared. Snapshots that leave it out let
        // the gateway delete it once that has lasted.
        missing[id] = new Date().toISOString();
      } else if (found.kind === "exists" && isDatabaseRow(found.page)) {
        retire(id);
      } else if (found.kind === "exists") {
        // Notion's search lags behind a move, and can leave a page out.
        await readIfChanged(found.page);
      } else {
        present(id);
      }
    }
    const presentExternalIds = [...(cursor.snapshotIds ?? []), ...listedIds];

    const finished: NotionPagesCursor = {
      known,
      lastReadAt: cursor.lastReadAt,
      lastSnapshotAt: cursor.lastSnapshotAt,
      ...(Object.keys(missing).length > 0 ? { missing } : {}),
    };
    log.info(
      `Listed ${Object.keys(known).length} pages: ${documents.length} documents, ` +
        `${deletedExternalIds.length} deletions, ${Object.keys(missing).length} not found`,
    );

    // The pass that retires the copies of rows must have seen every row.
    if (snapshotDirty) {
      if (cursor.retireRowCopies) finished.retireRowCopies = true;
      if (!cursor.snapshotMode) return syncPage(documents, finished, { deletedExternalIds });
      const issue = new SnapshotEnumeration(["pages"])
        .gap("pages", "Notion search did not describe every page")
        .withheldIssue();
      log.warn("Notion search did not describe every page; its snapshot is withheld this time");
      // Neither mark moves, so the next pass reads and asserts everything again.
      return syncPage(documents, finished, { deletedExternalIds, issues: issue ? [issue] : [] });
    }

    const now = new Date().toISOString();
    if (cursor.rereading) finished.lastReadAt = now;
    if (!cursor.snapshotMode) return syncPage(documents, finished, { deletedExternalIds });
    finished.lastSnapshotAt = now;
    await this.files?.retain(presentExternalIds);
    return syncPage(documents, finished, {
      deletedExternalIds,
      presentExternalIds,
      membershipCoverage: "all-history",
      issues: [],
    });
  }

  /** Decide what the pass that starts now reads and asserts. */
  private startPass(cursor: NotionPagesCursor): NotionPagesCursor {
    const rereading = cursor.rereading || isSnapshotDue(cursor.lastReadAt, SNAPSHOT_INTERVAL_MS);
    return {
      ...cursor,
      startCursor: undefined,
      pageCursors: undefined,
      snapshotIds: undefined,
      snapshotDirty: undefined,
      rereading,
      snapshotMode:
        rereading ||
        cursor.snapshotMode ||
        (cursor.missing !== undefined &&
          isSnapshotDue(cursor.lastSnapshotAt, MISSING_SNAPSHOT_INTERVAL_MS)),
    };
  }
}
