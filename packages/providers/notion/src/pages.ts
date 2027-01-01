// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, toErrorMessage } from "@omnesis/core";
import { syncPage, emptySync, SnapshotEnumeration } from "@omnesis/source-sdk";
import { SyncError } from "@omnesis/types";
import { mapNotionApiError } from "./api-error.js";
import { pageToDocument } from "./normalizer.js";
import {
  INCREMENTAL_MARGIN_MS,
  shouldEnterSnapshotMode,
  accumulateSnapshotIds,
  truncateIsoToMinute,
} from "./snapshot-state.js";
import {
  isInaccessibleNotionError,
  isNotionObjectNotFound,
  type NotionClient,
  type PageContent,
} from "./client.js";
import type { SyncOptions, SyncResult } from "@omnesis/source-sdk";
import type { DocumentInput, ProviderId, SourceId } from "@omnesis/types";
import type { PageObjectResponse } from "@notionhq/client/build/src/api-endpoints.js";
import type { AttachedFiles, FileBudget, NotionFileReader } from "./file-reader.js";
import type { NotionPagesCursor, UserMap } from "./types.js";

const log = createLogger("source:notion-pages");

function isFullPage(result: unknown): result is PageObjectResponse {
  return (
    typeof result === "object" &&
    result !== null &&
    "properties" in result &&
    (result as { object?: string }).object === "page"
  );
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
      content.markdown,
      this.sourceId,
      this.providerId,
      this.userMap,
      content.linkedPageIds,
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
        if (!isFullPage(page) || page.archived || page.in_trash || this.isTooOld(page)) {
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

  private async runSync(
    cursor: NotionPagesCursor | null,
    budget: FileBudget | undefined,
    signal: AbortSignal | undefined,
  ): Promise<SyncResult<NotionPagesCursor>> {
    // Snapshot mode: walk the entire search list (ignoring incremental
    // cutoff) and accumulate every page ID. On completion (has_more=false),
    // we emit `presentExternalIds` so the gateway can delete pages that
    // were archived/trashed in Notion. Triggered by cadence; persists
    // across multi-page sync runs via cursor.snapshotMode + snapshotIds.
    const snapshotMode = shouldEnterSnapshotMode(cursor);

    const passStartedAt = cursor?.passStartedAt ?? new Date().toISOString();
    const response = await this.client.searchPages(cursor?.startCursor);
    const nextCursor = response.next_cursor;
    const pageCursors = cursor?.pageCursors ?? [];
    if (
      typeof response.has_more !== "boolean" ||
      (response.has_more
        ? typeof nextCursor !== "string" ||
          nextCursor.trim().length === 0 ||
          nextCursor.length > 1024 ||
          nextCursor === cursor?.startCursor ||
          pageCursors.includes(nextCursor) ||
          pageCursors.length >= 10_000
        : nextCursor !== null && nextCursor !== undefined)
    ) {
      throw new SyncError(
        "transient",
        "Notion search returned invalid or repeated pagination; reconciliation withheld",
      );
    }

    const documents: DocumentInput[] = [];
    const deletedExternalIds: string[] = [];
    let newestEditedTime = cursor?.pendingEditedTime ?? cursor?.lastEditedTime;
    let reachedCutoff = false;
    const snapshotIdsThisPage: string[] = [];

    // Compute the incremental cutoff time (with safety margin)
    let incrementalCutoff: string | undefined;
    if (!snapshotMode && cursor?.lastEditedTime) {
      const cutoffMs = new Date(cursor.lastEditedTime).getTime() - INCREMENTAL_MARGIN_MS;
      incrementalCutoff = new Date(cutoffMs).toISOString();
    }

    log.info(
      `Search returned ${response.results.length} results, has_more=${response.has_more}, snapshotMode=${snapshotMode}`,
    );

    let skippedPartial = 0;
    let skippedDbRow = 0;
    let skippedArchived = 0;
    let skippedUnreadable = 0;

    for (const result of response.results) {
      signal?.throwIfAborted();
      if (!isFullPage(result)) {
        skippedPartial++;
        continue;
      }

      const page = result;

      // Skip database rows — handled by databases source
      if (page.parent.type === "database_id") {
        skippedDbRow++;
        continue;
      }

      // Skip archived or trashed pages
      if (page.archived || ("in_trash" in page && page.in_trash)) {
        skippedArchived++;
        continue;
      }

      // Snapshot mode records every reachable page ID so the gateway
      // can diff against its known set. Order matters: this happens
      // BEFORE the incremental cutoff check so a page edited long ago
      // (skipped by the cutoff in normal runs) still counts as "present".
      //
      // CRITICAL: must format the ID exactly the same way `pageToDocument`
      // does (`page-${page.id.replace(/-/g, "")}`). Notion's API returns
      // hyphenated UUIDs (`a1b0ccee-9dcd-498d-…`) while we store docs
      // under prefixed hyphenless externalIds (`page-a1b0ccee9dcd498d…`).
      // Pushing the raw `page.id` here would make every reconcile compare
      // hyphenated UUIDs against prefixed-hyphenless externalIds, match
      // nothing, and delete every notion-pages doc. Caught live during
      // Tier 4 of the sources-qa Phase 4 validation.
      //
      // The documents its files already have are named with it, so a page whose
      // blocks are not read below keeps them.
      const pageExternalId = `page-${page.id.replace(/-/g, "")}`;
      if (snapshotMode) snapshotIdsThisPage.push(pageExternalId);
      const nameFiles = (listed?: PageContent["files"]) => {
        if (snapshotMode && this.files) {
          snapshotIdsThisPage.push(...this.files.presentIds(pageExternalId, listed));
        }
      };

      // Incremental sync: stop when we reach pages older than the cutoff
      if (incrementalCutoff && page.last_edited_time < incrementalCutoff) {
        reachedCutoff = true;
        break;
      }

      // Apply data retention cutoff. This is a per-document skip, NOT a
      // stop-paging signal: search is sorted by `last_edited_time`, so an
      // old-created page can sit anywhere in the stream (e.g. an old note
      // edited recently). Halting here would drop in-retention,
      // recently-edited pages on later search pages. Only the monotonic
      // `last_edited_time` cutoff above may short-circuit pagination.
      if (this.isTooOld(page)) {
        nameFiles();
        continue;
      }

      // A page search just listed can be gone by the time its blocks are read.
      // Skip it rather than fail the run. It is still counted present above, so
      // a snapshot never deletes a page on the strength of one failed fetch, and
      // its stored copy stays as it was until a later run reads it: the next run
      // when it was the newest page, otherwise its next edit or the next
      // snapshot rewalk. A restricted page is a missing capability rather than a
      // vanished page, so it still fails the run as a permission error.
      let content: PageContent;
      try {
        content = await this.client.getPageContent(page.id);
      } catch (err) {
        if (!isNotionObjectNotFound(err)) throw err;
        skippedUnreadable++;
        log.warn(`Page ${page.id} is not readable; skipped this run`);
        nameFiles();
        continue;
      }

      // Track the newest edited time for the next cursor
      if (!newestEditedTime || page.last_edited_time > newestEditedTime) {
        newestEditedTime = page.last_edited_time;
      }

      const rendered = await this.render(page, content, budget, signal);
      documents.push(rendered.parent, ...rendered.documents);
      deletedExternalIds.push(...rendered.deletedExternalIds);
      nameFiles(content.files);
    }

    if (skippedPartial || skippedDbRow || skippedArchived || skippedUnreadable) {
      log.info(
        `Skipped: ${skippedPartial} partial, ${skippedDbRow} db rows, ${skippedArchived} archived, ${skippedUnreadable} unreadable`,
      );
    }

    // Snapshot accumulation across the multi-page run. The IDs are kept on
    // the cursor so the next sync() call can pick up where we left off.
    const accumulatedSnapshotIds = accumulateSnapshotIds(
      cursor?.snapshotIds,
      snapshotIdsThisPage,
      snapshotMode,
    );

    // A partial object is a page Notion acknowledged but would not describe.
    // It is invisible to the enumeration and indistinguishable, from the
    // snapshot's side, from a page that no longer exists — so it poisons the
    // whole rewalk rather than quietly shrinking it.
    const snapshotDirty = snapshotMode && (skippedPartial > 0 || Boolean(cursor?.snapshotDirty));

    // hasMore: keep paging if Notion has more results AND we haven't
    // short-circuited on the incremental cutoff. In snapshot mode we
    // never short-circuit, so hasMore == response.has_more.
    const hasMore = response.has_more && (snapshotMode || !reachedCutoff);

    // Persist the watermark truncated to the minute boundary — Notion's
    // `last_edited_time` is minute-granular at the source, so any
    // sub-minute precision we'd otherwise carry forward is illusory and
    // makes the next cycle's `>` comparison inconsistent across reboots.
    const persistedEditedTime = newestEditedTime
      ? truncateIsoToMinute(newestEditedTime < passStartedAt ? newestEditedTime : passStartedAt)
      : newestEditedTime;

    if (snapshotMode && !hasMore) {
      // Snapshot complete — emit presentExternalIds and stamp lastSnapshotAt.
      // Empty arrays are meaningful here: an emptied workspace tells the
      // gateway to delete every Notion page doc. A rewalk that could not read
      // every result it was handed is a different thing entirely, and says
      // nothing at all.
      const newCursor: NotionPagesCursor = {
        lastEditedTime: persistedEditedTime,
        startCursor: undefined,
        lastSnapshotAt: new Date().toISOString(),
        // Clear snapshot transients.
        snapshotMode: false,
        snapshotIds: undefined,
        snapshotDirty: undefined,
      };
      if (snapshotDirty) {
        const issue = new SnapshotEnumeration(["pages"])
          .gap("pages", "Notion search returned partial page objects")
          .withheldIssue();
        log.warn(
          `Snapshot rewalk finished with ${accumulatedSnapshotIds?.length ?? 0} ids enumerated ` +
            `but at least one search result came back partial — withholding presentExternalIds. ` +
            `The rewalk will be re-attempted on the next cycle.`,
        );
        // `lastSnapshotAt` is the "a snapshot happened" mark that gates the
        // rewalk cadence, so stamping it here would put deletion detection off
        // for a full interval on the strength of a rewalk that produced
        // nothing. Leave it where the last completed rewalk left it, exactly as
        // the databases source does, so the next cycle rewalks again.
        return syncPage(
          documents,
          { ...newCursor, lastSnapshotAt: cursor?.lastSnapshotAt },
          { hasMore: false, deletedExternalIds, issues: issue ? [issue] : [] },
        );
      }
      const presentExternalIds = accumulatedSnapshotIds ?? [];
      await this.files?.retain(presentExternalIds);
      log.info(
        `Snapshot complete: ${presentExternalIds.length} ids enumerated, ${documents.length} updated this page`,
      );
      return syncPage(documents, newCursor, {
        hasMore: false,
        deletedExternalIds,
        presentExternalIds,
        membershipCoverage: "all-history",
        issues: [],
      });
    }

    if (documents.length === 0 && !response.has_more && !snapshotMode && !cursor?.startCursor) {
      return emptySync({ ...cursor, startCursor: undefined, pageCursors: undefined });
    }

    const newCursor: NotionPagesCursor = {
      lastEditedTime: hasMore ? cursor?.lastEditedTime : persistedEditedTime,
      passStartedAt: hasMore ? passStartedAt : undefined,
      pendingEditedTime: hasMore ? newestEditedTime : undefined,
      startCursor: hasMore ? (nextCursor ?? undefined) : undefined,
      pageCursors: hasMore ? [...pageCursors, nextCursor!] : undefined,
      lastSnapshotAt: cursor?.lastSnapshotAt,
      snapshotMode,
      snapshotIds: accumulatedSnapshotIds,
      snapshotDirty: snapshotDirty ? true : undefined,
    };

    log.info(
      `Synced ${documents.length} documents (hasMore=${hasMore}, cursor=${newCursor.startCursor ?? "none"}, snapshot=${snapshotMode ? (accumulatedSnapshotIds?.length ?? 0) : "off"})`,
    );

    return syncPage(documents, newCursor, { hasMore, deletedExternalIds });
  }
}
