// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isRoutingReference, routingTerms } from "./cue-index.js";

/** Ephemeral comparison suggestions over an already authorized, bounded
 * set of originals. IDs only. These never create a relation, a citation,
 * a fetch, a new work item or an obligation to publish. */
interface Passage {
  id: string;
  title: string;
  content: string;
}

function cues(row: Passage) {
  const title = row.title.slice(0, 160);
  const content = row.content.slice(0, 800);
  const heading = new Set(routingTerms(title));
  const body = routingTerms(content);
  const terms = new Set([...heading, ...body]);
  const refs = new Set([...terms].filter(isRoutingReference));
  return { id: row.id, title, content, body, heading, terms, refs };
}

type Row = ReturnType<typeof cues>;
type Pair = { a: string; b: string; score: number };
const TITLE_WEIGHT = 1.65;

function documentFrequencies(rows: Row[]) {
  const frequencies = new Map<string, number>();
  for (const { terms } of rows)
    for (const word of terms) frequencies.set(word, 1 + (frequencies.get(word) ?? 0));
  return frequencies;
}

// Retain actual adjacency. Joining a set of filtered terms invents phrases
// across discarded words, sentence boundaries and signatures.
function fragments(text: string, terms: ReadonlySet<string>, inBody: boolean) {
  const result = new Set<string>();
  for (const line of text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[\r\n,:;|]+/)) {
    const words = [...line.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].filter(
      ([word]) => terms.has(word) && !/\p{N}/u.test(word),
    );
    if (inBody && words.length < 3) continue;
    for (let i = 1; i < words.length; i++) {
      const a = words[i - 1]!;
      const b = words[i]!;
      if (a[0] !== b[0] && /^[\t\p{Zs}]+$/u.test(line.slice(a.index + a[0].length, b.index)))
        result.add(a[0] + " " + b[0]);
    }
  }
  return result;
}

function titleMatches(rows: Row[], frequencies: Map<string, number>, minimumBodies: 1 | 2) {
  const index = rows
    .filter((row) => !rows.some((other) => other !== row && other.id === row.id))
    .map((row) => ({
      ...row,
      headings: fragments(row.title, row.heading, false),
      mentions: fragments(row.content, new Set(row.body), true),
      // A third word of a copied headline is part of the same clue.
      context: new Set(
        row.body.filter(
          (term) => frequencies.get(term) === 2 && !row.heading.has(term) && !/\p{N}/u.test(term),
        ),
      ),
      // A copy, including a change to just a number, cannot corroborate a lead.
      independent: row.body.some((term) => frequencies.get(term) === 1 && !/\p{N}/u.test(term)),
    }));
  const pairs: Pair[] = [];
  for (const title of index) {
    for (const phrase of title.headings) {
      const words = phrase.split(" ");
      if (
        words.some((word) => frequencies.get(word)! > Math.max(3, rows.length * 0.35)) ||
        index.some((row) => row !== title && row.headings.has(phrase))
      )
        continue;
      const bodies = index.filter(
        (row) => row.id !== title.id && row.independent && row.mentions.has(phrase),
      );
      if (bodies.length < minimumBodies) continue;
      const coded = [title, ...bodies].filter((row) => row.refs.size);
      if (
        coded.length > 1 &&
        ![...coded[0]!.refs].some((ref) => coded.every((row) => row.refs.has(ref)))
      )
        continue;
      // A recurring name alone does not identify a shared matter. At least
      // one original must also share a separate, locally distinctive clue.
      const candidates = bodies.map((match) => ({
        a: title.id,
        b: match.id,
        score: match.body.filter((term) => title.context.has(term)).length,
      }));
      if (!candidates.some((pair) => pair.score)) continue;
      for (const pair of candidates) if (minimumBodies === 2 || pair.score) pairs.push(pair);
    }
  }
  return pairs;
}

/** Direct [title, body] suggestions over up to 16 already readable originals.
 * A caller explicitly screening a single pair needs corroborating context
 * on that pair itself. No phrase or body text leaves this comparison. */
export function titledEvidencePairs(
  records: readonly Passage[],
  options: { minimumBodies?: 1 | 2 } = {},
): Array<[string, string]> {
  const rows = records.slice(0, 16).map(cues);
  const pairs = titleMatches(rows, documentFrequencies(rows), options.minimumBodies ?? 2);
  return strongest(pairs, Math.min(rows.length, 8));
}

/** Local inverse document frequency makes a signature or recurring
 * header a poor reason to join otherwise independent evidence. Compare
 * neighbours directly: never assume similarity is transitive. Callers
 * on the gateway cap this at 16 sources. */
export function evidencePairs(
  records: readonly Passage[],
  focus?: ReadonlySet<string>,
): string[][] {
  const rows = records.slice(0, focus ? 256 : 16).map(cues);
  const frequencies = documentFrequencies(rows);
  // In windows of six or more the ordinary filter already keeps clues
  // shared by three originals. Leave larger candidate pools unchanged.
  const titledPairs =
    rows.length >= 3 && rows.length < 6 ? titleMatches(rows, frequencies, 2) : undefined;
  const pairs: Pair[] = [];
  for (const [i, a] of rows.entries())
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j]!;
      if (a.id === b.id || (focus && !focus.has(a.id) && !focus.has(b.id))) continue;
      const exact = [...a.refs].some((code) => b.refs.has(code));
      if (!exact && a.refs.size && b.refs.size) continue;
      const phrase = titledPairs?.some(
        ({ a: x, b: y }) => (x === a.id && y === b.id) || (x === b.id && y === a.id),
      );
      let score = exact ? 10 : phrase ? 2 * TITLE_WEIGHT : 0;
      let overlap = 0;
      let titled = false;
      for (const term of a.terms) {
        if (!b.terms.has(term) || isRoutingReference(term)) continue;
        const frequency = frequencies.get(term)!;
        // In a small frontier the subject of a pair may be shared with a
        // third record. Keep that clue only while it covers at most half.
        if (frequency > Math.max(2, Math.min(3, rows.length / 2), rows.length * 0.35)) continue;
        const inTitle = a.heading.has(term) || b.heading.has(term);
        if (inTitle) titled = true;
        overlap++;
        const weight = 1 + Math.log((rows.length + 1) / (frequency + 1));
        score += weight * (inTitle ? TITLE_WEIGHT : 1);
      }
      if (!exact && !phrase && (overlap < 2 || (!titled && overlap < 3))) continue;
      pairs.push({ a: a.id, b: b.id, score });
    }
  return strongest(pairs, Math.min(rows.length, focus ? Math.max(8, 3 * focus.size) : 8));
}

function strongest(pairs: Pair[], limit: number) {
  pairs.sort((l, r) => r.score - l.score || l.a.localeCompare(r.a) || l.b.localeCompare(r.b));
  const neighbours = new Map<string, Set<string>>();
  const chosen: Array<[string, string]> = [];
  for (const { a, b } of pairs) {
    const left = neighbours.get(a);
    const right = neighbours.get(b);
    if (left?.has(b) || left?.size === 3 || right?.size === 3) continue;
    chosen.push([a, b]);
    neighbours.set(a, (left ?? new Set<string>()).add(b));
    neighbours.set(b, (right ?? new Set<string>()).add(a));
    if (chosen.length >= limit) break;
  }
  return chosen;
}

export const COMPARE_EVIDENCE =
  "When compareSources is present, treat each pair as a possible connection. Test whether these originals concern the same subject, person, time and scope. Trace requests through revisions to outcomes across channels. A shared term or a connection to a third record proves nothing by itself. Check other records independently, including isolated ones.";
