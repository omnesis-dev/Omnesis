// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isSnapshotLedger, makeCursorValidator } from "@omnesis/source-sdk";
import type { SnapshotLedger, SyncCursor } from "@omnesis/source-sdk";
import type { NotionClient } from "./client.js";
import type { Place } from "./holders.js";
import type { Ledger } from "./ledger.js";

// ── Provider Context ────────────────────────────────────────────────

/** Map from Notion user ID to display name + email. */
export type UserMap = Map<string, { name: string; email?: string }>;

export interface NotionContext {
  client: NotionClient;
  accountId: string;
  dataCutoff?: string;
  userMap: UserMap;
  /** The Notion user who owns the integration, when Notion names one. */
  selfUserId?: string;
  /** Config dir the workspace's tokens live under — undefined means the default. */
  configDir?: string;
}

// ── Stored Tokens ───────────────────────────────────────────────────

export interface NotionTokens {
  access_token: string;
  refresh_token?: string;
  workspace_id: string;
  workspace_name: string;
  bot_id: string;
}

export interface NotionCredentials {
  client_id: string;
  client_secret: string;
}

// ── Pages Source Cursor ─────────────────────────────────────────────

export interface NotionPagesCursor extends SyncCursor {
  /** What was read of each page, by its id; see `ledger.ts`. */
  known?: Ledger;
  /** Notion's place in the listing of the pass under way. */
  startCursor?: string;
  /** Places the pass has been at, to reject a listing that goes in circles. */
  pageCursors?: string[];
  /** External ids of everything the pass has listed so far. */
  snapshotIds?: string[];
  /** What was dealt with already of the part of the listing at `startCursor`. */
  handled?: string[];
  /** The listing was started over once, after Notion forgot its place. */
  startedOver?: boolean;
  /** The listing is complete, and what it left out is being looked up. */
  settling?: boolean;
  /** Lookups left to the pass that may find nothing to do. */
  lookupsLeft?: number;
  /** The last page looked up that way, where the next pass goes on. */
  lookedUpTo?: string;
  /** Pages the pass may still read only because their turn has come. */
  rereadsLeft?: number;
  /** Notion refused to show the content of a page the pass listed. */
  refused?: boolean;
  /** The pass ends by naming everything that exists to the gateway. */
  snapshotMode?: boolean;
  /**
   * Notion would not describe something the pass listed. The gateway deletes
   * what a snapshot leaves out, so this pass must not send one.
   */
  snapshotDirty?: boolean;
  /** When the turn of every page to be read again last came (ISO 8601). */
  lastReadAt?: string;
  /** When a pass last named everything that exists (ISO 8601). */
  lastSnapshotAt?: string;
  /** Pages Notion no longer finds, and since when. */
  missing?: Record<string, string>;
  /** Those of them the pass still has to ask for once more. */
  recheck?: string[];
  /** Database rows were stored as pages too, and those copies are to be deleted. */
  retireRowCopies?: boolean;
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((entry) => typeof entry === "string");
}

function isStringRecord(v: unknown): v is Record<string, string> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.values(v).every((entry) => typeof entry === "string")
  );
}

export function isNotionPagesCursor(v: unknown): v is NotionPagesCursor {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  if (c.known !== undefined && !isStringRecord(c.known)) return false;
  if (c.missing !== undefined && !isStringRecord(c.missing)) return false;
  if (c.lastReadAt !== undefined && typeof c.lastReadAt !== "string") return false;
  if (c.rereadsLeft !== undefined && typeof c.rereadsLeft !== "number") return false;
  if (c.lookupsLeft !== undefined && typeof c.lookupsLeft !== "number") return false;
  if (c.lookedUpTo !== undefined && typeof c.lookedUpTo !== "string") return false;
  if (c.retireRowCopies !== undefined && typeof c.retireRowCopies !== "boolean") return false;
  if (c.startCursor !== undefined && typeof c.startCursor !== "string") return false;
  if (c.handled !== undefined && !isStringArray(c.handled)) return false;
  if (c.recheck !== undefined && !isStringArray(c.recheck)) return false;
  if (
    c.pageCursors !== undefined &&
    (!isStringArray(c.pageCursors) ||
      c.pageCursors.length > 10_000 ||
      c.pageCursors.some((token) => !token.trim() || token.length > 1024))
  )
    return false;
  if (c.lastSnapshotAt !== undefined && typeof c.lastSnapshotAt !== "string") return false;
  if (c.snapshotMode !== undefined && typeof c.snapshotMode !== "boolean") return false;
  if (c.snapshotIds !== undefined && !isStringArray(c.snapshotIds)) return false;
  if (c.snapshotDirty !== undefined && typeof c.snapshotDirty !== "boolean") return false;
  return true;
}

