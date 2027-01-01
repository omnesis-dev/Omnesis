// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A cut inside a word or a compound reference can invent an exact
 * match. Use the same bounded text for routing and phrase checks. */
export function cuePrefix(message: string, limit: 1024 | 4096) {
  if (message.length <= limit) return message;
  const prefix = message.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
  const next = message.slice(prefix.length, prefix.length + 3);
  if (!/^[-_/‐]?[\p{L}\p{M}\p{N}]/u.test(next)) return prefix;
  const chars = [...prefix];
  while (chars.length && /^[-_/‐\p{L}\p{M}\p{N}]/u.test(chars[chars.length - 1]!)) chars.pop();
  return chars.join("");
}

const filler = new Set(
  "about above after before been being could email from have into more must other over record records should some than that their them then there these they this those through under update updated what when where which will with would your yours sent subject reply message https http www example".split(
    " ",
  ),
);
const segments = new Intl.Segmenter("und", { granularity: "word" });

/** Use word boundaries across scripts. A short product code can be much more
 * informative than another sentence of quoted boilerplate. */
export function cueTerms(input: string): string[] {
  const text = input.slice(0, 4096).normalize("NFKC").toLowerCase();
  return segmentTerms(text, new Set());
}

function segmentTerms(text: string, words: Set<string>): string[] {
  for (const { segment, isWordLike } of segments.segment(text)) {
    if (!isWordLike || segment.length > 64 || filler.has(segment)) continue;
    if (
      /^\p{N}+$/u.test(segment)
        ? segment.length < 5
        : segment.length < 4 &&
          !/[\p{N}\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Thai}]/u.test(
            segment,
          )
    )
      continue;
    words.add(segment);
    if (words.size === 64) break;
  }
  return [...words];
}

/**
 * Ticket punctuation varies across sources. Canonicalize the separator between
 * a prefix and its number while keeping leading zeros, letter suffixes and
 * numeric sub-parts. A sub-part cannot collapse into the longer parent number.
 * Scan the bounded input for references before collecting ordinary terms so
 * that a long introduction cannot use up the entire term budget.
 */
export function routingTerms(input: string): string[] {
  const { text, references } = scanReferences(input);
  return segmentTerms(text, references);
}

const normalize = (value: string) => value.normalize("NFKC").toLowerCase();

function scanReferences(
  input: string,
  capture?: (term: string, spelling: string, offset: number) => void,
) {
  const references = new Set<string>();
  let occurrences = 0;
  const remember = (term: string, spelling: string, offset: number) => {
    occurrences++;
    if (references.size >= 16 || references.has(term)) return;
    references.add(term);
    capture?.(term, spelling, offset);
  };
  const text = normalize(input.slice(0, 4096))
    .replace(
      /(?<![\p{L}\p{N}])#\s*(\p{Nd}{5,16})(?![\p{L}\p{N}])/gu,
      (match: string, digits: string, offset: number) => {
        remember("#" + digits, match, offset);
        // Keep offsets stable for the second pass.
        return " ".repeat(match.length);
      },
    )
    .replace(
      /(?<![\p{L}\p{N}])(\p{L}{1,16})[-_/‐]?(\p{Nd}{2,16}[\p{L}\p{Nd}]{0,6})(?:[-_/‐](\p{L}{1,2}|\p{Nd}{1,8}))?(?![\p{L}\p{N}])/gu,
      (
        match: string,
        prefix: string,
        number: string,
        suffix: string | undefined,
        offset: number,
      ) => {
        const term =
          prefix + number + (suffix ? (/^\p{Nd}/u.test(suffix) ? "_" : "") + suffix : "");
        if (isRoutingReference(term)) remember(term, match, offset);
        return term;
      },
    );
  return { text, references, occurrences };
}

/** A link inferred from a single occurrence must not silently
 * conflate two references whose spellings normalize to the same key. */
export function soleRoutingReference(input: string) {
  const { references, occurrences } = scanReferences(input);
  return occurrences === 1 ? references.values().next().value : undefined;
}

const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });

/** First original spelling per canonical reference for literal search. The
 * normalizer can change string length before a match (e.g. a ligature). */
export function routingReferences(input: string): Map<string, string> {
  const raw = input.slice(0, 4096);
  const result = new Map<string, string>();
  let boundaries: Map<number, number> | undefined;
  scanReferences(raw, (key, match, offset) => {
    const direct = raw.slice(offset, offset + match.length);
    if (normalize(direct) === match) {
      result.set(key, direct);
      return;
    }
    if (!boundaries) {
      boundaries = new Map([[0, 0]]);
      let position = 0;
      for (const { index, segment } of graphemes.segment(raw)) {
        position += normalize(segment).length;
        boundaries.set(position, index + segment.length);
      }
    }
    const start = boundaries.get(offset);
    const end = boundaries.get(offset + match.length);
    if (start === undefined || end === undefined) return;
    const source = raw.slice(start, end);
    if (normalize(source) === match) result.set(key, source);
  });
  return result;
}

/** Use only after canonicalization. Bare numbers and calendar years
 * are too common to bring unrelated records into a joint reading. */
export function isDistinctRoutingReference(term: string): boolean {
  return (
    isRoutingReference(term) &&
    /^\p{L}{2,}\p{Nd}{3}/u.test(term) &&
    !/^\p{L}+(?:19|20)\d{2}$/u.test(term)
  );
}

export function isRoutingReference(term: string): boolean {
  return (
    /^#\p{Nd}{5,16}$/u.test(term) ||
    (term.length >= 5 && /^\p{L}+\p{Nd}{2}[\p{L}\p{Nd}_]*$/u.test(term))
  );
}
