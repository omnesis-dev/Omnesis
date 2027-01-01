// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CitationReads, type ToolContext } from "@omnesis/agent";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { createAnnotateManyTool } from "@omnesis/agent/src/tools/annotate-many.js";
import { recallTool } from "@omnesis/gateway/src/agent/knowledge-recall.js";
import { relatedOriginals } from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import { deliver } from "../archive/measure.mjs";
import { loadArchive, type Loaded, type Hybrid } from "../archive/store.mjs";
import { clock, digest } from "./cases.mjs";
import type { Capture, worlds } from "./mixed-library.mjs";

export type Index = Omit<Hybrid, "graph">;
export type Preview = { title: string; text: string; days?: number };
export type RecordRead = Preview & { id: string };
export type PaperTrail = { trace: Capture; records: RecordRead[] };
export type Survey = {
  keys: string[];
  hits: Preview[];
  bytes: number;
  ms: number;
  searches: number;
};

const present = (text: string, part: string) =>
  text.includes(part) || text.includes(JSON.stringify(part).slice(1, -1));

function setup(w: Loaded, question: string) {
  const turn: ToolContext = {
    sessionId: digest(question),
    messageId: "current",
    caller: { kind: "operator" },
    timeZone: "UTC",
  };
  const reads = new CitationReads();
  const read = createFetchManyTool({ port: w.documents, citationReads: reads });
  let searches = 0;
  const seen = new Set<string>();
  const search = recallTool(
    {
      ...w.search,
      search: async (input, signal) => {
        const response = await w.search.search(input, signal);
        searches++;
        for (const row of response.results) seen.add(row.documentId);
        return response;
      },
    },
    read,
    () => true,
    async (ids, focus, signal) => relatedOriginals(w.db, ids, focus, () => signal.throwIfAborted()),
    () => clock,
    reads,
  );
  return { turn, reads, search, seen, count: () => searches };
}

// A survey may direct a search but cannot count as support.
export async function preview(w: Loaded, question: string): Promise<Survey> {
  const { turn, reads, search, count } = setup(w, question);
  const call = await deliver(search, { question, survey: true }, turn);
  const { text, result } = call.packet;
  if (reads.snapshot(turn).length || !call.ok || result.kind !== "search.results")
    throw Error("Invalid survey");
  const hits = result.results.slice(0, 6).map(({ title, snippet, ts }) => ({
    title: title && present(text, title) ? title : "",
    text: snippet && present(text, snippet) ? snippet : "",
    ...(ts === undefined ? {} : { days: Math.floor((clock - ts) / 86400000) }),
  }));
  const keys = result.results.slice(0, 6).map((r) => r.documentId);
  return { keys, hits, searches: count(), bytes: Buffer.byteLength(text), ms: call.ms };
}

export async function lookup(
  w: Loaded,
  question: string,
  subjects?: string[],
  survey?: Survey,
  full = false,
): Promise<PaperTrail> {
  const { turn, reads, search, seen, count } = setup(w, question);
  const call = await deliver(
    search,
    {
      question,
      ...(full ? { limit: 8, includeLeads: true } : { limit: 6 }),
      ...(subjects?.length ? { subjects } : {}),
    },
    turn,
  );
  const { text, result } = call.packet;
  if (!call.ok || result.kind !== "document.batch") throw Error("Lookup failure");
  const cite = createAnnotateManyTool({
    port: w.documents,
    citationReads: reads,
    checkOwnerQuotes: () => true,
    originalsCurrent: w.search.originalsCurrent,
  });
  const records: RecordRead[] = [];
  for (const row of result.items) {
    if (row.kind !== "document") throw Error("Unusable record");
    const { document: d, ref } = row;
    const body = d.content;
    if (
      !body ||
      d.id !== ref.documentId ||
      !present(text, d.id) ||
      !present(text, body) ||
      !call.checked
    )
      throw Error("Missing delivered text or publication check");
    const quote = body.slice(0, 128).trim();
    const receipt = await cite.invoke(
      { annotations: [{ documentId: d.id, quote }] },
      { ...turn, requireCitationRead: true },
    );
    if (
      receipt.kind !== "annotate.batch" ||
      receipt.items[0]?.kind !== "annotate.recorded" ||
      receipt.items[0].documentId !== d.id ||
      receipt.items[0].quote !== quote
    )
      throw Error("Record cannot be cited");
    records.push({
      id: d.id,
      title: d.title ?? "",
      text: body,
      ...(ref.ts === undefined ? {} : { days: Math.floor((clock - ref.ts) / 86400000) }),
    });
    seen.add(d.id);
  }
  return {
    records,
    trace: {
      ids: records.map((r) => r.id),
      seen: [...seen],
      searches: count() + (survey?.searches ?? 0),
      bytes: Buffer.byteLength(text),
      previewBytes: survey?.bytes ?? 0,
      ms: call.ms + (survey?.ms ?? 0),
    },
  };
}

export async function eachWorld(
  library: ReturnType<typeof worlds>,
  index: Index | undefined,
  visit: (db: Loaded, question: string, i: number) => Promise<void>,
) {
  const totals = [];
  for (const { requests, originals } of library.versions) {
    const graph = mkdtempSync(join(tmpdir(), "omnesis-decisions-"));
    try {
      const db = await loadArchive(
        originals,
        requests.map((q) => q.ask),
        index ? { ...index, graph } : undefined,
      );
      try {
        for (const { i, ask } of requests) await visit(db, ask, i);
        totals.push(db.stats());
      } finally {
        await db.close();
      }
    } finally {
      rmSync(graph, { recursive: true, force: true });
    }
  }
  return totals;
}
