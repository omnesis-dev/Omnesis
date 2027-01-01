// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { intervalOverlapsWindow } from "@omnesis/core";
import { resolveTemporalRange } from "../../enrichment/temporal/temporal-range.js";
import { raceAbort } from "../decision-call.js";
import { isBrainExcludedSource } from "../source-exclusion.js";
import { bookingKey, compact } from "./orientation-booking.js";
import { cuePrefix, isRoutingReference } from "./routing-terms.js";
import { common, namesBooking, words } from "./orientation-openings.js";
import {
  bookingDay,
  localDay,
  onRequestedDate,
  orientationWindow,
  type RequestedBooking,
} from "./orientation-clock.js";
import type { AnalyticsDb } from "../../analytics-db.js";
import type { AnalyticsTemporalProjectionRow } from "../../analytics/temporal-projection-store.js";
import type { OrientationScheduleEntry, OwnerOrientationRequest } from "./orientation-types.js";

// Keep a single week lookup short. A specific day or the next page of
// a full schedule can use up to half the shared 200 ms context window.
const WEEK_MS = 50;
const SCHEDULE_MS = 100;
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

interface Scheduled {
  item: OrientationScheduleEntry;
  at: number;
  until: number;
  text: string;
}

// No titles leave this step. Rank a mentioned title with its alternatives
// together. Then cover distinct days, sides of now and start times before
// spending the transfer budget on still more simultaneous invitations.
// Only the worker with the live document can check the owner's RSVP.
function transfer(
  unique: Map<string, Scheduled | null>,
  w: ReturnType<typeof orientationWindow>,
  requested: RequestedBooking,
) {
  const query = words(cuePrefix(w.query, 1024));
  const references = new Set([...query].filter(isRoutingReference));
  const days = new Set<string>();
  const instants = new Set<number>();
  const named = new Map<
    string,
    { identifiers: number; specificDay: number; items: OrientationScheduleEntry[] }
  >();
  const bands: OrientationScheduleEntry[][] = [[], [], []];
  const closest = [...unique.values()]
    .filter((row): row is Scheduled => !!row)
    .sort((a, b) => Math.abs(a.at - w.now) - Math.abs(b.at - w.now));
  for (const row of closest) {
    const { at, until, item, text } = row;
    const terms = query.size ? words(text) : undefined;
    const identifiers = terms ? common(references, terms) : 0;
    const specificDay =
      !!requested && requested.matches(text) && localDay(at, w.timeZone) === requested.day;
    if (terms && (identifiers || namesBooking(query, terms, specificDay))) {
      const key = bookingKey(row);
      const group = named.get(key) ?? {
        identifiers,
        specificDay: specificDay ? text.normalize("NFKC").toLowerCase().length : 0,
        items: [],
      };
      group.items.push(item);
      named.set(key, group);
      continue;
    }
    const day =
      at <= w.now && until > w.now
        ? "ongoing"
        : at >= w.todayStart && at < w.tomorrowStart
          ? at < w.now
            ? "earlier"
            : "later"
          : localDay(at, w.timeZone);
    const band = !days.has(day) ? 0 : !instants.has(at) ? 1 : 2;
    bands[band]!.push(item);
    days.add(day);
    instants.add(at);
  }
  const schedule: OrientationScheduleEntry[] = [];
  let bytes = 2;
  const groups = [...named.values()]
    .sort((a, b) => b.identifiers - a.identifiers || b.specificDay - a.specificDay)
    .map((group) => group.items);
  for (const item of bands.flat()) groups.push([item]);
  for (const group of groups) {
    if (schedule.length + group.length > MAX_SCHEDULE_ENTRIES) continue;
    const size = Buffer.byteLength(JSON.stringify(group)) - 1;
    if (bytes + size > MAX_SCHEDULE_BYTES) continue;
    schedule.push(...group);
    bytes += size;
    if (schedule.length === MAX_SCHEDULE_ENTRIES) break;
  }
  return schedule;
}

function after(start: number, previous: AnalyticsTemporalProjectionRow[]) {
  const last = previous.at(-1);
  // Continue in the store's full (start,end,id) order if a page already
  // crossed the next boundary. Keep ties after the last seen id.
  if (last && last.startMs >= start) {
    return {
      startMs: last.startMs,
      endExclusiveMs: last.endExclusiveMs,
      originRank: 0,
      id: last.id,
    };
  }
  return { startMs: start, endExclusiveMs: start, originRank: -1, id: "" };
}

