// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { resolveTemporalRange } from "../../enrichment/temporal/temporal-range.js";
import {
  calendarLabels,
  namesCalendarDate,
  relativeDay,
  todayWord,
  weekday,
} from "./calendar-cues.js";
import { comparesOptions, namesBooking, words } from "./orientation-openings.js";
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

/** Recognize one explicit day next to a complete booking title. A weekday
 * already past in the owner's week could refer to the following week.
 * Keep the ordinary ranking for that case and for competing date cues. */
export function bookingDay(w: OrientationWindow) {
  if (w.query.length >= 1024 || comparesOptions(w.query)) return;
  const q = w.query
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, " ")
    .replace(/[?!.]+$/u, "")
    .trimEnd();
  const labels = calendarLabels(q);
  const iso = q.match(/(?<![\p{L}\p{N}])\d{4}-\d\d-\d\d(?![\p{L}\p{N}])/gu) ?? [];
  const relative = (q.match(/[\p{L}]+(?:['’][\p{L}]+)?/gu) ?? [])
    .map((t) => t.replace(/['’]s$/u, ""))
    .filter((t) => relativeDay.test(t));
  if (labels.length + iso.length + relative.length !== 1) return;
  const label = relative[0] ?? labels[0] ?? iso[0]!;
  const key = weekday(label);
  if (key === undefined && labels.length) return;
  if (q.indexOf(label) !== q.lastIndexOf(label)) return;
  const [left, right] = q.split(label);
  if (
    left === undefined ||
    right === undefined ||
    namesCalendarDate(left + " " + right) ||
    /\b(?:week|last|next|previous|every|or)\b/u.test(q)
  )
    return;
  const today = localDay(w.now, w.timeZone);
  const monday = localDay(w.weekStart, w.timeZone);
  let day = label;
  if (key !== undefined) {
    day = shiftDay(monday, (Number(key) - Number(weekday("monday")) + 7) % 7);
    if (day < today) return;
  } else if (relative.length) {
    // Leave ambiguous words for morning, evening or place to normal ranking.
    if (todayWord.test(label)) day = today;
    else if (/^(?:tomorrow|demain|domani|amanhã)$/u.test(label)) day = shiftDay(today, 1);
    else if (/^(?:yesterday|gestern|ayer|ieri|ontem|gisteren)$/u.test(label))
      day = shiftDay(today, -1);
    else return;
  } else if (new Date(label + "T00:00:00Z").toJSON()?.slice(0, 10) !== label) return;
  // A mention elsewhere in the question could refer to another subject.
  // Accept “rehearsal on Friday” and “Friday’s rehearsal”.
  const before = (" " + left.trimEnd()).replace(/ (?:on|for|this|du|le|am|el|op|di)$/u, "");
  const after = right.replace(/^['’]s /u, " ");
  // A bare question stem has no competing subject. Require a possessive
  // day and an exact title, so “lunch before Friday’s rehearsal” stays out.
  const direct = /^['’]s /u.test(right) && /^(?:when|where|what time)(?: is|['’]s) $/u.test(left);
  if (right && left && !direct && !/(?:^| )(?:on|for|this|le|am|el|op) $/u.test(left)) return;
  // Always keep the day for rejecting other occurrences, even if
  // midnight cannot be resolved. Only seek another day for a plausible
  // subject. A general request for tomorrow's agenda uses temporal_query.
  const phrase = (right ? after : before).trim();
  const extra = () => {
    if ((day >= monday && day < localDay(w.weekEnd, w.timeZone)) || !words(phrase).size) return;
    try {
      const range = resolveTemporalRange({ from: day, timeZone: w.timeZone });
      // A day-only slot sorts at UTC midnight and a timed slot at its actual instant.
      return { ...range, firstStart: Math.min(range.fromMs, Date.parse(day)) };
    } catch {
      return;
    }
  };
  const range = extra();
  const query = range ? words(q) : undefined;
  return {
    day,
    extra: range,
    matches: (text: string) => {
      const title = text.normalize("NFKC").toLowerCase();
      return (
        (!right ? before.endsWith(" " + title) : after === " " + title) &&
        (!query || namesBooking(query, words(text), true))
      );
    },
  };
}

export type RequestedBooking = ReturnType<typeof bookingDay>;

/** Outside the current week, take only a whole named session on the
 * specified day. A cross-midnight booking calls for a deliberate read. */
export function onRequestedDate(target: RequestedBooking, at: number, end: number, text: string) {
  return (
    !!target?.extra &&
    at >= target.extra.fromMs &&
    at < target.extra.toExclusiveMs &&
    end <= target.extra.toExclusiveMs &&
    target.matches(text)
  );
}
