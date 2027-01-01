// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { instantSafeEnd, withoutCutInstantAtEnd, type SearchPort } from "@omnesis/agent";
import { MAX_UNOPENED_HITS, MAX_UNOPENED_CHARACTERS, type DocRef } from "@omnesis/core";
import { isCognitionAuthoredDocument } from "../brain/cognition-authored.js";
import { fuseRanks, matchTerm, words, type Candidate } from "./knowledge-recall-ranking.js";

export const MAX_SURVEY_HITS = 24;
export const MAX_PREVIEW_BODY_BYTES = 16 * 1024;
const SURVEY_SNIPPET_CHARS = 192;

function excerpt(text: string | undefined, size: number) {
  if (!text || text.length <= size) return text;
  const end = instantSafeEnd(text, 0, size);
  return withoutCutInstantAtEnd(text.slice(0, end).replace(/[\uD800-\uDBFF]$/u, ""));
}

/** One literal window into the current original. A cached search hint
 * supplies an offset only. Prefer distinct question terms over repetitions
 * of one name. Quantities help distinguish conditions from greetings. */
export function surveyPassage(
  body: string | null,
  hint?: string,
  includeOpening = false,
  terms?: ReadonlySet<string>,
) {
  if (!body || (!hint && !includeOpening)) return undefined;
  const width = SURVEY_SNIPPET_CHARS;
  const start = hint ? Math.max(0, body.indexOf(hint.slice(0, width))) : 0;
  if (!terms?.size || body.length <= width) return excerpt(body.slice(start), width);

  // Bound the work even for compact tables and punctuation-heavy exports.
  // The last region catches replies that repeat a long earlier message.
  const starts = new Set([start, 0]);
  const collect = (offset: number, limit: number) => {
    const slice = body.slice(offset, offset + 2048);
    let previous = -64;
    for (const m of slice.matchAll(/(?:\n|[.!?。！？]\s)\s*/gu)) {
      const next = m.index + m[0].length;
      if (next - previous < 36 || offset + next >= body.length) continue;
      starts.add(offset + next);
      previous = next;
      if (starts.size >= limit) break;
    }
  };
  collect(0, 17);
  if (body.length > 2048) collect(Math.max(0, body.length - 2048), 24);
  let best = -1,
    winner = start;
  for (const at of starts) {
    const text = body
      .slice(at, at + width)
      .normalize("NFKC")
      .toLowerCase();
    const present = new Set(text.match(/[\p{L}\p{M}\p{N}]+/gu)?.map(matchTerm));
    let score = 0;
    for (const term of present) if (terms.has(term)) score += 4;
    if (/\p{N}/u.test(text)) score++;
    if (/\p{Sc}\s*\p{N}|\p{N}\s*[%\p{Sc}]/u.test(text)) score++;
    if (score > best) {
      best = score;
      winner = at;
    }
  }
  return excerpt(body.slice(winner), width);
}

// A shared name from an early result can recover a translated correction
// with few of the question's words. Only reorder optional survey hits.
// Count each window once, ignore ubiquitous terms and keep the bonus
// below the weight of one top-eight hit. No new searches or reads.
function surveyRanks(
  groups: DocRef[][],
  seen: Map<string, Candidate>,
  leading: ReadonlySet<string>,
  question?: ReadonlySet<string>,
) {
  const votes = fuseRanks(groups);
  if (votes.size <= MAX_SURVEY_HITS) return votes;
  const tokens = new Map<string, Set<string>>();
  const frequency = new Map<string, number>();
  const near = new Map<string, number>();
  for (const id of votes.keys()) {
    const { title, snippet } = seen.get(id)!.ref;
    const cues = new Set(words([title?.slice(0, 128), snippet?.slice(0, 360)].join(" ")));
    tokens.set(id, cues);
    for (const term of cues) {
      frequency.set(term, (frequency.get(term) ?? 0) + 1);
      if (leading.has(id)) near.set(term, (near.get(term) ?? 0) + 1);
    }
  }
  for (const [id, vote] of votes) {
    let matches = 0;
    for (const word of tokens.get(id)!) {
      if (question?.has(word)) continue;
      const count = frequency.get(word)!;
      if (count >= 2 && count <= 8) matches += (near.get(word) ?? 0) / count;
    }
    vote.weight += Math.min(0.09, matches * 0.04);
  }
  return votes;
}

