// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isCognitionAuthoredDocument } from "../cognition-authored.js";
import { routingReferences, routingTerms } from "./cue-index.js";
import type { DocRef } from "@omnesis/core";
import type Database from "better-sqlite3";

const MAX_SOURCES = 32;
const MAX_PROBES = 6;
const MAX_MATCHES = 3;

type Original = { ref: DocRef; sentences: string[]; terms: Set<string> };
type Path = { from: string; via?: DocRef; ref: DocRef };

// Skip quoted replies, signatures and labels explicitly disowned by their
// own record. A name alone cannot win a read. The other end must also
// supply a missing question term and beat any competing path.
const marketing = /\b(?:unsubscribe|sponsored|advertisement|promotion|coupon|promoted)\b/iu;
const withdrawn =
  /\b(?:obsolete|cancelled|canceled|superseded|revoked|expired|withdrawn|withdrew|retracted)\b/iu;
const names =
  /(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{M}]{1,23}(?: \p{Lu}[\p{L}\p{M}]{1,23}){1,3}(?![\p{L}\p{N}])/gu;
const labels = /["“„«「『‘]\s*([\p{L}\p{N}][\p{L}\p{M}\p{N} -]{3,62})\s*["”“»」』’]/gu;
function clues(row: Original, asked: Set<string>) {
  if (row.sentences.some((sentence) => withdrawn.test(sentence))) return [];
  const result = new Map<string, boolean>();
  const head = new Set(routingTerms(row.ref.title ?? ""));
  for (const sentence of row.sentences) {
    if (/\b(?:ignore|not|never|no)\b/iu.test(sentence)) continue;
    function add(value: string, start: number, width: number, marked: boolean) {
      if (value.length > 64) return;
      // Prefer labels assigned at the end of a clause. A marked label
      // may have a short qualifier. A name opening a sentence or a
      // passing attribution is too weak to start another lookup.
      const before = sentence.slice(0, start).trim();
      const after = sentence.slice(start + width).trim();
      if ((!before && !marked) || /\b(?:from|by|via)$/iu.test(before)) return;
      if (after && (!marked || after.length > before.length)) return;
      if (!routingTerms(value).some((t) => !head.has(t) && !asked.has(t))) return;
      // A bare person or place can occur across unrelated projects. As
      // the only connection, it needs an extra question term at one
      // end of the link. Delimiters and explicit labels suffice alone.
      const specific =
        marked || /[,:=]$/u.test(before) || routingTerms(before).some((t) => asked.has(t));
      if (!result.has(value) || specific) result.set(value, specific);
    }
    for (const [canonical, spelling] of routingReferences(sentence)) {
      const start = sentence.indexOf(spelling);
      add(spelling, start, spelling.length, true);
      if (canonical !== spelling.toLowerCase()) add(canonical, start, spelling.length, true);
    }
    for (const m of sentence.matchAll(labels)) add(m[1]!.trim(), m.index, m[0].length, true);
    for (const m of sentence.matchAll(names)) add(m[0], m.index, m[0].length, false);
    if (result.size >= 2) break;
  }
  return [...result].slice(0, 2);
}

/** Look up a new label in the local title index. Sending personal names
 * back through semantic search could export them to an embedding service.
 * Cap raw ids before checking visibility, even for a popular prefix. */
function titles(db: Database.Database, nearby: DocRef[], check?: () => void) {
  const next = db.prepare<[string], { id: string }>(
    "SELECT source_id id FROM documents INDEXED BY idx_documents_source_id WHERE source_id>? ORDER BY source_id LIMIT 1",
  );
  const sources: string[] = [];
  let cursor = "";
  for (let i = 0; i <= MAX_SOURCES; i++) {
    check?.();
    const row = next.get(cursor);
    if (!row) break;
    if (i === MAX_SOURCES) {
      // On a large installation restrict the search to the channels
      // actually represented among the leading hits.
      sources.splice(0, sources.length, ...new Set(nearby.map((hit) => hit.sourceId)));
      break;
    }
    cursor = row.id;
    if (!isCognitionAuthoredDocument(cursor)) sources.push(cursor);
  }
  // Keep title IS NOT NULL in the join. With an inner join SQLite
  // simplifies it away on a NOT NULL column before matching the partial
  // index. The null check removes sources with no matching titles.
  const list = JSON.stringify(sources);
  const prefixes = db.prepare<[string, string, string, number], { id: string }>(
    `SELECT d.id FROM json_each(?) s
       LEFT JOIN documents d INDEXED BY idx_documents_title_source
         ON d.source_id=s.value AND d.title IS NOT NULL
        AND LOWER(d.title)>=LOWER(?) AND LOWER(d.title)<LOWER(?)||char(1114111)
      WHERE d.rowid IS NOT NULL LIMIT ?`,
  );
  return (label: string) => {
    check?.();
    const matches = prefixes.all(list, label, label, MAX_MATCHES + 1);
    const ids = new Set(matches.map((row) => row.id));
    // A forwarded or filed copy can put the label inside its title.
    // Check only this search's bounded live candidates for infix matches.
    for (const hit of nearby)
      if (hit.title && matchesTitle(label, hit.title)) ids.add(hit.documentId);
    return ids.size > MAX_MATCHES ? [] : [...ids];
  };
}

