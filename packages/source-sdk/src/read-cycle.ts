// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * When the walk a cursor is part-way through began, kept in that cursor.
 *
 * A walk can take several runs, and a source that hands over between devices
 * can have its walk finished by another one. What the last run read was not
 * everything: the parts passed earlier were read as they stood when the walk
 * began. So the start, and whatever the walk could not reach, travel with the
 * position they belong to.
 *
 * A cursor written by a build that records no start still resumes. Its walk is
 * then undated to its end: it moves no date and vouches for nothing.
 */

import { SOURCE_FRONTIER_LIMITS } from "@omnesis/types";
import type { SyncFrontier } from "./source.js";

export interface ReadCycle {
  /** When the first page of the walk was asked for, ISO 8601. */
  startedAt: string;
  /** What the walk has not been able to read so far. */
  gaps?: string[];
}

/**
 * The walk the next page belongs to: a new one, or with `resuming` the one the
 * cursor is part-way through. Undefined when that one recorded no readable
 * start. A malformed record costs the date, never the position.
 */
export function openReadCycle(stored: unknown, resuming: boolean): ReadCycle | undefined {
  if (!resuming) return { startedAt: new Date().toISOString() };
  if (typeof stored !== "object" || stored === null) return undefined;
  const { startedAt, gaps } = stored as Record<string, unknown>;
  if (typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt))) return undefined;
  return addCycleGaps(
    { startedAt },
    Array.isArray(gaps) ? gaps.filter((gap) => typeof gap === "string") : [],
  );
}

/** The walk with more parts it could not read. */
export function addCycleGaps(
  cycle: ReadCycle | undefined,
  gaps: readonly string[],
): ReadCycle | undefined {
  if (!cycle || gaps.length === 0) return cycle;
  const all = [...new Set([...(cycle.gaps ?? []), ...gaps])];
  return { ...cycle, gaps: all.slice(0, SOURCE_FRONTIER_LIMITS.gaps) };
}

/** What the page that ends the walk says about how current the source is. */
export function readCycleFrontier(
  cycle: ReadCycle | undefined,
  vouchedThrough?: SyncFrontier["vouchedThrough"],
): SyncFrontier {
  if (!cycle) return { upstreamRead: false };
  return {
    cycleStartedAt: cycle.startedAt,
    ...(vouchedThrough === undefined ? {} : { vouchedThrough }),
    ...(cycle.gaps ? { gaps: cycle.gaps } : {}),
  };
}
