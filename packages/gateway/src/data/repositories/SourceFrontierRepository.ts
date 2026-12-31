// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * How current each device that contributes to a source has left it.
 *
 * One row per device, because a source read by several devices is not current
 * because one of them is. Written in the transaction that stores the page the
 * report travelled with, so a date can never be ahead of the data behind it.
 *
 * A cycle can take several runs, and a later run did not look again at what an
 * earlier one had passed. So a cycle is dated by its first page, kept in
 * `pending_started_at` until the page that ends it.
 */

import { SOURCE_FRONTIER_LIMITS, type SourceFrontierReport } from "@omnesis/types";
import type { Db } from "../types.js";

/** Every instant is epoch milliseconds on the gateway's clock. */
export interface StoredSourceFrontier {
  sourceId: string;
  deviceId: string;
  /** When the last completed read of the service began. */
  checkedThrough: number | null;
  /** Everything the service knew by then is stored. */
  vouchedThrough: number | null;
  /** What the last completed read could not reach. */
  gaps: string[];
  normalDelayMs: number | null;
  /** A walk of the service is part-way: its pages arrive and none has ended it. */
  walking: boolean;
  queuedCount: number;
  queuedOldestAt: number | null;
  /** When a report last arrived, whatever it said. */
  reportedAt: number;
  /** When the owner was told this device's reads stopped. */
  stoppedToldAt: number | null;
  /** When the owner was asked whether to keep waiting for this device. */
  quietAskedAt: number | null;
  /** When the owner answered that they want to. */
  quietKeptAt: number | null;
  /** When the owner chose to stop waiting for this device. */
  setAsideAt: number | null;
}

interface FrontierRow {
  source_id: string;
  device_id: string;
  checked_through: number | null;
  vouched_through: number | null;
  gaps: string;
  normal_delay_ms: number | null;
  pending_started_at: number | null;
  pending_gaps: string;
  queued_count: number;
  queued_oldest_at: number | null;
  reported_at: number;
  stopped_told_at: number | null;
  quiet_asked_at: number | null;
  quiet_kept_at: number | null;
  set_aside_at: number | null;
  wiped_at: number | null;
}