/** Give the model a choice when it can recognize a condition or an
 * identity that keyword overlap misses. Keep the direct picks first, then
 * the best of each ranking. The model must open the originals separately. */
export function survey(
  port: SearchPort,
  initial: string[],
  pool: Candidate[],
  seen: Map<string, Candidate>,
  groups: DocRef[][],
  protectedIds: ReadonlySet<string>,
  skip: string[] = [],
  focused: string[] = [],
  terms?: ReadonlySet<string>,
  alternativesOnly = false,
) {
  const proposed = new Set(alternativesOnly ? initial : [...initial, ...focused]);
  const votes = surveyRanks(groups, seen, proposed, terms);
  // Reserve space for a reply found via a reference or a direct link.
  // In a short list, keep its place even if it also ranked far down.
  const link = pool.find(
    ({ ref }) =>
      protectedIds.has(ref.documentId) &&
      (alternativesOnly || !votes.has(ref.documentId)) &&
      !skip.includes(ref.documentId) &&
      !proposed.has(ref.documentId),
  );
  if (link) proposed.add(link.ref.documentId);
  // A transport may only have room for one alternative. On a direct
  // read, put the strongest structural link ahead of optional page cues.
  if (alternativesOnly) for (const id of focused) proposed.add(id);
  for (const [id] of [...votes].sort((a, b) => b[1].weight - a[1].weight)) proposed.add(id);
  for (const hit of pool) proposed.add(hit.ref.documentId);
  const shortlist = [...proposed]
    .filter((id) => !skip.includes(id) && !(alternativesOnly && initial.includes(id)))
    .slice(0, alternativesOnly ? MAX_UNOPENED_HITS : MAX_SURVEY_HITS)
    .map((id) => seen.get(id)!.ref);
  if (!shortlist.length) return [];
  // The index and graph reader can lag an edit even before we capture
  // the first revision. Rebuild the exposed fields from one live snapshot.
  const openings = new Set(focused);
  if (link) openings.add(link.ref.documentId);
  const rows = port.originalPreviews?.(shortlist, openings, terms);
  if (
    !rows ||
    rows.length !== shortlist.length ||
    rows.some(
      (row, i) =>
        row.documentId !== shortlist[i]!.documentId ||
        isCognitionAuthoredDocument(row.sourceId, row.documentType),
    )
  )
    return null;
  // An old link can name a former source. Trust a correction only when
  // the live binding and revision agree, never just a different source id.
  const changed = rows.filter((row, i) => row.sourceId !== shortlist[i]!.sourceId);
  if (
    changed.length &&
    !port.originalsCurrent?.(
      changed.map(({ documentId, sourceId }) => ({
        documentId,
        sourceId,
        revision: port.originalRevision?.(documentId) ?? undefined,
      })),
    )
  )
    return null;
  const previews: DocRef[] = [];
  let remaining = (alternativesOnly ? MAX_UNOPENED_CHARACTERS : 12_000) - 1;
  for (const { documentId, sourceId, sourceType, documentType, ts, title, snippet } of rows) {
    const hit = {
      documentId,
      sourceId,
      sourceType,
      documentType,
      ts,
      title: excerpt(title, 96),
      snippet: excerpt(snippet, SURVEY_SNIPPET_CHARS),
    };
    const cost = JSON.stringify(hit).length + 1;
    if (cost > remaining) continue;
    remaining -= cost;
    previews.push(hit);
  }
  return previews;
}
