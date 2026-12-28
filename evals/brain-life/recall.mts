// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { CitationReads } from "@omnesis/agent";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import {
  MAX_PREVIEW_BODY_BYTES,
  recallTool,
  surveyPassage,
} from "@omnesis/gateway/src/agent/knowledge-recall.js";
import { cueTerms } from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import type { DocRef } from "@omnesis/core";
import type { RelatedOriginals } from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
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

// Match the production DocRef clock for keyword and vector-only hits.
// Delayed ingestion must not turn an older source into a newer account.
export type OriginalHit = { id: string; title: string; snippet: string; created: string | null };
export function originalRef({ id, title, snippet, created }: OriginalHit) {
  const ts = Date.parse(created ?? "");
  return {
    documentId: id,
    title,
    snippet,
    sourceType: "synthetic",
    sourceId: "synthetic",
    ...(Number.isFinite(ts) ? { ts } : {}),
  };
}

export function lexical(db: DB): SearchPort {
  const lookup = db.prepare<[string, number], OriginalHit>(
    `SELECT id,title,substr(content,1,384) snippet,
        (SELECT source_created_at FROM documents WHERE documents.id=shelf.id) created
       FROM shelf WHERE shelf MATCH ? ORDER BY rank LIMIT ?`,
  );
  return {
    async search({ query, limit = 16 }) {
      const start = performance.now();
      const terms = cueTerms(query);
      const results = terms.length
        ? lookup
            .all(terms.map((t) => '"' + t.replaceAll('"', '""') + '"').join(" OR "), limit)
            .map(originalRef)
        : [];
      return { query, results, durationMs: performance.now() - start };
    },
  };
}

