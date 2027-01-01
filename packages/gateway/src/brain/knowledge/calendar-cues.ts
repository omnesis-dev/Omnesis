// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Month names in the languages a library is commonly written in, including
// unaccented spellings. A month only dates a heading next to a day or a year.
const EAST_MONTH = String.raw`(?:1[0-2]|0?[1-9]|十[一二]?|[一二三四五六七八九])月`;
const MONTHS = [
  EAST_MONTH,
  // English, with abbreviations
  "january|february|march|april|may|june|july|august|september|october|november|december",
  "jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec",
  // French
  "janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre",
  // German
  "januar|februar|märz|marz|maerz|juni|juli|oktober|dezember",
  // Spanish
  "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre",
  // Italian
  "gennaio|febbraio|aprile|maggio|giugno|luglio|settembre|ottobre|dicembre",
  // Portuguese
  "janeiro|fevereiro|março|marco|maio|junho|julho|setembro|outubro|novembro|dezembro",
  // Dutch
  "januari|februari|maart|mei|augustus",
].join("|");
const DAY = String.raw`\d{1,2}(?:st|nd|rd|th|er|e)?\.?`;
const DATE_PATTERNS = [
  // 7 September, 21–24 August, 1er août, 7. September, 7 de septiembre
  new RegExp(
    String.raw`(?<![\p{L}\p{N}])${DAY}(?:\s*[-–—]\s*${DAY})?\s+(?:de\s+)?(?:${MONTHS})(?!\p{L})`,
    "iu",
  ),
  // September 7, Aug 24th
  new RegExp(
    String.raw`(?<!\p{L})(?:${MONTHS})\.?\s+\d{1,2}(?:st|nd|rd|th)?(?![\p{L}\p{N}])`,
    "iu",
  ),
  // August 2026, agosto de 2026
  new RegExp(String.raw`(?<!\p{L})(?:${MONTHS})\.?\s+(?:de\s+)?\d{4}(?!\p{N})`, "iu"),
  // 10月30日, 十月三十日
  new RegExp(String.raw`(?<!\d)${EAST_MONTH}(?:\d{1,2}|[一二三四五六七八九十]{1,3})日`, "u"),
  // 2026-09-07
  /(?<!\p{N})\d{4}-\d{1,2}-\d{1,2}(?!\p{N})/u,
  // 07/09/2026, 7.9.26
  /(?<!\p{N})\d{1,2}[./]\d{1,2}[./](?:\d{4}|\d{2})(?!\p{N})/u,
];

/** Whether a phrase names a calendar date (a day, a day range or a month of a year). */
export function namesCalendarDate(heading: string): boolean {
  return DATE_PATTERNS.some((pattern) => pattern.test(heading));
}

// Canonicalize only after a number. Treating the verb in "I am"
// as a time of day would block unrelated repeat questions.
export function normalizeClockLabels(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(?<=\p{Nd})\s*([ap])\.?\s*m\.?(?![\p{L}\p{N}])/gu, " $1m");
}

// A change of day must also disqualify a remembered route when a
// recurring booking has exactly the same title on both dates.
export const todayWord = /^(?:today|aujourd['’]hui|heute|heutige|hoy|oggi|hoje|vandaag)$/u;
export const relativeDay =
  /^(?:today|tonight|tomorrow|yesterday|aujourd['’]hui|demain|hier|heute|heutige|hoy|morgen|gestern|mañana|ayer|oggi|domani|ieri|hoje|amanhã|ontem|vandaag|gisteren)$/u;

export const calendarLocales = ["en", "fr", "de", "es", "it", "pt", "ja", "zh", "nl"] as const;
const weekdays = new Map<string, string>();
export function weekday(word: string) {
  if (!weekdays.size) {
    for (const locale of calendarLocales) {
      const format = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
      for (let i = 0; i < 7; i++)
        weekdays.set(format.format(i * 86400000).toLowerCase(), String(i));
    }
  }
  return weekdays.get(word);
}

// A weekday or a month alone can label an event. These literal cues
// confer no knowledge of the year, date of arrival or time zone.
const monthWord = new RegExp(`^(?:${MONTHS})$`, "u");
export function calendarWords(text: string) {
  return (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/(?<!\d)(?:1[0-2]|0?[1-9])月|[\p{L}]+(?:-[\p{L}]+)?/gu) ?? []
  ).filter((t) => weekday(t) !== undefined || monthWord.test(t));
}

export function calendarLabels(text: string) {
  return calendarWords(text).map(monthTerm);
}

// A month in a title can match a question in a different language.
// Compare full names, without turning a bare number into a date. This
// only affects the local ordering of already retrieved records.
const months = new Map<string, string>();
export function monthTerm(term: string) {
  if (!monthWord.test(term)) return term;
  if (!months.size) {
    for (const locale of calendarLocales) {
      const format = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
      for (let i = 0; i < 12; i++) {
        const name = format.format(Date.UTC(2000, i, 1)).toLowerCase();
        months.set(name, "month:" + i);
        months.set(name.normalize("NFKD").replace(/\p{M}/gu, ""), "month:" + i);
      }
    }
  }
  return months.get(term) ?? term;
}
