// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { CitationReads } from "@omnesis/agent";
import { createFetchManyTool } from "../../packages/agent/src/tools/fetch-many.js";
import { recallTool } from "../../packages/gateway/src/agent/knowledge-recall.js";
import { cueTerms } from "../../packages/gateway/src/brain/knowledge/cue-index.js";
import type { RelatedOriginals } from "../../packages/gateway/src/brain/knowledge/related-originals.js";
import type { SearchPort, ToolContext } from "@omnesis/agent";
import type { Probe } from "./queries/index.js";
import type { database, populate } from "./replay.mjs";

type DB = ReturnType<typeof database>;
type Replay = ReturnType<typeof populate>;

export function expected(replay: Replay, probe: Probe) {
  return probe.evidence.map(({ key, part, anchor }) => {
    if (part === "native") return { id: key, anchor };
    const doc = replay.cases.find((c) => c.e.key === key)?.docs[
      ["early", "bridge", "distraction", "late"].indexOf(part)
    ];
    if (!doc || !doc.body.includes(anchor)) throw Error("Invalid gold " + probe.id);
    return { id: doc.id, anchor };
  });
}

export function lexical(db: DB): SearchPort {
  const lookup = db.prepare<[string, number], { id: string; title: string; content: string }>(
    "SELECT id,title,substr(content,1,384) content FROM shelf WHERE shelf MATCH ? ORDER BY rank LIMIT ?",
  );
  return {
    async search({ query, limit = 16 }) {
      const start = performance.now();
      const terms = cueTerms(query);
      const results = terms.length
        ? lookup
            .all(terms.map((t) => '"' + t.replaceAll('"', '""') + '"').join(" OR "), limit)
            .map((row) => ({
              documentId: row.id,
              title: row.title,
              snippet: row.content,
              sourceType: "synthetic",
              sourceId: "synthetic",
            }))
        : [];
      return { query, results, durationMs: performance.now() - start };
    },
  };
}

