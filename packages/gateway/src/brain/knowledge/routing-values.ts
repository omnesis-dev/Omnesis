// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isRoutingReference, routingTerms } from "./cue-index.js";

// These are literal comparisons for selecting a review. Do not infer a
// calendar date, time zone, exchange rate or unit conversion from them.
const weekdays = new Map<string, string>();
function weekday(word: string) {
  if (!weekdays.size) {
    for (const locale of ["en", "fr", "de", "es", "it", "pt", "ja", "zh"]) {
      const format = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
      for (let i = 0; i < 7; i++)
        weekdays.set(format.format(i * 86400000).toLowerCase(), String(i));
    }
  }
  return weekdays.get(word);
}

const symbols = new Map([
  ["€", "eur"],
  ["£", "gbp"],
]);
const contrast =
  /(?<!\p{L})(?:rather than|instead of|not|au lieu de|en vez de|statt|anziché)(?!\p{L})/u;
const replacement = /(?<!\p{L})(?:instead|now|à la place|désormais|ahora|jetzt|adesso)(?!\p{L})/gu;
const condition =
  /(?<!\p{L})(?:only if|only for|unless|except for|provided that|uniquement si|sauf si|solo si|nur wenn|solo se)(?!\p{L})/u;
const normalize = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

function values(text: string) {
  const fields = new Map<string, string>();
  function add(key: string, value: string) {
    // Competing values cannot designate a unique replacement.
    fields.set(key, fields.has(key) && fields.get(key) !== value ? "" : value);
    return " ";
  }
  const rest = text
    .replace(/(?<![\p{L}\d])(\d{4}-\d{2}-\d{2})(?![\p{L}\d])/gu, (_, day: string) =>
      Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)
        ? add("date", day)
        : day,
    )
    .replace(
      /(?<![\p{L}\d])([01]?\d|2[0-3])[:h]([0-5]\d)(?![\p{L}\d]| ?[ap]m)/gu,
      (_, hour: string, minute: string) => add("time", Number(hour) + ":" + minute),
    )
    .replace(
      /(?<![\p{L}\d.,])([€£$]|eur|gbp|usd) ?(\d{1,9}(?:[.,]\d{1,2})?)(?![\p{L}\d]|[.,]\d)|(?<![\p{L}\d.,])(\d{1,9}(?:[.,]\d{1,2})?) ?([€£$%]|eur|gbp|usd)(?![\p{L}\d])/gu,
      (_, prefix: string, a: string, b: string, suffix: string) => {
        const currency = prefix ?? suffix;
        return add(symbols.get(currency) ?? currency, String(Number((a ?? b).replace(",", "."))));
      },
    )
    .replace(/[\p{L}\p{N}-]+/gu, (word) => {
      const day = weekday(word);
      return day ? add("weekday", day) : word;
    })
    .replace(
      /(?<![\p{L}\d.,:/-])(\d{1,6}) ?(\p{L}{2,24})(?![\p{L}\d])/gu,
      (_, count: string, unit: string) => add("quantity:" + unit, String(Number(count))),
    );
  return { fields, rest };
}

/** Compile a short proposed change once per arrival. The caller separately
 * requires an exact identity or a direct reply. An unmarked new value
 * must stand on its own, never inside unrelated prose. */
type Comparison = (claim: string) => "different" | "same" | undefined;
export function compareRoutedValues(body: string): Comparison | undefined {
  const text = normalize(body);
  if (
    !text ||
    text.length > 256 ||
    /[?？]|(?<!\p{L})(?:or|ou|oder|unchanged|same|still)(?!\p{L})/u.test(text)
  )
    return;
  const scope = condition.exec(text);
  if (scope) {
    const head = text.slice(0, scope.index);
    const tail = text.slice(scope.index + scope[0].length);
    const qualification = text.slice(scope.index).replace(/[.!]+$/u, "");
    const topics = routingTerms(head).filter(
      (t) => !isRoutingReference(t) && !["available", "included", "applies"].includes(t),
    );
    if (!tail.trim() || !topics.length) return;
    return (claim: string) => {
      const existing = normalize(claim);
      const words = new Set(routingTerms(existing.split(condition, 1)[0]!));
      if (!topics.some((t) => words.has(t))) return;
      return existing.includes(qualification) ? "same" : "different";
    };
  }
  const [next, old, extra] = text.split(contrast);
  if (!next || extra !== undefined) return;
  const proposed = values(next.replace(replacement, " "));
  if (!proposed.fields.size || [...proposed.fields.values()].includes("")) return;
  const previous = old === undefined ? undefined : values(old).fields;
  if (previous && !previous.size) return;
  if (
    !previous &&
    proposed.rest.replace(/(?<!\p{L})(?:at|on|à|a las|um|alle)(?!\p{L})|[\s.,!:;–—-]/gu, "")
  )
    return;
  return (claim: string) => {
    const current = values(normalize(claim)).fields;
    if (previous && [...previous].some(([key, value]) => !value || current.get(key) !== value))
      return;
    let matched = 0;
    for (const [key, value] of proposed.fields) {
      const prior = current.get(key);
      if (!prior || (previous && !previous.has(key))) continue;
      if (prior !== value) return "different";
      matched++;
    }
    return matched === proposed.fields.size ? "same" : undefined;
  };
}

/** Compare literal values on two independently sampled accounts of the
 * same subject. A new date alone often just dates another copy. Ignore it
 * here. Ambiguous amounts or times cannot establish a changed field. */
export function comparisonFields(text: string) {
  const { fields } = values(normalize(text));
  fields.delete("date");
  fields.delete("weekday");
  return fields;
}

export const routingTransition =
  /(?<!\p{L})(?:approved|confirmed|accepted|declined|rejected|completed|cancelled|canceled|postponed|rescheduled|moved|corrected|replaced|reversed|submitted|resolved|closed|paid|refunded|shipped|delivered|agreed|signed|renewed|returned|updated|revised|published|(?:annul|confirm|termin|report|valid|approuv|refus)ée?s?|(?:aprobad|confirmad|cancelad|rechazad)[oa]s?|(?:confermat|annullat|approvat)[oaie]|bestätigt|genehmigt|abgesagt|storniert|verschoben)(?!\p{L})|キャンセル|確認済|確定|取消|确认|確認|批准|已完成/iu;
