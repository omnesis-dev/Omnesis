// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { resolveTemporalRange } from "../../enrichment/temporal/temporal-range.js";
import type { OrientationWindow, OwnerOrientationRequest } from "./orientation-types.js";

// Interactive turns usually reuse a zone. Bound the cache even when callers
// can change zones between requests.
let lastDay: { zone: string; date: Intl.DateTimeFormat } | undefined;
export function localDay(ms: number, timeZone: string): string {
  if (lastDay?.zone !== timeZone) {
    lastDay = {
      zone: timeZone,
      date: new Intl.DateTimeFormat("sv-SE", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }),
    };
  }
  return lastDay.date.format(ms);
}

/** Add civil days to a calendar label. Do not step through local midnights
 * in increments of 24 hours. A transition can shorten or lengthen a day. */
export function shiftDay(day: string, offset: number): string {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function orientationWindow(request: OwnerOrientationRequest): OrientationWindow {
  const { now, timeZone } = request;
  const day = localDay(now, timeZone);
  const start = shiftDay(day, -((new Date(day + "T00:00:00Z").getUTCDay() + 6) % 7));
  const today = resolveTemporalRange({ from: day, timeZone });
  const week = resolveTemporalRange({ from: start, to: shiftDay(start, 7), timeZone });
  return {
    ...request,
    todayStart: today.fromMs,
    tomorrowStart: today.toExclusiveMs,
    weekStart: week.fromMs,
    weekEnd: week.toExclusiveMs,
  };
}