// ── Databases Source Cursor ─────────────────────────────────────────

export interface DatabaseMeta {
  /** Stable Notion database id. Kept as the cursor key for back-compat. */
  id: string;
  /** Notion API v5 data-source id used for schema retrieval and row queries. */
  dataSourceId?: string;
  title: string;
  lastEditedTime: string;
  /** Where it was listed; a page shows the databases on it by title. */
  place?: Place;
}

/** Backoff state for a database that returned 404/403 transiently. */
export interface SkippedDatabase {
  /** Consecutive failures — drives exponential backoff (1h → 6h → 24h). */
  failures: number;
  /** ISO 8601 — earliest time we should retry this database. */
  retryAfter: string;
  /** Last error code/message, kept for debugging. */
  lastError: string;
}

export interface NotionDatabasesCursor extends SyncCursor {
  phase: "discover" | "sync-db" | "done";
  /** Discovered databases to sync */
  databases: DatabaseMeta[];
  /** Index into databases array for current sync */
  currentDbIndex: number;
  /** Notion pagination cursor within current database query */
  dbPageCursor?: string;
  /** Whether we've emitted the summary doc for the current database */
  emittedSummary?: boolean;
  /** Start of the database pass; becomes the next incremental watermark. */
  passStartedAt?: string;
  /** ISO 8601 timestamp covered by the last completed pass */
  lastSyncTime?: string;
  /** Notion pagination cursor for database discovery search */
  discoveryCursor?: string;
  /** Map of databaseId → backoff state. Populated when a DB returns 404/403
   *  on retrieve/query; the entry causes the source to skip that DB until
   *  `retryAfter` passes. */
  skippedDbs?: Record<string, SkippedDatabase>;
  /** Map of databaseId → contentHash of the last summary doc emitted. Used
   *  to skip re-emitting unchanged summary docs every cycle. */
  summaryHashes?: Record<string, string>;

  // ── Snapshot reconciliation (deletion detection) ──────────────────
  /**
   * ISO 8601 timestamp of the last completed snapshot rewalk. Drives
   * the cadence: when older than `SNAPSHOT_INTERVAL_MS`, the next
   * sync-db cycle runs in snapshot mode (lastSyncTime ignored, every
   * row across every reachable DB is enumerated). On completion,
   * `presentExternalIds` is emitted to the gateway for set-difference
   * deletion of doc rows whose Notion source vanished — or, when a database
   * could not be read, one claim per database that was.
   */
  lastSnapshotAt?: string;
  /**
   * When true, the current sync-db cycle is a snapshot rewalk: lastSyncTime is
   * suppressed and every page's row + summary external IDs go into `snapshot`,
   * under the database they came from. Cleared when the rewalk reaches `done`.
   */
  inSnapshotMode?: boolean;
  /**
   * The in-progress rewalk's enumeration, one partition per database.
   *
   * Which database an id came from is the difference between "one database
   * would not open, so no deletion is detected anywhere" and "one database
   * would not open, so no deletion is detected in it". A database that reached
   * the end of its own row pages is covered and becomes a claim; one skipped,
   * cooling down or returned as a partial object is left uncovered and is not
   * vouched for. A database Notion acknowledged during discovery but would not
   * describe never enters `databases` at all, so it is recorded as the
   * ledger's blind spot — the one hole no partition can express.
   *
   * Cleared when the rewalk closes.
   */
  snapshot?: SnapshotLedger;
  /**
   * Set when a discovery page contained a database Notion acknowledged but
   * would not describe. Such a database never enters `databases`, so a rewalk
   * cannot enumerate it and cannot even know it is missing — its rows would be
   * absent from the snapshot and swept.
   *
   * Tracked on its own rather than on the rewalk's enumeration because
   * discovery runs *before* the cycle knows whether it is a rewalk: the flag
   * has to survive every discovery page and be handed to the rewalk at the
   * moment it starts, as that enumeration's blind spot, rather than being
   * tested against a snapshot mode that is not decided yet.
   */
  discoveryIncomplete?: boolean;
  /** The databases of the last pass, while a discovery replaces `databases`. */
  previousDatabases?: DatabaseMeta[];
  /** Since when those an incomplete discovery left out are not found (ISO 8601). */
  unsettledSince?: Record<string, string>;
  /**
   * Databases absent from a complete discovery. Keep naming their empty
   * partitions until they reappear, so gateway absence deadlines can mature
   * even when an unrelated database remains unreadable.
   */
  missingDatabaseIds?: string[];
  /** Since when each of them is missing (ISO 8601). */
  missingSince?: Record<string, string>;

