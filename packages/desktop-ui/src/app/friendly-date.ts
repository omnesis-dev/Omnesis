// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Formats } from "./formats.js";

const DAY_MS = 86_400_000;

const instant = (value: string | null | undefined): Date | undefined => {
  const date = new Date(value ?? "");
  return Number.isNaN(date.getTime()) ? undefined : date;
};

const dayKey = (formats: Formats, value: Date): string =>
  formats.date(value, { year: "numeric", month: "2-digit", day: "2-digit" });

/** "Today", "Yesterday", or the date. Undefined when the value is not a date. */
export function friendlyDay(
  formats: Formats,
  value: string | null | undefined,
  now: Date = new Date(),
): string | undefined {
  const date = instant(value);
  if (!date) return undefined;
  const key = dayKey(formats, date);
  if (key === dayKey(formats, now)) return "Today";
  if (key === dayKey(formats, new Date(now.getTime() - DAY_MS))) return "Yesterday";
  const sameYear =
    formats.date(date, { year: "numeric" }) === formats.date(now, { year: "numeric" });
  return formats.date(date, {
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** The shortest date that is still clear: "Today, 14:05", "Yesterday", "3 Mar", "3 Mar 2024". */
export function friendlyDate(
  formats: Formats,
  value: string | null | undefined,
  now: Date = new Date(),
): string | undefined {
  const date = instant(value);
  if (!date) return undefined;
  const day = friendlyDay(formats, value, now);
  if (day === "Today") return `Today, ${formats.time(date)}`;
  if (day === "Yesterday") return day;
  const age = now.getTime() - date.getTime();
  if (age > 0 && age < 6 * DAY_MS) return formats.date(date, { weekday: "long" });
  const sameYear =
    formats.date(date, { year: "numeric" }) === formats.date(now, { year: "numeric" });
  return formats.date(date, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** "Today, 14:05" inside a sentence. Names of days and months keep their capital. */
export const midSentence = (date: string): string =>
  date.replace(/^(Today|Yesterday)/, (day) => day.toLowerCase());

/** A calendar date as text ("2026", "2026-03", "2026-03-14") at the precision it was written in. */
export function calendarDate(formats: Formats, value: string): string {
  const match = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(value);
  if (!match) return value;
  const [, year, month, day] = match;
  const date = new Date(`${year}-${month ?? "01"}-${day ?? "01"}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return formats.date(date, {
    timeZone: "UTC",
    year: "numeric",
    ...(month ? { month: "short" } : {}),
    ...(day ? { day: "numeric" } : {}),
  });
}
