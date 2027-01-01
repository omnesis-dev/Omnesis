// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, onTestFinished } from "vitest";
import {
  CitationReads,
  createAnnotateTool,
  fitToolResultForModel,
  type SearchPort,
  type ToolContext,
} from "@omnesis/agent";
import { CodexReadDeliveries } from "@omnesis/agent/src/codex-app-server-reads.js";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { priorRecallIds } from "@omnesis/agent/src/tools/citation-history.js";
import { originalSnapshot } from "../brain/knowledge/related-originals.js";
import { createFreshTestMemoryDatabase } from "../testing/fresh-database.js";
import { recallTool } from "./knowledge-recall.js";
import { createGatewayDocumentPort } from "./ports.js";

const tool = "knowledge_recall";
const turn: ToolContext = {
  sessionId: "session",
  messageId: "question",
  caller: { kind: "operator" },
};
const request = { question: "Studio inventory", limit: 8 };
const quote = "Shelves have six compartments.";

function setup() {
  const db = createFreshTestMemoryDatabase();
  onTestFinished(() => {
    db.close();
  });
  const add = db.prepare(
    `INSERT INTO documents
      (id,provider_id,source_id,external_id,title,content,content_hash,metadata,
      source_created_at,source_updated_at,ingested_at,updated_at)
      VALUES(?,'synthetic','synthetic:items',?,?,?,'v1','{}','2026-04-15','2026-04-15','2026-04-15','2026-04-15')`,
  );
  const hits = Array.from({ length: 8 }, (_, i) => {
    const documentId = "80000000-1111-4111-8000-00000000000" + i;
    const title = "Studio inventory " + i;
    add.run(documentId, documentId, title, quote + " " + documentId + " " + "a".repeat(1960));
    return { documentId, sourceId: "synthetic:items", sourceType: "synthetic", title };
  });
  const port: SearchPort = {
    search: async ({ query }) => ({ query, durationMs: 1, results: hits }),
    originalSnapshot: (ids) => originalSnapshot(db, ids),
  };
  const reads = new CitationReads();
  const documents = createGatewayDocumentPort(db);
  const fetch = createFetchManyTool({ port: documents, citationReads: reads });
  const annotate = createAnnotateTool({
    port: documents,
    citationReads: reads,
    checkOwnerQuotes: () => true,
  });
  const cite = (documentId: string) => annotate.invoke({ documentId, quote }, turn);
  const recall = recallTool(port, fetch, () => true, undefined, Date.now, reads);
  return { recall, fetch, reads, cite, db };
}

it("requires a new read for an omitted original after Codex delivery confirms the batch", async () => {
  const { recall, fetch, reads, cite } = setup();
  const deliveries = new CodexReadDeliveries();
  const id = "lookup";
  const attempt = deliveries.begin(id, tool);
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  const result = await recall.invoke(request, {
    ...turn,
    ...attempt.hooks,
    citationPublication: publication,
  });
  expect(publication.check?.()).toBeUndefined();
  const packet = attempt.serialize(result, undefined);
  if (packet.result.kind !== "document.batch") throw Error("Missing documents");
  const kept = packet.result.items.flatMap((item) =>
    item.kind === "document" ? [item.ref.documentId] : [],
  );
  const omitted = packet.result.items.flatMap((item) =>
    item.kind === "error" && item.retryDocumentId ? [item.retryDocumentId] : [],
  );
  expect(kept.length).toBeGreaterThan(0);
  expect(omitted.length).toBeGreaterThan(0);
  expect([...kept, ...omitted]).toHaveLength(8);
  expect(reads.snapshot(turn)).toEqual([]);
  deliveries.acknowledge(id, {
    tool,
    success: false,
    status: "failed",
    contentItems: [{ type: "inputText", text: packet.text }],
  });
  deliveries.advance(true);
  expect(reads.snapshot(turn).map((r) => r.documentId)).toEqual(kept);
  const retry = omitted.at(-1)!;
  expect(reads.requiresRead(turn, retry)).toBe(true);
  expect(await cite(retry)).toMatchObject({ kind: "error", code: "citation_read_required" });
  expect(
    priorRecallIds([
      { role: "assistant", parts: [{ kind: "tool_use", toolCallId: id, tool, args: request }] },
      { role: "user", parts: [{ kind: "tool_result", toolCallId: id, result: packet.result }] },
    ]).has(retry),
  ).toBe(true);
  await fetch.invoke({ documents: [{ documentId: retry, maxContentChars: 160 }] }, turn);
  expect(await cite(retry)).toMatchObject({ kind: "annotate.recorded", documentId: retry, quote });
});

it.each([40, 550, 7500])(
  "a host with only a %d-character budget never grants a read for a retry or cut",
  async (maxCharacters) => {
    const { recall, reads, cite } = setup();
    const result = await recall.invoke(request, {
      ...turn,
      structuredReadDelivery: { maxCharacters, stage: () => undefined },
    });
    const {
      result: delivered,
      text,
      shrink,
    } = fitToolResultForModel(result, maxCharacters, { toolName: tool });
    expect(text.length).toBeLessThanOrEqual(maxCharacters);
    expect(shrink).toBeDefined();
    if (delivered.kind !== "document.batch") throw Error("Missing documents");
    const granted = shrink?.cut
      ? []
      : delivered.items.flatMap((item) => (item.kind === "document" ? [item.ref.documentId] : []));
    expect(
      reads
        .snapshot(turn)
        .map((r) => r.documentId)
        .sort(),
    ).toEqual(granted.sort());
    for (const item of delivered.items) {
      if (item.kind === "error" && item.retryDocumentId) {
        expect(reads.requiresRead(turn, item.retryDocumentId)).toBe(true);
        expect(await cite(item.retryDocumentId)).toMatchObject({ code: "citation_read_required" });
      }
    }
  },
);

it("withdraws a retry id and the other bodies if its source changes before publication", async () => {
  const { recall, reads, db } = setup();
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  const budget = 7500;
  const result = await recall.invoke(request, {
    ...turn,
    citationPublication: publication,
    structuredReadDelivery: { maxCharacters: budget, stage: () => undefined },
  });
  const { result: delivered } = fitToolResultForModel(result, budget, { toolName: tool });
  if (delivered.kind !== "document.batch") throw Error("Missing documents");
  const last = delivered.items.at(-1);
  if (last?.kind !== "error" || !last.retryDocumentId) throw Error("Missing recovery id");
  db.prepare("UPDATE documents SET content='Gone.',content_hash='v2' WHERE id=?").run(
    last.retryDocumentId,
  );
  expect(publication.check?.()).toMatchObject({ kind: "error", code: "recall_unavailable" });
  expect(reads.snapshot(turn)).toEqual([]);
});
