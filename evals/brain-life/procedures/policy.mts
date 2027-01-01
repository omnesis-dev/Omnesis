// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  liveOriginals,
  originalSnapshot,
  type LinkedOriginal,
} from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import {
  routingReferences,
  routingTerms,
} from "@omnesis/gateway/src/brain/knowledge/routing-terms.js";
import { fields, learn, predict, corroborate, paired, type RecordText } from "./learn.mjs";
import type Database from "better-sqlite3";
import type { DocRef } from "@omnesis/core";
import type { Lesson } from "./world.mjs";

export const arms = [
  "current",
  "literal",
  "both",
  "learnt",
  "checked",
  "paired",
  "adaptive",
  "anchored",
  "anchoredSwap",
  "precedence",
  "swapped",
  "noisy",
  "oneEach",
  "fewer",
  "shuffle",
  "torn",
] as const;
export type Arm = (typeof arms)[number];
export type Meter = {
  lookups: number;
  bodies: number;
  bytes: number;
  history: number;
  rules: number;
  training: number;
};
export function prepare(db: Database.Database, past: Lesson[], arm: Arm) {
  const cache = new Map<string, RecordText | undefined>();
  const read = db.prepare<[string], { content: string }>(
    "SELECT content FROM documents WHERE id=? AND octet_length(content)<=2048 AND NOT EXISTS(SELECT 1 FROM document_captions WHERE document_id=documents.id)",
  );
  const meter: Meter = { lookups: 0, bodies: 0, bytes: 0, history: 0, rules: 0, training: 0 };
  function record(id: string) {
    if (cache.has(id)) return cache.get(id);
    const row = liveOriginals(db, [id]).get(id);
    const body = row?.title ? read.get(id)?.content : undefined;
    const result =
      row?.title && body ? { id, body, channel: row.source, title: row.title } : undefined;
    meter.bodies++;
    meter.bytes += Buffer.byteLength(body ?? "");
    cache.set(id, result);
    return result;
  }
  const start = performance.now();
  const history = arm === "current" || arm === "literal" || arm === "both" ? [] : past.slice(0, 32);
  // Ablations use a history selected without looking at the test question.
  const examples = history.flatMap(({ question, cited }, index) => {
    const records = cited.flatMap((id) => record(id) ?? []);
    if (records.length !== 2) return [];
    if (arm === "fewer" && index % 3 === 2) return [];
    if (arm === "oneEach") {
      const sameEvent = history.filter((l) => l.cited.some((id) => cited.includes(id)));
      if (sameEvent[0] !== history[index]) return [];
    }
    if (arm === "torn") return [{ question, records: records.slice(1) }];
    const old =
      arm === "swapped" || arm === "anchoredSwap" || (arm === "noisy" && index % 4 === 0)
        ? (history.find((l) => l !== history[index] && l.cited.some((id) => cited.includes(id)))
            ?.question ?? question)
        : arm === "shuffle"
          ? history[(index + 1) % history.length]!.question
          : question;
    return [{ question: old, records }];
  });
  const rules = learn(examples).filter((r) => arm !== "learnt" || (r.contrasts ?? 0) >= 2);
  meter.rules = rules.length;
  meter.history = cache.size;
  meter.training = performance.now() - start;
  const prefix = db.prepare<
    [string, string, string],
    { id: string }
  >(`SELECT d.id FROM (SELECT ? AS channel) s
  LEFT JOIN documents d INDEXED BY idx_documents_title_source
  ON d.source_id=s.channel AND d.title IS NOT NULL AND LOWER(d.title)>=LOWER(?) AND LOWER(d.title)<LOWER(?)||char(1114111) WHERE d.rowid IS NOT NULL LIMIT 4`);
  const channels = db.prepare<[], { source_id: string }>(
    "SELECT id AS source_id FROM sources ORDER BY id LIMIT 32",
  );
  function unique(spelling: string, canonical: string, channel?: string) {
    const found: RecordText[] = [];
    for (const source of channel ? [channel] : channels.all().map((row) => row.source_id)) {
      meter.lookups++;
      const candidates = prefix.all(source, spelling, spelling);
      if (candidates.length === 4) return;
      for (const { id } of candidates) {
        const other = record(id);
        if (!other || !routingReferences(other.title).has(canonical)) continue;
        found.push(other);
      }
    }
    return found.length === 1 ? found[0] : undefined;
  }
  function suggest(ids: string[], question: string) {
    const asked = routingTerms(question);
    const proposed = new Map<string, { from: string; to: RecordText; gain: number }>();
    for (const id of ids.slice(0, 3)) {
      const root = record(id);
      if (!root) continue;
      const title = new Set(routingTerms(root.title));
      if (asked.filter((t) => title.has(t)).length < 2) continue;
      const gap = asked.filter((t) => !title.has(t));
      function offer(to: RecordText, gain: number) {
        if (id !== to.id) proposed.set(JSON.stringify([id, to.id]), { from: id, to, gain });
      }
      if (arm === "literal" || arm === "both") {
        const anchors = fields(root.body);
        for (const [canonical, spelling] of [...routingReferences(root.body)].slice(0, 3)) {
          const f = {
            canonical,
            spelling,
            qualifier: anchors.find((x) => x.canonical === canonical)?.qualifier ?? "",
          };
          const target = unique(f.spelling, f.canonical);
          if (!target) continue;
          const words = new Set(routingTerms(target.title + " " + target.body + " " + f.qualifier));
          const gain = gap.filter((t) => words.has(t)).length;
          if (gain || arm === "both") offer(target, gain);
        }
      } else {
        const selection = predict(rules, question, root);
        if (!selection) continue;
        const { field, target } = selection;
        const other = unique(field.spelling, field.canonical, target);
        if (!other) continue;
        if (arm === "learnt" || arm === "checked") {
          if (arm === "learnt" || selection.rules.some((r) => corroborate(r, other)))
            offer(other, 1);
        } else {
          const alt = [...routingReferences(root.body)].filter(
            ([code]) => code !== field.canonical,
          );
          if (alt.length !== 1) continue;
          const [canonical, spelling] = alt[0]!;
          const partner = unique(spelling, canonical, target);
          if (!partner) continue;
          if (
            (arm === "anchored" || arm === "anchoredSwap") &&
            !selection.rules.some((r) => r.aligned)
          )
            continue;
          if (selection.rules.every((r) => paired(r, other, partner))) offer(other, 1);
          else if (
            !["paired", "precedence", "anchored", "anchoredSwap"].includes(arm) &&
            selection.rules.every((r) => paired(r, partner, other))
          )
            offer(partner, 1);
        }
      }
    }
    const [selected, alternative] = [...proposed.values()].sort((a, b) => b.gain - a.gain);
    if (!selected) return;
    if (
      arm === "both"
        ? proposed.size > 2 || (alternative && alternative.from !== selected.from)
        : alternative?.gain === selected.gain
    )
      return;
    const extra = arm === "both" ? alternative?.to : undefined;
    const { from, to } = selected;
    const snapshot = originalSnapshot(db, [from, ...(extra ? [extra.id] : []), to.id]);
    if (!snapshot) return;
    const ref = (to: RecordText): DocRef => ({
      sourceId: to.channel,
      sourceType: to.channel.split(":")[0]!,
      documentId: to.id,
      title: to.title,
      documentType: "file",
    });
    return {
      from,
      ref: ref(to),
      ...(extra ? { via: ref(extra) } : {}),
      edge: "mention",
      snapshot,
    } satisfies LinkedOriginal;
  }
  return { suggest, meter };
}
