// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { measureComparison } from "./routing-measures.js";
import { weekday } from "./calendar-cues.js";
import { routingReferences, routingTerms } from "./routing-terms.js";

// These are literal comparisons for selecting a review. Do not infer a
// calendar date, time zone, exchange rate or unit conversion from them.
const symbols = new Map([
  ["€", "eur"],
  ["euro", "eur"],
  ["euros", "eur"],
  ["£", "gbp"],
]);
const contrast =
  /(?<!\p{L})(?:rather than|instead of|not|au lieu de|en vez de|statt|anziché)(?!\p{L})/iu;
const replacement = /(?<!\p{L})(?:instead|now|à la place|désormais|ahora|jetzt|adesso)(?!\p{L})/giu;
const condition =
  /(?<!\p{L})(?:only if|only for|unless|except for|provided that|uniquement si|sauf si|solo si|nur wenn|solo se)(?!\p{L})/u;
const normalize = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

// A prefix can drop a digit or an exception. Compare from the first
// condition marker through the end, ignoring only sentence punctuation.
function qualification(text: string, start: number) {
  return text
    .slice(start)
    .replace(/[.!]+$/u, "")
    .trimEnd();
}

function values(text: string, mode: "routed" | "condition" | "general" = "routed") {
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
      /(?<![\p{L}\d])(?<!\d:)(?:ore |às )?([01]?\d|2[0-3])(?::| ?h ?)([0-5]\d)(?: ?uhr)?(?![\p{L}\d]| ?[ap]\.? ?m|[:.,]\d| ?min(?:utes?|utos?|uti|uten)?(?!\p{L}))/gu,
      (_, hour: string, minute: string) => add("time", Number(hour) + ":" + minute),
    )
    .replace(
      /(?<![\p{L}\d.,+−–—-])([+−-]?) ?(?:([€£$]|eur(?:os?)?|gbp|usd) ?([+−-]?(?:\d{1,3}(?: \d{3}){1,2}|\d{1,9})(?:[.,]\d{1,2})?)(?![\p{L}\d]|[.,]\d)|((?:\d{1,3}(?: \d{3}){1,2}|\d{1,9})(?:[.,]\d{1,2})?) ?([€£$%]|eur(?:os?)?|gbp|usd)(?![\p{L}\d]))/gu,
      (
        match: string,
        sign: string,
        prefix: string,
        a: string,
        b: string,
        suffix: string,
        start: number,
        input: string,
      ) => {
        const currency = prefix ?? suffix;
        const key = symbols.get(currency) ?? currency;
        // Neither endpoint of a range names a single new price.
        const before = input.slice(Math.max(0, start - 16), start);
        const after = input.slice(start + match.length, start + match.length + 8);
        if (
          // Refuse fragments on either side of a malformed digit group.
          (mode === "routed" && /^ ?\//u.test(after)) ||
          ((sign || b) && /(?<![\p{L}\d])\d+ $/u.test(before)) ||
          (prefix && /^ \d/u.test(after)) ||
          /\d ?[−–—-] $/u.test(before) ||
          /^ ?[−–—-] ?(?:\d|[€£$]|eur(?:os?)?|gbp|usd)/u.test(after)
        )
          return add(key, "");
        const amount = Number(
          (sign + (a ?? b)).replaceAll(" ", "").replace("−", "-").replace(",", "."),
        );
        return add(key, Number.isFinite(amount) ? String(amount) : "");
      },
    )
    .replace(/[\p{L}\p{N}-]+/gu, (word) => {
      const day = weekday(word);
      return day ? add("weekday", day) : word;
    })
    .replace(
      /(?<![\p{L}\d.,:/-])(\d{1,6}) ?(\p{L}{2,24})(?![\p{L}\d])/gu,
      (match: string, count: string, unit: string, start: number, input: string) => {
        // Keep ordinary nouns alongside dates and prices. Compact units
        // and rates may only compare via the case-sensitive reader.
        if (
          mode === "routed" &&
          (unit.length < 4 ||
            /^ ?(?:\/|(?:per|par|por|pro|je)(?!\p{L}))/u.test(input.slice(start + match.length)) ||
            /[+−–—/-] ?$/u.test(input.slice(0, start)))
        )
          return match;
        return add("quantity:" + unit, String(Number(count))) + (mode === "condition" ? unit : "");
      },
    );
  return { fields, rest };
}

function conditionSubject(head: string) {
  // Ignore how the ticket is written. Keep short words like “not” which
  // are deliberately absent from the index terms used for topic matching.
  for (const ref of routingReferences(head).values()) head = head.replace(ref, " ");
  const { fields, rest } = values(head, "condition");
  const words = rest.match(/[\p{L}\p{N}]+/gu)?.join(" ");
  const topics = routingTerms(rest).filter(
    (term, index) => index > 0 || !["available", "included", "applies"].includes(term),
  );
  return { fields, words, topics };
}

