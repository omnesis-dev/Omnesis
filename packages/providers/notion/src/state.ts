// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What each Notion source persists between runs, and how a cursor stored by
 * an earlier version becomes one this version reads. The envelope's version
 * says which step applies.
 */

import { isNotionPagesCursor, isNotionDatabasesCursor } from "./types.js";
import { UNREAD } from "./ledger.js";
import { tableNameOf } from "./schema-mapper.js";
import type { SourceStateSpec } from "@omnesis/source-sdk";
import type { NotionPagesCursor, NotionDatabasesCursor } from "./types.js";

/**
 * `known` holds an entry of some sixty bytes for every page of the workspace.
 * `snapshotIds` names as many while a pass is under way.
 */
export const notionPagesStateSpec: SourceStateSpec<NotionPagesCursor> = {
  version: 3,

  migrate: {
    /** Nothing version 1 or 2 stored is read by version 3, so this step keeps it as it is. */
    1: (prior: unknown): unknown | null => (isNotionPagesCursor(prior) ? prior : null),
    /**
     * Version 2 kept no record of each page, stored every database row as a
     * page too, and left out what stands under a toggle heading. All three are
     * mended by a pass that knows nothing and so reads everything, in place.
     */
    2: (prior: unknown): unknown | null =>
      isNotionPagesCursor(prior) ? { retireRowCopies: true } : null,
  },

  decode(value: unknown): NotionPagesCursor | null {
    return isNotionPagesCursor(value) ? value : null;
  },

  /** A runaway guard, not a capacity limit: room for some 250,000 pages. */
  maxBytes: 32 * 1024 * 1024,

  /**
   * Notion's search API always re-lists every reachable page, so a discarded
   * cursor costs one full re-walk (which the source treats as this cycle's
   * snapshot too) and loses nothing.
   */
  onUnreadable: "rebootstrap",
};

/**
 * `databases`, `skippedDbs` and `summaryHashes` hold what the last discovery
 * listed. `rows` has an entry of some sixty bytes for every row of every
 * database. One that is missing keeps an empty record and its place in
 * `missingDatabaseIds`, so that snapshots go on naming it as empty until the
 * gateway has deleted it.
 */
export const notionDatabasesStateSpec: SourceStateSpec<NotionDatabasesCursor> = {
  version: 3,

  decode(value: unknown): NotionDatabasesCursor | null {
    return isNotionDatabasesCursor(value) ? value : null;
  },

  migrate: {
    /**
     * Version 1 accumulated a rewalk's external ids in one workspace-wide
     * `snapshotIds` list, with no record of which database each came from.
     * Version 2 keeps a `SnapshotLedger` instead, because that attribution is
     * what lets a rewalk that could not read one database still vouch for the
     * rest.
     *
     * A list that no longer says where its ids came from cannot be split back
     * up, so a rewalk caught mid-flight by an upgrade is ended rather than
     * resumed: the next cycle starts a fresh one, which is the only kind that
     * can vouch for the whole workspace. `lastSnapshotAt` is left as it was —
     * unstamped for the abandoned rewalk — so that next cycle starts
     * immediately rather than waiting out the interval.
     *
     * The page cursor inside the database being walked goes too. Notion issues
     * a `start_cursor` for the query that produced it, and ending the rewalk
     * changes that query: the next call would filter on `last_edited_time`
     * while resuming a cursor minted for an unfiltered walk. Restarting the
     * current database costs one query and removes the question.
     *
     * Everything a rewalk did not own survives: the discovered database list,
     * the incremental watermark, the backoff ladder, the summary hashes and
     * the analytics baseline a completed database already rolled forward.
     */
    1: (prior: unknown): unknown | null => {
      if (!prior || typeof prior !== "object") return null;
      const {
        snapshotIds: _snapshotIds,
        snapshotDirty: _snapshotDirty,
        snapshotRowIdsByTable: _snapshotRowIdsByTable,
        ...rest
      } = prior as Record<string, unknown>;
      if (rest.inSnapshotMode === true) {
        delete rest.dbPageCursor;
        delete rest.emittedSummary;
      }
      return { ...rest, inSnapshotMode: false };
    },
    /**
     * Version 2 stored a row's properties without what is written on its page.
     * Every row is read once more: discovery starts over with no watermark, so
     * the pass is a rewalk. What an earlier rewalk learned about deletions and
     * the databases in backoff stays.
     */
    2: (prior: unknown): unknown | null => {
      if (!isNotionDatabasesCursor(prior)) return null;
      const { lastSnapshotRowIdsByTable: baseline } = prior as {
        lastSnapshotRowIdsByTable?: Record<string, string[]>;
      };
      const fresh: NotionDatabasesCursor = {
        phase: "discover",
        databases: [],
        currentDbIndex: 0,
        previousDatabases: prior.databases,
      };
      if (prior.skippedDbs) fresh.skippedDbs = prior.skippedDbs;
      if (prior.missingDatabaseIds) fresh.missingDatabaseIds = prior.missingDatabaseIds;
      // A database whose summary was written has a table too, whose rows that
      // baseline does not name if it is newer than the last rewalk.
      const rows: Record<string, string[]> = {};
      for (const id of Object.keys(prior.summaryHashes ?? {})) rows[tableNameOf(id)] = [];
      Object.assign(rows, baseline);
      if (Object.keys(rows).length > 0) {
        fresh.rows = Object.fromEntries(
          Object.entries(rows).map(([table, ids]) => [
            table,
            Object.fromEntries(ids.map((id) => [id, UNREAD])),
          ]),
        );
      }
      return fresh;
    },
  },

  /**
   * A runaway guard, not a capacity limit. Sized well above what even a
   * large personal workspace's total row count produces across one full
   * rewalk, so tripping it means a rewalk stopped completing rather than
   * that the workspace grew.
   */
  maxBytes: 64 * 1024 * 1024,

  /**
   * Discovery re-lists every database the integration can see and, absent a
   * watermark, queries every row in each — Notion doesn't purge a live
   * database or row on its own, so a discarded cursor costs one full re-walk
   * and loses nothing.
   */
  onUnreadable: "rebootstrap",
};