function entry(
  row: AnalyticsTemporalProjectionRow,
  request: OwnerOrientationRequest,
  fromMs: number,
  toExclusiveMs: number,
): Scheduled | undefined {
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
  if (
    !bounds ||
    !Number.isFinite(new Date(bounds.startMs).getTime()) ||
    !intervalOverlapsWindow(bounds, { fromMs, toExclusiveMs })
  )
    return;
  return {
    at: bounds.startMs,
    until: bounds.endExclusiveMs,
    text: compact(row.label),
    item: {
      sourceId: row.sourceId,
      externalId: row.documentExternalId,
      fingerprint: eventFingerprint(row.label, row.startCanonical, row.endCanonical),
      projectedAt,
      sourceUpdatedAt,
    },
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
  const requested = bookingDay(w);
  const extra = requested?.extra;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SCHEDULE_MS)]);
  const read = async (
    fromMs: number,
    toMs: number,
    start?: number,
    previous: AnalyticsTemporalProjectionRow[] = [],
    limit = MAX_SCHEDULE_ENTRIES,
  ) => {
    const stop =
      extra || previous.length
        ? deadline
        : AbortSignal.any([deadline, AbortSignal.timeout(WEEK_MS)]);
    if (stop.aborted || draining.has(analyticsDb)) return [];
    let pending: Promise<AnalyticsTemporalProjectionRow[]> | undefined;
    try {
      pending = analyticsDb.queryTemporalProjections({
        fromMs,
        toMs,
        statuses: ["active"],
        excludedSources: request.excludedSources,
        modalities: ["scheduled"],
        kinds: ["appointment", "event"],
        limit,
        ...(start === undefined ? {} : { after: after(start, previous) }),
      });
      const rows = await raceAbort(pending, stop);
      return rows.slice(0, limit);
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
  // For a named session outside this week use one of the three
  // reads on its local day. Keep a second page available when ordinary
  // events at the start of the day occupy the entire first page.
  // When day-only and timed entries share a lower bound, both pages
  // are consecutive in the same order. Fetch them in one snapshot. A
  // padded first page still needs a separate seek to local midnight.
  const together = extra && extra.firstStart === extra.fromMs;
  const named = extra
    ? await read(
        extra.fromMs,
        extra.toExclusiveMs,
        extra.firstStart,
        [],
        together ? 2 * MAX_SCHEDULE_ENTRIES : MAX_SCHEDULE_ENTRIES,
      )
    : [];
  const busyDay = extra && named.length >= MAX_SCHEDULE_ENTRIES;
  const rest =
    busyDay && !together ? await read(extra.fromMs, extra.toExclusiveMs, extra.fromMs, named) : [];
  const week = await read(w.weekStart, w.weekEnd);
  // An all-day start uses the UTC key for the date, while a timed event
  // uses its absolute instant. Include the earlier of the two boundaries.
  const remaining =
    busyDay || week.length < MAX_SCHEDULE_ENTRIES
      ? []
      : await read(
          w.todayStart,
          w.weekEnd,
          Math.min(w.todayStart, Date.parse(localDay(w.todayStart, w.timeZone))),
          week,
        );
  const upcoming =
    extra || remaining.length < MAX_SCHEDULE_ENTRIES
      ? []
      : await read(w.now, w.weekEnd, w.now, remaining);
  if (signal.aborted) return [];
  const unique = new Map<string, Scheduled | null>();
  for (const [rows, from, to, targeted] of [
    [week, w.weekStart, w.weekEnd, false],
    [remaining, w.todayStart, w.weekEnd, false],
    [upcoming, w.now, w.weekEnd, false],
    [[...named, ...rest], extra?.fromMs, extra?.toExclusiveMs, true],
  ] as const) {
    if (from === undefined || to === undefined) continue;
    for (const row of rows) {
      const scheduled = entry(row, request, from, to);
      if (
        !scheduled ||
        (targeted && !onRequestedDate(requested, scheduled.at, scheduled.until, scheduled.text))
      )
        continue;
      const { item } = scheduled;
      const key = JSON.stringify([item.sourceId, item.externalId]);
      const prior = unique.get(key);
      // Conflicting versions across the reads are unsafe to merge.
      if (prior === undefined) unique.set(key, scheduled);
      else if (
        prior &&
        (prior.item.fingerprint !== item.fingerprint ||
          prior.item.sourceUpdatedAt !== item.sourceUpdatedAt)
      )
        unique.set(key, null);
    }
  }
  return transfer(unique, w, requested);
}
