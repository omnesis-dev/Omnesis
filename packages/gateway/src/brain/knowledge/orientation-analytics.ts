// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { intervalOverlapsWindow } from "@omnesis/core";
import { resolveTemporalRange } from "../../enrichment/temporal/temporal-range.js";
import { raceAbort } from "../decision-call.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { localDay, orientationWindow } from "./orientation-clock.js";
import type { AnalyticsDb } from "../../analytics-db.js";
import type { AnalyticsTemporalProjectionRow } from "../../analytics/temporal-projection-store.js";
import type { OrientationScheduleEntry, OwnerOrientationRequest } from "./orientation-types.js";

// Leave the rest of the turn context deadline to the SQLite reader.
const ANALYTICS_MS = 50;
export const MAX_SCHEDULE_ENTRIES = 24;
const MAX_SCHEDULE_BYTES = 12 * 1024;
type ScheduleReader = Pick<AnalyticsDb, "queryTemporalProjections">;
// DuckDB has no per-query abort signal here. Avoid adding more optional
// reads to the same pool while a timed-out one is still draining.
const draining = new WeakSet<ScheduleReader>();

/** Fingerprint the common fields of a scheduled event and its document.
 * Neither a primary key nor an ingestion clock detects a moved appointment. */
export function eventFingerprint(title: string, start: string, end: string): string {
  return createHash("sha256")
    .update(JSON.stringify([title.trim(), start, end]))
    .digest("base64url");
}

// Day-precision fields are calendar dates in the reader's zone. Resolve both
// local midnights so even a 23- or 25-hour day ends on the right boundary.
export function localProjectionBounds(
  row: Pick<
    AnalyticsTemporalProjectionRow,
    "precision" | "startMs" | "endExclusiveMs" | "startCanonical" | "endCanonical"
  >,
  timeZone: string,
) {
  if (row.precision === "instant")
    return { startMs: row.startMs, endExclusiveMs: row.endExclusiveMs };
  try {
    const range = resolveTemporalRange({
      from: row.startCanonical,
      to: row.endCanonical,
      timeZone,
    });
    return { startMs: range.fromMs, endExclusiveMs: range.toExclusiveMs };
  } catch {
    return undefined;
  }
}

function entry(
  row: AnalyticsTemporalProjectionRow,
  request: OwnerOrientationRequest,
  fromMs: number,
  toExclusiveMs: number,
): OrientationScheduleEntry | undefined {
  if (
    !row.documentExternalId ||
    !row.sourceId ||
    row.documentExternalId.length > 1024 ||
    row.sourceId.length > 512 ||
    row.status !== "active" ||
    row.modality !== "scheduled" ||
    (row.kind !== "appointment" && row.kind !== "event") ||
    isBrainExcludedSource(request.excludedSources, row.sourceId) ||
    !row.label ||
    row.label.length > 180 ||
    row.startCanonical.length > 32 ||
    row.endCanonical.length > 32 ||
    row.allDay !== (row.precision === "day")
  )
    return;
  const projectedAt = Date.parse(row.projectedAt);
  const sourceUpdatedAt = row.sourceUpdatedAt === null ? null : Date.parse(row.sourceUpdatedAt);
  if (
    !Number.isFinite(projectedAt) ||
    (sourceUpdatedAt !== null && !Number.isFinite(sourceUpdatedAt))
  )
    return;
  const bounds = localProjectionBounds(row, request.timeZone);
  if (!bounds || !intervalOverlapsWindow(bounds, { fromMs, toExclusiveMs })) return;
  return {
    sourceId: row.sourceId,
    externalId: row.documentExternalId,
    fingerprint: eventFingerprint(row.label, row.startCanonical, row.endCanonical),
    projectedAt,
    sourceUpdatedAt,
  };
}

/** DuckDB pads the range on both sides for day-only values. A full week
 * can be entirely yesterday's events, and a full morning can bury the
 * next appointment. Use at most three fixed seeks on one shared timeout. */
export async function readAnalyticsSchedule(
  analyticsDb: ScheduleReader | undefined,
  request: OwnerOrientationRequest,
  signal: AbortSignal,
): Promise<OrientationScheduleEntry[]> {
  if (!analyticsDb || signal.aborted || draining.has(analyticsDb)) return [];
  const w = orientationWindow(request);
  const stop = AbortSignal.any([signal, AbortSignal.timeout(ANALYTICS_MS)]);
  const read = async (fromMs: number, toMs: number, start?: number) => {
    if (stop.aborted || draining.has(analyticsDb)) return [];
    let pending: Promise<AnalyticsTemporalProjectionRow[]> | undefined;
    try {
      pending = analyticsDb.queryTemporalProjections({
        fromMs,
        toMs,
        statuses: ["active"],
        modalities: ["scheduled"],
        kinds: ["appointment", "event"],
        limit: MAX_SCHEDULE_ENTRIES,
        ...(start === undefined
          ? {}
          : { after: { startMs: start, endExclusiveMs: start, originRank: -1, id: "" } }),
      });
      const rows = await raceAbort(pending, stop);
      return rows.slice(0, MAX_SCHEDULE_ENTRIES);
    } catch {
      // An unavailable or slow analytics store must not suppress the other views.
      if (pending && stop.aborted) {
        draining.add(analyticsDb);
        const finished = () => draining.delete(analyticsDb);
        void pending.then(finished, finished);
      }
      return [];
    }
  };
  const week = await read(w.weekStart, w.weekEnd);
  // An all-day start uses the UTC key for the date, while a timed event
  // uses its absolute instant. Include the earlier of the two boundaries.
  const remaining =
    week.length < MAX_SCHEDULE_ENTRIES
      ? []
      : await read(
          w.todayStart,
          w.weekEnd,
          Math.min(w.todayStart, Date.parse(localDay(w.todayStart, w.timeZone))),
        );
  const upcoming =
    remaining.length < MAX_SCHEDULE_ENTRIES ? [] : await read(w.now, w.weekEnd, w.now);
  if (signal.aborted) return [];
  const unique = new Map<string, OrientationScheduleEntry | null>();
  // Interleave the slices before cutting to the transfer budget. Even if
  // the first fills every slot, keep the next few upcoming commitments.
  for (let i = 0; i < MAX_SCHEDULE_ENTRIES; i++) {
    for (const [rows, from] of [
      [remaining, w.todayStart],
      [upcoming, w.now],
      [week, w.weekStart],
    ] as const) {
      const row = rows[i];
      if (!row) continue;
      const item = entry(row, request, from, w.weekEnd);
      if (!item) continue;
      const key = JSON.stringify([item.sourceId, item.externalId]);
      const prior = unique.get(key);
      // Conflicting versions across the reads are unsafe to merge.
      if (prior === undefined) unique.set(key, item);
      else if (
        prior &&
        (prior.fingerprint !== item.fingerprint || prior.sourceUpdatedAt !== item.sourceUpdatedAt)
      )
        unique.set(key, null);
    }
  }
  const schedule: OrientationScheduleEntry[] = [];
  let bytes = 2;
  for (const item of unique.values()) {
    if (!item) continue;
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes + size > MAX_SCHEDULE_BYTES) continue;
    schedule.push(item);
    bytes += size;
    if (schedule.length === MAX_SCHEDULE_ENTRIES) break;
  }
  return schedule;
}
