// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { calendarLocales } from "./calendar-cues.js";
import { routingReferences } from "./routing-terms.js";

// Expand a literal symbol only to a full unit name in the library's
// supported languages. Case-sensitive symbols and ratios stay distinct.
// Compile just the named unit, and only on a failed exact match.
const intlUnits = new Map([
  ["m", "meter"],
  ["km", "kilometer"],
  ["cm", "centimeter"],
  ["mm", "millimeter"],
  ["L", "liter"],
  ["l", "liter"],
  ["mL", "milliliter"],
  ["ml", "milliliter"],
  ["kg", "kilogram"],
  ["g", "gram"],
  ["h", "hour"],
  ["min", "minute"],
  ["s", "second"],
  ["GB", "gigabyte"],
  ["MB", "megabyte"],
  ["TB", "terabyte"],
]);
const spellings = new Map<string, Set<string>>();
function spelled(symbol: string, word: string) {
  const unit = intlUnits.get(symbol);
  if (!unit || word.length < 3 || intlUnits.has(word)) return false;
  let seen = spellings.get(unit);
  if (!seen) {
    seen = new Set();
    for (const locale of [...calendarLocales, "en-GB"]) {
      const format = new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" });
      for (const n of [1, 2]) {
        const term = format.formatToParts(n).find((p) => p.type === "unit")?.value;
        if (term && term.length >= 3) seen.add(term.toLowerCase());
      }
    }
    spellings.set(unit, seen);
  }
  return seen.has(word.toLowerCase());
}

// Keep the unit case, exponent and denominator intact. Leave ordinary
// currency amounts and clocks to their own parsers.
function measure(part: string, context = false) {
  const match =
    /^([+−-]?) *([€£$]?) *(\d{1,8}(?:[.,]\d{1,2})?) *((?:°?\p{L}{1,24}[²³]?|[€£$])?)(?: *\/ *(°?\p{L}{1,24}[²³]?))?(?=$|[ .,;!])/u.exec(
      part,
    );
  if (!match) return;
  const rest = part.slice(match[0].length);
  if (rest && (!context || /[\p{N}\/]|^ (?:per|par|por|pro|je)(?: |$)/iu.test(rest))) return;
  const [, sign = "", prefix, digits = "", suffix, per] = match;
  const unit = prefix || suffix;
  if (!unit || (prefix && suffix)) return;
  if (!per && /^(?:[€£$]|eur(?:os?)?|gbp|usd|am|pm|uhr)$/iu.test(unit)) return;
  if (/^\p{L}$/u.test(unit) && !/^[mlgLWhsKtVAJNF]$/u.test(unit)) return;
  const value = Number((sign.replace("−", "-") + digits).replace(",", "."));
  return { value, unit, per };
}

function onlyMeasure(text: string) {
  let current = text.normalize("NFC").replace(/\s+/gu, " ").trim().replace(/[.!]$/u, "").trimEnd();
  for (const ref of routingReferences(current).values()) current = current.replace(ref, " ");
  // Inspect the entire remainder from the first digit. This rules out a
  // second price, a range, a decimal tail or a partial match on a unit.
  const start = current.search(/(?:[+−-] *)?(?:[€£$] *)?\d/u);
  if (start < 0 || (start > 0 && /[\p{L}\p{N}.,/−–—-]/u.test(current[start - 1]!))) return;
  return measure(current.slice(start), true);
}

export function measureComparison(body: string, replacement: RegExp, contrast: RegExp) {
  const text = body
    .normalize("NFC")
    .replace(/[^\S\r\n]+/gu, " ")
    .trim()
    .replace(/[.!]$/u, "")
    .trimEnd();
  const [next, old, extra] = text.split(contrast);
  if (!next || extra !== undefined) return;
  const proposal = measure(next.replace(replacement, " ").trim().replace(/,$/u, ""));
  if (!proposal) return;
  const previous = old === undefined ? undefined : measure(old.trim());
  const matches = (other: ReturnType<typeof measure>) =>
    other &&
    other.per === proposal.per &&
    (other.unit === proposal.unit ||
      (!other.per && (spelled(other.unit, proposal.unit) || spelled(proposal.unit, other.unit))));
  return (claim: string): "same" | "different" | undefined => {
    const prior = onlyMeasure(claim);
    if (!prior || !matches(prior)) return;
    if (old !== undefined && (!matches(previous) || prior.value !== previous?.value)) return;
    return prior.value === proposal.value ? "same" : "different";
  };
}