export type Plan = Record<string, string[]>;
export async function retrieve(
  db: DB,
  replay: Replay,
  probes: Probe[],
  strategy: "direct" | "recall",
  plan: Plan = {},
  limit = 6,
  port: SearchPort = lexical(db),
  follow: Plan = {},
  related?: RelatedOriginals,
) {
  // The search engine supplies candidates. Real tool argument validation,
  // excerpt selection and citation receipts run on both arms. Only the
  // document port is backed by our local projection of the fictional life.
  const read = db.prepare<
    [string],
    { id: string; title: string; content: string; at: string; version: string }
  >("SELECT id,title,content,source_created_at at,content_hash version FROM documents WHERE id=?");
  const packets = [];
  for (const probe of probes) {
    const { question, id } = probe;
    const subjects = plan[id] ?? [];
    const lookups: string[] = [];
    const hits: string[][] = [];
    const connections: string[][] = [];
    const joint: string[][] = [];
    const linked: RelatedOriginals | undefined = related
      ? async (seeds) => {
          const pointers = await related(seeds);
          connections.push(pointers.map((p) => p.ref.documentId));
          joint.push(...pointers.flatMap((p) => p.joint ?? []));
          return pointers;
        }
      : undefined;
    const counted: SearchPort = {
      search: async (q, s) => {
        const i = lookups.push(q.query) - 1;
        const result = await port.search(q, s);
        hits[i] = result.results.map((r) => r.documentId);
        return result;
      },
    };
    const start = performance.now();
    const receipts = new CitationReads();
    const ctx: ToolContext = { sessionId: "offline", messageId: id, caller: { kind: "operator" } };
    const fetchMany = createFetchManyTool({
      citationReads: receipts,
      port: {
        async fetch(id) {
          const row = read.get(id);
          if (!row) return null;
          return {
            ref: {
              documentId: id,
              title: row.title,
              sourceId: "synthetic",
              sourceType: "synthetic",
            },
            document: { id, content: row.content, at: row.at },
            readSnapshot: { documentId: id, version: row.version },
          };
        },
      },
    });
    let result;
    if (strategy === "direct") {
      const direct = await counted.search({ query: question, limit });
      const documents = direct.results.map((r) => ({
        documentId: r.documentId,
        maxContentChars: 2048,
      }));
      result = documents.length
        ? await fetchMany.invoke({ documents }, ctx)
        : { kind: "document.batch" as const, items: [] };
    } else
      result = await recallTool(counted, fetchMany, () => true, linked).invoke(
        { question, subjects, limit },
        ctx,
      );
    if (result.kind !== "document.batch")
      throw Error("Failed to read candidate evidence for " + id);
    const items = [...result.items];
    const initialReads = items.length;
    const requests = follow[id];
    if (strategy === "recall" && requests?.length && items.length < 8) {
      const alreadyRead = items.map((item) => {
        if (item.kind !== "document") throw Error("Missing original");
        return item.ref.documentId;
      });
      const extra = await recallTool(counted, fetchMany, () => true, linked).invoke(
        {
          question: requests[0],
          subjects: requests.slice(1),
          alreadyRead,
          limit: Math.min(3, 8 - items.length),
        },
        ctx,
      );
      if (extra.kind !== "document.batch") throw Error("Follow-up failed");
      items.push(...extra.items);
    }
    const spans = receipts.snapshot(ctx);
    const docs = items.map((item) => {
      if (item.kind !== "document" || typeof item.document.content !== "string")
        throw Error("Unreadable candidate for " + id);
      const body = item.document.content;
      const documentId = item.ref.documentId;
      const receipt = spans.find((entry) => entry.documentId === documentId);
      const original = read.get(documentId);
      if (
        !original ||
        !receipt ||
        receipt.version !== original.version ||
        (receipt.full
          ? original.content !== body
          : !receipt.spans.some(
              (span) =>
                span.length === body.length &&
                original.content.slice(span.offset, span.offset + span.length) === body,
            ))
      )
        throw Error("Unreceipted evidence for " + id);
      return { id: documentId, at: original.at, title: original.title, body };
    });
    const ids = docs.map((d) => d.id);
    const ms = performance.now() - start;
    const gold = expected(replay, probe);
    const ranks = gold.map(
      ({ id, anchor }) => docs.findIndex((d) => d.id === id && d.body.includes(anchor)) + 1,
    );
    const packet = docs.map(({ title, body, at }, i) => [
      String.fromCharCode(65 + i),
      at,
      title,
      body,
    ]);
    const candidates = new Set([...hits.flat(), ...connections.flat()]);
    const reachable = gold.map(({ id }) => candidates.has(id));
    packets.push({
      probe,
      gold,
      ids,
      ranks,
      ms,
      lookups,
      hits,
      connections,
      joint,
      reachable,
      initialReads,
      input: { id, question, ...(probe.asOf ? { asOf: probe.asOf } : {}), packet },
    });
  }
  return packets;
}

export type ColdPacket = Awaited<ReturnType<typeof retrieve>>[number];

export function counts(packets: ColdPacket[]) {
  const ranks = packets.flatMap((p) => p.ranks);
  const supported = packets.filter((p) => p.ranks.length);
  const times = packets.map((p) => p.ms).sort((a, b) => a - b);
  return {
    questions: packets.length,
    supported: supported.length,
    candidateRecall: supported.flatMap((p) => p.reachable).filter(Boolean).length,
    allCandidates: supported.filter((p) => p.reachable.every(Boolean)).length,
    found: ranks.filter(Boolean).length,
    required: ranks.length,
    complete: supported.filter((p) => p.ranks.every(Boolean)).length,
    extraReads: packets.reduce((n, p) => n + p.ids.length - p.initialReads, 0),
    reads: packets.reduce((n, p) => n + p.ids.length, 0),
    expansions: packets.reduce((n, p) => n + p.connections.length, 0),
    searches: packets.reduce((n, p) => n + p.lookups.length, 0),
    chars: JSON.stringify(packets.map((p) => p.input)).length,
    medianMs: times[Math.floor(times.length / 2)] ?? 0,
    p95Ms: times[Math.floor(times.length * 0.95)] ?? 0,
  };
}
