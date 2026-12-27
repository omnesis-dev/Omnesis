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
  const heading = new Set(routingTerms(row.title.slice(0, 160)));
  const body = routingTerms(row.content.slice(0, 800));
  const terms = new Set([...heading, ...body]);
  const refs = new Set([...terms].filter(isRoutingReference));
  return { id: row.id, heading, terms, refs };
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
  const frequencies = new Map<string, number>();
  for (const { terms } of rows)
    for (const word of terms) frequencies.set(word, 1 + (frequencies.get(word) ?? 0));
  const pairs: Array<{ a: string; b: string; score: number }> = [];
  for (const [i, a] of rows.entries())
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j]!;
      if (a.id === b.id || (focus && !focus.has(a.id) && !focus.has(b.id))) continue;
      const exact = [...a.refs].some((code) => b.refs.has(code));
      if (!exact && a.refs.size && b.refs.size) continue;
      let score = exact ? 10 : 0;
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
        score += weight * (inTitle ? 1.65 : 1);
      }
      if (!exact && (overlap < 2 || (!titled && overlap < 3))) continue;
      pairs.push({ a: a.id, b: b.id, score });
    }
  pairs.sort((l, r) => r.score - l.score || l.a.localeCompare(r.a) || l.b.localeCompare(r.b));
  const degree = new Map<string, number>();
  const chosen: string[][] = [];
  for (const { a, b } of pairs) {
    const left = degree.get(a) ?? 0,
      right = degree.get(b) ?? 0;
    if (left >= 3 || right >= 3) continue;
    chosen.push([a, b]);
    degree.set(a, left + 1);
    degree.set(b, right + 1);
    if (chosen.length >= Math.min(rows.length, focus ? Math.max(8, 3 * focus.size) : 8)) break;
  }
  return chosen;
}

export const COMPARE_EVIDENCE =
  "When compareSources is present, treat each pair as a possible connection. Test whether these originals concern the same subject, person, time and scope. Trace requests through revisions to outcomes across channels. A shared term or a connection to a third record proves nothing by itself. Check other records independently, including isolated ones.";
