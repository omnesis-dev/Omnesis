// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Dates, times, numbers and elapsed time in the portal's active language.
// Free of Preact and the DOM so pure helpers (device grouping, tests) can use
// it. Never pass a fixed locale such as "en-US" to Intl elsewhere: go
// through these, so the portal reads in one language.

import { getLocale, t } from "./i18n.js";

/**
 * A compact past interval in the active language: "just now", "5m ago",
 * "3h ago", "2d ago" in English. Used by every relative timestamp so they
 * read alike.
 */
export function formatElapsed(diffMs, { justNowMs = 60_000 } = {}) {
  if (diffMs < justNowMs) return t("time.justNow");
  const minutes = Math.max(1, Math.floor(diffMs / 60_000));
  const rtf = new Intl.RelativeTimeFormat(getLocale(), { style: "narrow", numeric: "always" });
  if (minutes < 60) return rtf.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return rtf.format(-hours, "hour");
  return rtf.format(-Math.floor(hours / 24), "day");
}

/** A date in the active language, e.g. "Mar 5" or "Mar 5, 2024" in English. */
export function formatDate(value, options = { month: "short", day: "numeric" }) {
  return new Date(value).toLocaleDateString(getLocale(), options);
}

/** The clock of this browser's own region, which the portal's language does not say: English alone would mean 12 hours. */
export function deviceHourCycle() {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hourCycle;
}

/** A time of day in the active language, on the browser's clock: "14:05" or "02:05 PM". */
export function formatTime(value, options = { hour: "2-digit", minute: "2-digit" }, hourCycle = deviceHourCycle()) {
  return new Date(value).toLocaleTimeString(getLocale(), { hourCycle, ...options });
}

/** A date and time of day in the active language, with the year when it is not this one. */
export function formatDateTime(value, now = Date.now(), hourCycle = deviceHourCycle()) {
  const at = new Date(value);
  return at.toLocaleString(getLocale(), {
    hourCycle,
    ...(at.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** A number in the active language's grouping and decimal marks. */
export function formatNumber(value, options) {
  return new Intl.NumberFormat(getLocale(), options).format(value);
}

/** Words joined the way the language joins a list: "a, b, and c", or "a, b, or c" for a `disjunction`. */
export function formatList(words, type = "conjunction") {
  return new Intl.ListFormat(getLocale(), { style: "long", type }).format(words);
}

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"];

/**
 * A byte count as a size in the active language, in steps of 1024: 26214400
 * reads "25 MB", 1536 reads "1.5 kB" in English.
 */
export function formatByteSize(bytes) {
  let value = Number(bytes);
  let unit = 0;
  while (Math.abs(value) >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return formatNumber(value, {
    style: "unit",
    unit: BYTE_UNITS[unit],
    unitDisplay: "short",
    maximumFractionDigits: 1,
  });
}