function matchesTitle(label: string, title: string) {
  // Require a complete label to reject nearby names and longer references.
  const normalized = title.toLowerCase();
  const key = label.toLowerCase();
  const start = normalized.indexOf(key);
  if (start < 0 || /[\p{L}\p{M}\p{N}_/-]$/u.test(normalized.slice(0, start))) return false;
  const tail = normalized.slice(start + key.length);
  return !/^[\p{L}\p{M}\p{N}]|^[-_/‐][\p{L}\p{N}]/u.test(tail);
}

/** Start only from a subject match in a live original. Expand at most
 * twice, paying for an intermediate only if the last record closes a gap.
 * No inferred relationship is stored or offered as an assertion. */
export function originalBridge(
  db: Database.Database,
  seeds: string[],
  question: string,
  candidates: string[],
  ref: (id: string) => DocRef | undefined,
  check?: () => void,
): Path | undefined {
  const asked = new Set(routingTerms(question));
  if (asked.size < 3) return;
  // The ordinary automatic read opens at most 2048 characters. Keep
  // evidence inside that span and away from generated image captions.
  const content = db.prepare<[string], { content: string }>(
    "SELECT content FROM documents WHERE id=? AND octet_length(content)<=2048 AND NOT EXISTS(SELECT 1 FROM document_captions WHERE document_id=documents.id)",
  );
  function read(r: DocRef): Original | undefined {
    const text = content.get(r.documentId)?.content;
    if (!text || typeof text !== "string") return;
    const sentences = text
      .split(/(?:^|\n)\s*(?:--|>)/u, 1)[0]!
      .split(/[.!?;。！？；\n]/u, 16)
      .filter((sentence) => !marketing.test(sentence));
    if (!sentences.some((sentence) => sentence.trim())) return;
    const terms = new Set(routingTerms(sentences.join(" ")));
    for (const t of routingTerms(r.title ?? "")) terms.add(t);
    return { ref: r, sentences, terms };
  }
  const pending: { seed: Original; via?: Original }[] = [];
  for (const id of seeds) {
    const hit = ref(id);
    if (!hit?.title || routingTerms(hit.title).filter((t) => asked.has(t)).length < 2) continue;
    const seed = read(hit);
    if (seed) pending.push({ seed });
  }

  // Breadth first so a noisy first title cannot spend all the probes
  // on its successors. Each new record must either add coverage or lead
  // directly to one that does. Prefer the shorter path at equal coverage.
  let find: ReturnType<typeof titles> | undefined;
  let probes = 0;
  const offers = new Map<string, Path & { score: number }>();
  for (const { seed, via } of pending) {
    const gaps = [...asked].filter((t) => !seed.terms.has(t));
    const missing = gaps.filter((t) => !via?.terms.has(t));
    if (probes >= MAX_PROBES) break;
    if (!missing.length) continue;
    for (const [label, specific] of clues(via ?? seed, asked)) {
      if (probes >= MAX_PROBES) break;
      probes++;
      find ??= titles(
        db,
        candidates.slice(0, 16).flatMap((id) => ref(id) ?? []),
        check,
      );
      for (const id of find(label)) {
        if (id === seed.ref.documentId || id === via?.ref.documentId) continue;
        const hit = ref(id);
        if (!hit?.title || !matchesTitle(label, hit.title)) continue;
        const candidate = read(hit);
        if (!candidate) continue;
        const gain = missing.filter((t) => candidate.terms.has(t)).length;
        if (!via && gain < missing.length) pending.push({ seed, via: candidate });
        if (!gain || (!via && !specific && gain < 2)) continue;
        const from = seed.ref.documentId;
        const score = 2 * (gaps.length - missing.length + gain) - (via ? 1 : 0);
        offers.set(JSON.stringify([from, via?.ref.documentId, id]), {
          from,
          ref: hit,
          via: via?.ref,
          score,
        });
      }
    }
  }
  const [best, next] = [...offers.values()].sort((a, b) => b.score - a.score);
  if (!best || best.score === next?.score) return;
  return { from: best.from, via: best.via, ref: best.ref };
}