export function createSourceFrontiersTable(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS source_frontiers (
      source_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      checked_through INTEGER,
      vouched_through INTEGER,
      gaps TEXT NOT NULL DEFAULT '[]',
      normal_delay_ms INTEGER,
      pending_started_at INTEGER,
      pending_gaps TEXT NOT NULL DEFAULT '[]',
      queued_count INTEGER NOT NULL DEFAULT 0,
      queued_oldest_at INTEGER,
      reported_at INTEGER NOT NULL,
      stopped_told_at INTEGER,
      quiet_asked_at INTEGER,
      quiet_kept_at INTEGER,
      set_aside_at INTEGER,
      wiped_at INTEGER,
      PRIMARY KEY (source_id, device_id)
    )
  `);
}

/** One page's effect on its device's frontier. */
export interface SourceFrontierPage {
  sourceId: string;
  deviceId: string;
  hasMore: boolean;
  /** False when the device still holds some of what it read, so no date may move. */
  delivered?: boolean;
  /** Absent when the run said nothing about how current it left the source. */
  report?: SourceFrontierReport;
}

function parseGaps(json: string): string[] {
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed) ? parsed.filter((gap) => typeof gap === "string") : [];
}

function mergeGaps(a: readonly string[], b: readonly string[]): string[] {
  return [...new Set([...a, ...b])].slice(0, SOURCE_FRONTIER_LIMITS.gaps);
}

function later(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  return b === null ? a : Math.max(a, b);
}

/** A date from a device whose clock runs ahead of the gateway's, moved back by the difference. */
function onGatewayClock(iso: string, sentAt: string, now: number): number | null {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  const sent = Date.parse(sentAt);
  const ahead = Number.isNaN(sent) ? 0 : Math.max(0, sent - now);
  return Math.min(at - ahead, now);
}

/** Runs inside the transaction that stores the page. */
export function commitSourceFrontier(db: Db, page: SourceFrontierPage, now = Date.now()): void {
  const row = db
    .prepare<[string, string], FrontierRow>(
      "SELECT * FROM source_frontiers WHERE source_id = ? AND device_id = ?",
    )
    .get(page.sourceId, page.deviceId);
  const { report } = page;
  if (!report) {
    if (!row) return;
    // A silent page inside a cycle leaves the cycle undatable: zero is older
    // than any date a later page could add. One that ends it closes the cycle
    // and moves nothing.
    db.prepare(
      `UPDATE source_frontiers SET pending_started_at = ?, pending_gaps = '[]'
        WHERE source_id = ? AND device_id = ?`,
    ).run(page.hasMore ? 0 : null, page.sourceId, page.deviceId);
    return;
  }
  const started = onGatewayClock(report.readStartedAt, report.sentAt, now);
  // A read that began before its data was wiped may speak for data that is gone.
  const datable = started !== null && started >= (row?.wiped_at ?? 0);
  const cycleStarted = datable ? Math.min(row?.pending_started_at ?? started, started) : 0;
  const cycleGaps = mergeGaps(row ? parseGaps(row.pending_gaps) : [], report.gaps ?? []);
  let checked = row?.checked_through ?? null;
  let vouched = row?.vouched_through ?? null;
  let gaps = row ? parseGaps(row.gaps) : [];
  if (!page.hasMore && page.delivered !== false && cycleStarted > 0) {
    checked = later(checked, cycleStarted);
    gaps = cycleGaps;
    const claim =
      report.vouchedThrough === undefined || cycleGaps.length > 0
        ? null
        : onGatewayClock(report.vouchedThrough, report.sentAt, now);
    if (claim !== null) vouched = later(vouched, Math.min(claim, cycleStarted));
  }
  const oldest = report.queued?.oldestAt;
  db.prepare(
    `INSERT INTO source_frontiers
       (source_id, device_id, checked_through, vouched_through, gaps, normal_delay_ms,
        pending_started_at, pending_gaps, queued_count, queued_oldest_at, reported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(source_id, device_id) DO UPDATE SET
       checked_through = excluded.checked_through,
       vouched_through = excluded.vouched_through,
       gaps = excluded.gaps,
       normal_delay_ms = COALESCE(excluded.normal_delay_ms, normal_delay_ms),
       pending_started_at = excluded.pending_started_at,
       pending_gaps = excluded.pending_gaps,
       queued_count = excluded.queued_count,
       queued_oldest_at = excluded.queued_oldest_at,
       reported_at = excluded.reported_at,
       quiet_asked_at = NULL,
       quiet_kept_at = NULL,
       set_aside_at = NULL`,
  ).run(
    page.sourceId,
    page.deviceId,
    checked,
    vouched,
    JSON.stringify(gaps),
    report.normalDelayMs ?? null,
    page.hasMore ? cycleStarted : null,
    page.hasMore ? JSON.stringify(cycleGaps) : "[]",
    report.queued?.count ?? 0,
    oldest === undefined ? null : onGatewayClock(oldest, report.sentAt, now),
    now,
  );
}

export function listSourceFrontiers(db: Db, sourceId?: string): StoredSourceFrontier[] {
  const rows =
    sourceId === undefined
      ? db
          .prepare<[], FrontierRow>("SELECT * FROM source_frontiers ORDER BY source_id, device_id")
          .all()
      : db
          .prepare<[string], FrontierRow>(
            "SELECT * FROM source_frontiers WHERE source_id = ? ORDER BY device_id",
          )
          .all(sourceId);
  return rows.map((row) => ({
    sourceId: row.source_id,
    deviceId: row.device_id,
    checkedThrough: row.checked_through,
    vouchedThrough: row.vouched_through,
    gaps: parseGaps(row.gaps),
    normalDelayMs: row.normal_delay_ms,
    walking: row.pending_started_at !== null,
    queuedCount: row.queued_count,
    queuedOldestAt: row.queued_oldest_at,
    reportedAt: row.reported_at,
    stoppedToldAt: row.stopped_told_at,
    quietAskedAt: row.quiet_asked_at,
    quietKeptAt: row.quiet_kept_at,
    setAsideAt: row.set_aside_at,
  }));
}

const MARKS = {
  "stopped-told": "stopped_told_at",
  "quiet-asked": "quiet_asked_at",
  "quiet-kept": "quiet_kept_at",
  "set-aside": "set_aside_at",
} as const;

export type SourceFrontierMark = keyof typeof MARKS;

/**
 * Record what the owner was told or decided about one device's part of a
 * source. A device that has never reported gets a row to hold it, so an owner
 * is told once rather than on every check.
 */
export function markSourceFrontier(
  db: Db,
  sourceId: string,
  deviceId: string,
  mark: SourceFrontierMark,
  at: number | null,
  now = Date.now(),
): void {
  const column = MARKS[mark];
  db.prepare(
    `INSERT INTO source_frontiers (source_id, device_id, reported_at, ${column}) VALUES (?, ?, ?, ?)
     ON CONFLICT(source_id, device_id) DO UPDATE SET ${column} = excluded.${column}`,
  ).run(sourceId, deviceId, now, at);
}

/**
 * The stored data of a source, or of one device's stream of it, was wiped and
 * is about to be read again. Which devices report stays known, so nothing
 * falls back to trusting the clock while they are still reading.
 */
export function resetSourceFrontiers(
  db: Db,
  sourceId: string,
  deviceId?: string,
  now = Date.now(),
): void {
  db.prepare(
    `UPDATE source_frontiers
        SET checked_through = NULL, vouched_through = NULL, gaps = '[]',
            pending_started_at = NULL, pending_gaps = '[]',
            reported_at = $now, wiped_at = $now
      WHERE source_id = $source AND ($device IS NULL OR device_id = $device)`,
  ).run({ now, source: sourceId, device: deviceId ?? null });
}

export function deleteSourceFrontiers(db: Db, sourceId: string, deviceId?: string): void {
  if (deviceId === undefined) {
    db.prepare("DELETE FROM source_frontiers WHERE source_id = ?").run(sourceId);
  } else {
    db.prepare("DELETE FROM source_frontiers WHERE source_id = ? AND device_id = ?").run(
      sourceId,
      deviceId,
    );
  }
}