  /** The discovery was started over once, after Notion forgot its place. */
  discoveryStartedOver?: boolean;
  /** Rows the pass may still read only because their turn has come. */
  rereadsLeft?: number;
  /** When the turn of every row to be read again last came (ISO 8601). */
  lastReadAt?: string;
  /** Databases a row was moved to, which are listed in full the next time. */
  relist?: string[];
  /**
   * What was read of each database's rows, by the name of its table; see
   * `ledger.ts`. An entry is also a row of the analytics table. A database that
   * is missing keeps an empty record, which says its table was there.
   */
  rows?: Record<string, Ledger>;
  /** How the current database is being listed. */
  walk?: DatabaseWalk;
  /** Ids of the rows listed so far of the current database. */
  listedRows?: string[];
  /** Rows dealt with already of the part of the listing at `dbPageCursor`. */
  handledRows?: string[];
}

/** One database's listing, over as many steps as it takes. */
export interface DatabaseWalk {
  /** Every row is listed, rather than those edited since the last pass. */
  full: boolean;
  /** The database's title or properties changed, so every row is written again. */
  changed?: boolean;
  /** Only rows created since then are left to list, where Notion cut the listing short. */
  createdFrom?: string;
  /** The listing was started over once, after Notion forgot its place. */
  startedOver?: boolean;
  /** Rows still to be looked up now that the listing is finished. */
  settling?: string[];
}

export function isNotionDatabasesCursor(v: unknown): v is NotionDatabasesCursor {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  if (c.passStartedAt !== undefined && typeof c.passStartedAt !== "string") return false;
  if (c.phase !== "discover" && c.phase !== "sync-db" && c.phase !== "done") {
    return false;
  }
  // `databases` and `currentDbIndex` are non-optional fields the source
  // dereferences without guards. Reject if missing/wrong-type so we fall
  // back to the cursor=null branch (re-discovery).
  if (!Array.isArray(c.databases)) return false;
  if (typeof c.currentDbIndex !== "number") return false;
  // The rewalk's enumeration is resumed by iterating its stored id arrays, so a
  // malformed ledger throws part-way through a page instead of being refused —
  // and a value that decodes and then throws leaves the source retrying the
  // same cursor forever, where `onUnreadable` cannot reach it.
  if (c.snapshot !== undefined && !isSnapshotLedger(c.snapshot)) return false;
  if (c.previousDatabases !== undefined && !Array.isArray(c.previousDatabases)) return false;
  if (
    c.rows !== undefined &&
    (typeof c.rows !== "object" || c.rows === null || !Object.values(c.rows).every(isStringRecord))
  )
    return false;
  if (c.listedRows !== undefined && !isStringArray(c.listedRows)) return false;
  if (c.handledRows !== undefined && !isStringArray(c.handledRows)) return false;
  if (c.missingDatabaseIds !== undefined && !isStringArray(c.missingDatabaseIds)) return false;
  if (c.missingSince !== undefined && !isStringRecord(c.missingSince)) return false;
  if (c.unsettledSince !== undefined && !isStringRecord(c.unsettledSince)) return false;
  if (c.relist !== undefined && !isStringArray(c.relist)) return false;
  return true;
}

export const validateNotionDatabasesCursor = makeCursorValidator(isNotionDatabasesCursor);
