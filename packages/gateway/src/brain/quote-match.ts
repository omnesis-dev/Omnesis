// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { normalizeForQuoteMatch } from "@omnesis/core";

/**
 * The evidence firewall's quote test — one normalized-substring predicate
 * shared by every consumer that must agree on "does this quote still appear
 * in that document": the annotation tools' write/revise firewall
 * (`runtime/tools.ts`) and the content-change invalidators' surgical
 * quote-survival check (`storage/annotations.ts` /
 * `storage/person-annotations.ts`). A leaf module (only @omnesis/core) so the
 * storage layer (imported by the writer worker) never pulls the agent-tools
 * graph. The canonical form itself is @omnesis/core's `normalizeForQuoteMatch`
 * (case, whitespace, and typographic punctuation — curly quotes, dashes,
 * ellipsis — insensitive), shared with the agent package's citation verifier
 * so write-time acceptance and every later re-check agree.
 */

/** Canonical form for substring matching — delegates to the shared normalizer. */
function normalizeForMatch(s: string): string {
  return normalizeForQuoteMatch(s);
}

/**
 * Case- and whitespace-insensitive substring test — the reground teeth.
 * Typographic variants (curly/straight quotes, dash forms, NBSP, ellipsis)
 * are folded; other punctuation must match the source exactly.
 */
export function containsNormalized(haystack: string, needle: string): boolean {
  const n = normalizeForMatch(needle);
  return n.length > 0 && normalizeForMatch(haystack).includes(n);
}

/**
 * Normalizing a whole document body is O(content) and allocates a full copy;
 * the firewall does it once per grounding quote, so the Brain re-normalizes
 * the same evidence doc many times across a run (its firewall, entailment, and
 * per-atom checks), synchronously on the main event loop. This bounded cache
 * collapses those to one normalization per distinct content, keyed on the
 * document's `content_hash` — a change of content is a change of hash, so a
 * stale entry can never mask edited text (which would let the firewall pass a
 * quote no longer present). Keep it small: entries are normalized copies of
 * document bodies.
 */
const NORMALIZED_CACHE_MAX = 16;
const normalizedByContentHash = new Map<string, string>();

function normalizedForHash(contentHash: string, content: string): string {
  const cached = normalizedByContentHash.get(contentHash);
  if (cached !== undefined) {
    // Refresh LRU recency.
    normalizedByContentHash.delete(contentHash);
    normalizedByContentHash.set(contentHash, cached);
    return cached;
  }
  const normalized = normalizeForMatch(content);
  normalizedByContentHash.set(contentHash, normalized);
  if (normalizedByContentHash.size > NORMALIZED_CACHE_MAX) {
    const oldest = normalizedByContentHash.keys().next().value;
    if (oldest !== undefined) normalizedByContentHash.delete(oldest);
  }
  return normalized;
}

/** Like {@link containsNormalized}, but memoizes the normalized haystack by the
 *  document's content hash so repeated quote checks against one doc normalize
 *  its body once. Use for the firewall/entailment path where the same evidence
 *  doc is checked many times per run. */
export function containsNormalizedForContent(
  contentHash: string,
  content: string,
  needle: string,
): boolean {
  const n = normalizeForMatch(needle);
  return n.length > 0 && normalizedForHash(contentHash, content).includes(n);
}

/**
 * Resolve a quote without a recorded offset to one original passage. A
 * normalized substring proves membership only. A repeated match could have
 * two different speakers or conditions, so don't choose one on the caller's
 * behalf. Never use a folded string's offsets directly on an original.
 */
export function uniqueQuotePassage(source: string, quote: string, hash?: string) {
  const wanted = normalizeForMatch(quote);
  if (!wanted) return null;
  const normalized = hash ? normalizedForHash(hash, source) : normalizeForMatch(source);
  const at = normalized.indexOf(wanted);
  if (at < 0 || normalized.indexOf(wanted, at + 1) >= 0) return null;
  const until = at + wanted.length;
  const original = (start: number, end: number) => {
    // Bound the recovered source before slicing. Whitespace folding can
    // otherwise turn a short input into a witness larger than the packet.
    if (end - start > 2048) return null;
    const text = source.slice(start, end);
    return normalizeForMatch(text) === wanted ? { quote: text, start, end } : null;
  };
  // Equal length alone is insufficient. Composition and expansion may
  // cancel out. Plain ASCII can only keep or shrink each span.
  if (source === normalized || (source.length === normalized.length && !/\P{ASCII}/u.test(source)))
    return original(at, until);

  // A verbatim selection is common, even late in a large record.
  // Uniqueness above is still checked on the *normalized* body. An ASCII
  // selection in ASCII, or a whole run bounded by whitespace in any
  // script, cannot compose with a neighboring character or change case
  // by context. Otherwise even the first literal match might be wrong
  // (the base letter of a decomposed accent, for example).
  const literal = quote.trim();
  const exact = source.indexOf(literal);
  if (
    exact !== -1 &&
    (exact === 0 || /\s/u.test(source[exact - 1]!)) &&
    (exact + literal.length === source.length || /\s/u.test(source[exact + literal.length]!))
  )
    return original(exact, exact + literal.length);
  if (!/\P{ASCII}/u.test(source)) {
    if (exact !== -1) return original(exact, exact + literal.length);
    const lower = source.toLowerCase().indexOf(wanted);
    if (lower !== -1) return original(lower, lower + wanted.length);
  }

  // NFC, whitespace runs and typographic expansions can change lengths.
  // The normalizer preserves word boundaries. Walk them in lockstep and
  // resolve just the two endpoint words, keeping auxiliary space bounded.
  let pos = 0,
    start = -1;
  for (const m of source.matchAll(/\S+/gu)) {
    const space = normalized.indexOf(" ", pos);
    const next = space === -1 ? normalized.length : space;
    const word = m[0];
    if (start === -1 && at < next) start = m.index + unfoldEdge(word, at - pos, false);
    if (until <= next) {
      const end = m.index + word.length - unfoldEdge(word, next - until, true);
      return start < 0 || end <= start ? null : original(start, end);
    }
    pos = next + 1;
  }
  return null;
}

// Largest original prefix (suffix) fitting the normalized distance from
// that edge. The caller confirms the recovered text, including boundaries
// within a combined character, before accepting the passage.
function unfoldEdge(word: string, distance: number, reverse: boolean) {
  if (!distance) return 0;
  if (word.length === normalizeForMatch(word).length && !/\P{ASCII}/u.test(word)) return distance;
  let low = 0,
    high = word.length;
  while (low + 1 < high) {
    const n = low + Math.floor((high - low) / 2);
    if (normalizeForMatch(reverse ? word.slice(-n) : word.slice(0, n)).length <= distance) low = n;
    else high = n;
  }
  return low;
}