export type Plan = Record<string, string[]>;
// An opaque, single-question menu. Re-ranking may use visible search hits
// only. Later reads fail closed if even one offered hit changed.
export function surveyRoster(hits: DocRef[], scope?: string) {
  const rows = hits.map((r, i) => [
    String.fromCharCode(65 + i),
    Number.isFinite(r.ts) ? new Date(r.ts!).toISOString() : null,
    r.title,
    r.snippet,
  ]);
  const key = createHash("sha256")
    .update(JSON.stringify([hits.map((r) => r.documentId), rows, ...(scope ? [scope] : [])]))
    .digest("hex");
  return { key, rows };
}
export function pickSurvey(hits: DocRef[], limit: number, selection?: string[], scope?: string) {
  if (!selection) return hits.slice(0, limit);
  const [key, ...choices] = selection;
  if (
    key !== surveyRoster(hits, scope).key ||
    choices.length > limit ||
    new Set(choices).size !== choices.length
  )
    throw Error("Changed or malformed survey");
  return choices.map((letter) => {
    const hit = hits[letter.charCodeAt(0) - 65];
    if (!hit || !/^[A-X]$/.test(letter)) throw Error("Unoffered selection");
    return hit;
  });
}
export function followKey(input: {
  id: string;
  question: string;
  asOf?: string;
  packet: string[][];
}) {
  return createHash("sha256")
    .update(JSON.stringify([input.id, input.question, input.asOf, input.packet]))
    .digest("hex");
}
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
  survey?: Plan,
  refine?: Plan,
) {
  // The search engine supplies candidates. Real tool argument validation,
  // excerpt selection and citation receipts run on both arms. Only the
  // document port is backed by our local projection of the fictional life.
  const read = db.prepare<
    [string],
    { id: string; source: string; title: string; content: string; at: string; version: string }
  >(
    "SELECT id,source_id source,title,content,source_created_at at,content_hash version FROM documents WHERE id=?",
  );
  // The shelf never serves backup or live state. Bind receipts to the
  // visible synthetic source, metadata and body hash, including short reads.
  const version = (r: NonNullable<ReturnType<typeof read.get>>) =>
    createHash("sha256")
      .update(JSON.stringify([r.id, r.source, r.title, r.at, r.version]))
      .digest("hex");
  const snapshot = (ids: readonly string[]) => {
    const keys: string[] = [];
    for (const id of ids) {
      const row = read.get(id);
      if (!row) return null;
      keys.push(version(row));
    }
    const external = port.originalSnapshot?.(ids);
    return external === null ? null : JSON.stringify([external, keys]);
  };
  const packets = [];
  for (const probe of probes) {
    const { question, id } = probe;
    const subjects = plan[id] ?? [];
    const lookups: string[] = [];
    const hits: string[][] = [];
    const connections: string[][] = [];
    const joint: string[][] = [];
    const linked: RelatedOriginals | undefined = related
      ? async (seeds, focus, signal) => {
          const pointers = await related(seeds, focus, signal);
          connections.push(pointers.map((p) => p.ref.documentId));
          joint.push(...pointers.flatMap((p) => p.joint ?? []));
          return pointers;
        }
      : undefined;
    const counted: SearchPort = {
      originalSnapshot: snapshot,
      originalRevision: (id) => {
        const row = read.get(id);
        return row ? version(row) : null;
      },
      // A stale hit may carry an earlier source id. Rebind only against
      // the same visible row and revision that will supply its read.
      originalsCurrent: (rows) =>
        rows.every(({ documentId, sourceId, revision }) => {
          const row = read.get(documentId);
          return !!row && row.source === sourceId && version(row) === revision;
        }),
      // The local shelf and reads share an immutable cutoff. A gateway
      // port may additionally rehydrate stale index hits before release.
      originalPreviews:
        port.originalPreviews ??
        ((rows, includeOpening, terms) => {
          const hydrated: DocRef[] = [];
          for (const hit of rows) {
            const current = read.get(hit.documentId);
            if (!current) return null;
            hydrated.push({
              documentId: current.id,
              title: current.title.slice(0, 128),
              sourceId: current.source,
              sourceType: current.source.split(":", 1)[0]!,
              ts: Date.parse(current.at),
              snippet: surveyPassage(
                Buffer.byteLength(current.content) <= MAX_PREVIEW_BODY_BYTES
                  ? current.content
                  : null,
                hit.snippet,
                includeOpening?.has(hit.documentId),
                terms,
              ),
            });
          }
          return hydrated;
        }),
      search: async (q, s) => {
        const i = lookups.push(q.query) - 1;
        const result = await port.search(q, s);
        hits[i] = result.results.map((r) => r.documentId);
        return result;
      },
    };
    const instant = Date.parse(probe.asOf ?? "2026-10-03T11:00:00.000Z");
    if (!Number.isFinite(instant)) throw Error("Missing time");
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
              sourceId: row.source,
              sourceType: "synthetic",
            },
            document: { id, content: row.content, at: row.at },
            readSnapshot: { documentId: id, version: version(row), sourceRevision: version(row) },
          };
        },
      },
    });
    const recall = recallTool(
      counted,
      fetchMany,
      () => true,
      linked,
      () => instant,
      receipts,
    );
    const open = (candidates: DocRef[]) => {
      const documents = candidates.map((r) => ({
        documentId: r.documentId,
        maxContentChars: 2048,
      }));
      return documents.length
        ? fetchMany.invoke({ documents }, ctx)
        : { kind: "document.batch" as const, items: [] };
    };
    let result;
    let previews: DocRef[] | undefined;
    let refinement:
      { hits: DocRef[]; scope: string; requests: string[]; limit: number } | undefined;
    if (strategy === "direct") {
      const direct = await counted.search({ query: question, limit });
      const documents = direct.results.map((r) => ({
        documentId: r.documentId,
        maxContentChars: 2048,
      }));
      result = documents.length
        ? await fetchMany.invoke({ documents }, ctx)
        : { kind: "document.batch" as const, items: [] };
    } else if (survey) {
      const offered = await recall.invoke({ question, subjects, limit, survey: true }, ctx);
      if (offered.kind !== "search.results" || receipts.snapshot(ctx).length)
        throw Error("Invalid survey");
      previews = offered.results;
      if (Object.keys(survey).length && !Object.hasOwn(survey, id))
        throw Error("Missing survey response");
      const chosen = pickSurvey(previews, limit, survey[id]);
      result = await open(chosen);
    } else result = await recall.invoke({ question, subjects, limit }, ctx);
    if (result.kind !== "document.batch")
      throw Error("Failed to read candidate evidence for " + id);
    const items = [...result.items];
    const initialReads = items.length;
    let requests = follow[id];
    let bound: string | undefined;
    if (
      strategy === "recall" &&
      (survey || probe.asOf !== undefined) &&
      Object.keys(follow).length
    ) {
      // A follow-up can contain phrases from the first read. Check the exact
      // passages and clock seen by the planner before issuing new searches.
      const packet = items.map((item, i) => {
        if (item.kind !== "document" || typeof item.document.content !== "string")
          throw Error("Missing selection");
        const row = read.get(item.ref.documentId);
        if (!row) throw Error("Missing original");
        return [String.fromCharCode(65 + i), row.at, row.title, item.document.content];
      });
      if (
        !Array.isArray(requests) ||
        requests.length > 3 ||
        requests.slice(1).some((q) => typeof q !== "string" || !q.trim() || q.length > 160) ||
        requests[0] !== followKey({ id, question, asOf: probe.asOf, packet })
      )
        throw Error("Changed follow-up evidence");
      bound = requests[0];
      requests = requests.slice(1);
    }
    if (strategy === "recall" && requests?.length && items.length < 8) {
      const alreadyRead = items.map((item) => {
        if (item.kind !== "document") throw Error("Missing original");
        return item.ref.documentId;
      });
      const request = {
        question: requests[0],
        subjects: requests.slice(1),
        alreadyRead,
        limit: Math.min(3, 8 - items.length),
      };
      if (refine) {
        if (!bound) throw Error("Unbound refinement");
        const offered = await recall.invoke({ ...request, survey: true }, ctx);
        if (
          offered.kind !== "search.results" ||
          offered.results.some((r) => alreadyRead.includes(r.documentId))
        )
          throw Error("Invalid refinement");
        const hits = offered.results;
        if (hits.length) {
          // A letter is local to this menu. Bind it to the question, time,
          // exact earlier reads and search plan even when results are tied.
          const scope = JSON.stringify([bound, alreadyRead, requests, request.limit]);
          refinement = { hits, scope, requests, limit: request.limit };
          if (Object.keys(refine).length) {
            if (!Object.hasOwn(refine, id) || !Array.isArray(refine[id]))
              throw Error("Missing refinement");
            const chosen = pickSurvey(hits, request.limit, refine[id], scope);
            const extra = await open(chosen);
            if (extra.kind !== "document.batch") throw Error("Follow-up read failed");
            items.push(...extra.items);
          }
        }
      } else {
        const extra = await recall.invoke(request, ctx);
        if (extra.kind !== "document.batch") throw Error("Follow-up failed");
        items.push(...extra.items);
      }
    }
    if (strategy === "recall" && refine && !refinement && Object.hasOwn(refine, id))
      throw Error("Unexpected refinement");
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
        receipt.version !== version(original) ||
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
      ...(previews ? { previews } : {}),
      ...(refinement ? { refinement } : {}),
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
  const previews = packets.filter((p) => p.previews);
  const refinements = packets.flatMap((p) => (p.refinement ? [p.refinement] : []));
  const offered = previews
    .filter((p) => p.gold.length)
    .map((p) => {
      const offers = [...p.previews!, ...(p.refinement?.hits ?? [])];
      return p.gold.map(({ id, anchor }) => ({
        offered: offers.some((h) => h.documentId === id),
        visible: offers.some((h) => h.documentId === id && h.snippet?.includes(anchor)),
      }));
    });
  return {
    ...(previews.length
      ? {
          previewHits: previews.reduce((n, p) => n + p.previews!.length, 0),
          previewChars: previews.reduce(
            (n, p) => n + JSON.stringify(surveyRoster(p.previews!).rows).length,
            0,
          ),
          offered: offered.flat().filter((g) => g.offered).length,
          allOffered: offered.filter((row) => row.every((g) => g.offered)).length,
          previewAnchors: offered.flat().filter((g) => g.visible).length,
          allPreviewAnchors: offered.filter((row) => row.every((g) => g.visible)).length,
        }
      : {}),
    ...(refinements.length
      ? {
          refinementCases: refinements.length,
          refinementHits: refinements.reduce((sum, r) => sum + r.hits.length, 0),
          refinementChars: refinements.reduce(
            (sum, r) => sum + JSON.stringify(surveyRoster(r.hits).rows).length,
            0,
          ),
        }
      : {}),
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
