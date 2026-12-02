// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * UTC day and month ranges over chat.db message dates, read the way a
 * day-chat's key reads them (see `dayKeyForRow` in `imessage.ts`).
 */

import { APPLE_EPOCH_OFFSET_SECONDS, imessageDateToDate } from "./epoch.js";
import { formatDateKey } from "./imessage-normalizer.js";

/** Where a link whose message is gone, or whose date reads as no date, is counted. */
export const UNDATED_MONTH = "undated";
export const MONTH_KEY = /^\d{4}-\d{2}$/;

/** UTC dates `from` ≤ date < `to` (`YYYY-MM-DD`); without `to`, every date from `from` on. */
export interface DateRange {
  from: string;
  to?: string;
}

export function dayDateRange(date: string): DateRange {
  return { from: date, to: shiftDate(date, 1) };
}

export function monthDateRange(month: string): DateRange {
  return { from: `${month}-01`, to: `${nextMonth(month)}-01` };
}

/** The last `days` days, and any later. */
export function recentDateRange(days: number): DateRange {
  return { from: shiftDate(new Date().toISOString().slice(0, 10), -days) };
}

export function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Overlapping and touching ranges joined, earliest first. */
export function mergeDateRanges(ranges: readonly DateRange[]): DateRange[] {
  const sorted = [...ranges].sort((a, b) => a.from.localeCompare(b.from));
  const merged: DateRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && (last.to === undefined || range.from <= last.to)) {
      if (last.to !== undefined && (range.to === undefined || range.to > last.to)) {
        last.to = range.to;
      }
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/**
 * `m.date` within UTC dates `from` ≤ date < `to`, in either of the units
 * `imessageDateToDate` reads: nanoseconds, seconds on macOS before 10.13, and
 * 0, which it reads as 1970-01-01.
 */
export function messageDateCondition(
  from: string,
  to: string | undefined,
): { sql: string; params: number[] } {
  const seconds = (date: string) =>
    Date.parse(`${date}T00:00:00.000Z`) / 1000 - APPLE_EPOCH_OFFSET_SECONDS;
  const fromSeconds = seconds(from);
  const toSeconds = to === undefined ? undefined : seconds(to);
  const upper = toSeconds === undefined ? "" : " AND m.date < ?";
  const zero = from <= "1970-01-01" && (to === undefined || to > "1970-01-01");
  return {
    sql: `((m.date > 1000000000000 AND m.date >= ?${upper})
      OR (m.date <= 1000000000000 AND m.date <> 0 AND m.date >= ?${upper})${zero ? " OR m.date = 0" : ""})`,
    params: [
      fromSeconds * 1e9,
      ...(toSeconds === undefined ? [] : [toSeconds * 1e9]),
      fromSeconds,
      ...(toSeconds === undefined ? [] : [toSeconds]),
    ],
  };
}

/** A message date's UTC day (`YYYY-MM-DD`), as its day key reads it. */
export function dayOfMessage(date: number): string {
  return formatDateKey(imessageDateToDate(date));
}

/** A configured cutoff is always nanoseconds since 2001, including zero and negative values. */
export function dayOfCutoff(cutoffNs: number): string {
  return formatDateKey(new Date(cutoffNs / 1e6 + APPLE_EPOCH_OFFSET_SECONDS * 1000));
}

/** A message date's UTC month (`YYYY-MM`); `UNDATED_MONTH` when it reads as no date. */
export function monthOfMessage(date: number): string {
  const time = imessageDateToDate(date).getTime();
  return Number.isNaN(time) ? UNDATED_MONTH : new Date(time).toISOString().slice(0, 7);
}

/** The UTC month (`YYYY-MM`) after this one. */
export function nextMonth(month: string): string {
  const [year, mon] = month.split("-").map(Number);
  return new Date(Date.UTC(year!, mon!, 1)).toISOString().slice(0, 7);
}

/** A stored Messages date compared with a nanosecond cutoff, in the units the decoder reads. */
export function messageAtOrAfterCutoff(date: number, cutoffNs: number): boolean {
  const normalized =
    date === 0 ? -APPLE_EPOCH_OFFSET_SECONDS * 1e9 : date > 1e12 ? date : date * 1e9;
  return normalized >= cutoffNs;
}

/** A cutoff over m.date, including seconds-format backups and the decoder's zero-date convention. */
export function messageCutoffCondition(cutoffNs: number): { sql: string; params: number[] } {
  const zero = messageAtOrAfterCutoff(0, cutoffNs) ? " OR m.date = 0" : "";
  return {
    sql: `((m.date > 1000000000000 AND m.date >= ?)
      OR (m.date <= 1000000000000 AND m.date <> 0 AND m.date >= ?)${zero})`,
    params: [cutoffNs, cutoffNs / 1e9],
  };
}