type Comparison = (claim: string) => "different" | "same" | undefined;

function compareFields(
  proposed: ReadonlyMap<string, string>,
  current: ReadonlyMap<string, string>,
  previous?: ReadonlyMap<string, string>,
): ReturnType<Comparison> {
  if (previous && [...previous].some(([key, value]) => !value || current.get(key) !== value))
    return;
  let matched = 0;
  for (const [key, value] of proposed) {
    const prior = current.get(key);
    if (!prior || (previous && !previous.has(key))) continue;
    if (prior !== value) return "different";
    matched++;
  }
  return matched === proposed.size ? "same" : undefined;
}

/** Both ordinary admission and late publication need the same subject
 * boundary. Never attribute a short correction to a different reference. */
export function routedFieldComparison(
  body: string,
  supplied: Set<string>,
  hasSubjectCode: boolean,
) {
  if (supplied.size > 1 || body.length > 320) return;
  const refs = routingReferences(body);
  if (!hasSubjectCode && supplied.size !== refs.size) return;
  const [code] = supplied;
  if (refs.size && (!code || refs.size !== 1 || !refs.has(code))) return;
  return compareRoutedValues(code && refs.has(code) ? body.replace(refs.get(code)!, "") : body);
}

/** Compile a short proposed change once per arrival. The caller separately
 * requires an exact identity or a direct reply. An unmarked new value
 * must stand on its own, never inside unrelated prose. */
function compareRoutedValues(body: string): Comparison | undefined {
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
    const proposed = qualification(text, scope.index);
    // The unit can itself name the subject, as in “6 crates only if staffed”.
    const subject = conditionSubject(head);
    // The last word may be the very predicate being reversed (open/closed).
    // Keep at least one identifying word and the rest of a compound subject.
    const topic = subject.topics.slice(0, Math.max(1, subject.topics.length - 1));
    if (!/[\p{L}\p{N}]/u.test(tail) || !topic.length || [...subject.fields.values()].includes(""))
      return;
    return (claim: string) => {
      const existing = normalize(claim);
      const prior = condition.exec(existing);
      const current = conditionSubject(existing.slice(0, prior?.index));
      // Sharing a predicate such as “costs” cannot identify the subject.
      if (!topic.every((word, i) => current.topics[i] === word)) return;
      if (!prior || qualification(existing, prior.index) !== proposed) return "different";
      // Compare prices separately from the threshold, and keep the entire
      // predicate. “Not included” can have the very same price and condition.
      const comparison = compareFields(subject.fields, current.fields);
      if (comparison !== "same") return comparison;
      if (current.fields.size !== subject.fields.size) return;
      return current.words === subject.words ? "same" : "different";
    };
  }
  const measured = measureComparison(body, replacement, contrast);
  const [next, old, extra] = text.split(contrast);
  if (!next || extra !== undefined) return measured;
  const proposed = values(next.replace(replacement, " "));
  if (!proposed.fields.size || [...proposed.fields.values()].includes("")) return measured;
  const previous = old === undefined ? undefined : values(old).fields;
  if (previous && !previous.size) return measured;
  if (
    !previous &&
    proposed.rest.replace(/(?<!\p{L})(?:at|on|à|a las|um|alle)(?!\p{L})|[\s.,!:;–—-]/gu, "")
  )
    return measured;
  return (claim: string) =>
    measured?.(claim) ?? compareFields(proposed.fields, values(normalize(claim)).fields, previous);
}

/** Compare literal values on two independently sampled accounts of the
 * same subject. A new date alone often just dates another copy. Ignore it
 * here. Ambiguous amounts or times cannot establish a changed field. */
export function comparisonFields(text: string) {
  const { fields } = values(normalize(text), "general");
  fields.delete("date");
  fields.delete("weekday");
  return fields;
}

export const routingTransition =
  /(?<!\p{L})(?:approved|confirmed|accepted|declined|rejected|completed|cancelled|canceled|postponed|rescheduled|moved|corrected|replaced|reversed|submitted|resolved|closed|paid|refunded|shipped|delivered|agreed|signed|renewed|returned|updated|revised|published|(?:annul|confirm|termin|report|valid|approuv|refus)ée?s?|(?:aprobad|confirmad|cancelad|rechazad)[oa]s?|(?:confermat|annullat|approvat)[oaie]|bestätigt|genehmigt|abgesagt|storniert|verschoben)(?!\p{L})|キャンセル|確認済|確定|取消|确认|確認|批准|已完成/iu;
