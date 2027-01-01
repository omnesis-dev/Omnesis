// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Read one known topic. Grading sees the source key only after the real
 * owner tool has returned its serialized response. */
import { z } from "zod";
import { CitationReads, buildBuiltinTools, fitToolResultForModel } from "@omnesis/agent";
import { CodexReadDeliveries } from "@omnesis/agent/src/codex-app-server-reads.js";
import { createLogger } from "@omnesis/core";
import { KNOWLEDGE_SOURCE_ID } from "@omnesis/gateway/src/brain/knowledge/source-meta.js";
import { createGatewayDocumentPort } from "@omnesis/gateway/src/agent/ports.js";
import { adaptInteractiveKnowledgeReads } from "@omnesis/gateway/src/agent/interactive-knowledge-read.js";
import { resolveBrainSettings } from "@omnesis/gateway/src/brain/config.js";
import { KnowledgeService } from "@omnesis/gateway/src/brain/knowledge/service.js";
import { buildKnowledgeTools } from "@omnesis/gateway/src/brain/knowledge/tools.js";
import { directKnowledgeGate } from "@omnesis/gateway/src/brain/knowledge/writer.js";
import { isolate } from "../gateway.mjs";
import { publishLibrary, type Library } from "../pockets/library.mjs";
import { seasons, almanac, winter, solstice } from "./seasons.mjs";
import type { Collection } from "./cases.mjs";

const view = z.object({
  items: z
    .array(
      z.object({
        document: z.object({
          id: z.string(),
          knowledgeContext: z.object({
            answerPolicy: z.object({ mode: z.string() }),
            verifiedSupport: z.array(z.object({ ref: z.string() })),
            nodeId: z.string(),
            provenance: z.object({
              items: z.array(z.object({ documentId: z.string(), claimId: z.string() })),
            }),
          }),
        }),
      }),
    )
    .length(1),
});
export function reader(db: Library["gatewayDb"], now: number, capped: boolean, pack = true) {
  const port = createGatewayDocumentPort(db);
  const service = new KnowledgeService({
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => now,
    log: createLogger("eval:originals"),
  });
  const tools = buildKnowledgeTools(service, { runId: "originals" });
  return async (id: string, question: string) => {
    const citationReads = new CitationReads();
    const reads = buildBuiltinTools({
      citationReads,
      ports: {
        document: port,
        search: {
          search: () => Promise.reject(Error("Unexpected search")),
        },
      },
    });
    const adapter = adaptInteractiveKnowledgeReads(tools, reads, true, port.knowledgePageRef).find(
      (t) => t.name === "knowledge_fetch",
    );
    if (!adapter) throw Error("No owner read tool");
    const before = performance.now();
    const delivery = new CodexReadDeliveries();
    const call = delivery.begin("read", "knowledge_fetch");
    const timeZone = capped ? "Europe/Paris" : undefined;
    const commits: Array<() => void> = [];
    const context = {
      sessionId: "originals",
      messageId: "read",
      abortSignal: new AbortController().signal,
      timeZone,
      structuredReadDelivery: capped && pack ? call.hooks.structuredReadDelivery : undefined,
      deliverDocumentRead: capped
        ? call.hooks.deliverDocumentRead
        : (_id: string, commit: () => void, index?: number) => {
            if (index !== 0) throw Error("Unexpected document index");
            commits.push(commit);
          },
    };
    const result = await adapter.invoke({ id, question }, context);
    const { text, shrink } = fitToolResultForModel(result, capped ? 12000 : Infinity, {
      timeZone,
      toolName: "knowledge_fetch",
    });
    const ms = performance.now() - before;
    if (citationReads.snapshot(context).length) throw Error("Premature receipt");
    if (capped) {
      const sent = call.serialize(result, timeZone, context.abortSignal);
      if (sent.text !== text) throw Error("Different Codex delivery");
      delivery.acknowledge("read", {
        tool: "knowledge_fetch",
        success: true,
        status: "completed",
        contentItems: [{ type: "inputText", text: sent.text }],
      });
      if (citationReads.snapshot(context).length) throw Error("Premature confirmation");
      delivery.advance(true);
    } else {
      if (commits.length !== 1) throw Error("Missing receipt");
      commits[0]!();
    }
    const cost = { bytes: Buffer.byteLength(text), ms, cut: shrink?.cut === true };
    if (cost.cut) {
      if (citationReads.snapshot(context).length) throw Error("Cut page granted a read");
      return { ...cost, text, items: [], proved: [] };
    }
    const doc = view.parse(JSON.parse(text)).items[0]!.document;
    const data = doc.knowledgeContext;
    if (data.nodeId !== id) throw Error("Unexpected page");
    const receipts = citationReads.snapshot(context);
    if (receipts.length !== 1 || receipts[0]!.documentId !== doc.id || !receipts[0]!.full)
      throw Error("Wrong page receipt");
    const verified = new Set(data.verifiedSupport.map((s) => s.ref));
    const refs = citationReads.focusedReferences(context)?.(doc.id) ?? [];
    if (
      data.answerPolicy.mode === "verified_support"
        ? refs.length !== verified.size || refs.some((ref) => !verified.has(ref))
        : refs.length > 0
    )
      throw Error("Mismatch between authority and delivered statements");
    const items = data.provenance.items;
    const proved =
      data.answerPolicy.mode === "verified_support"
        ? items.filter((p) => verified.has("wiki:" + id + "#claim:" + p.claimId))
        : [];
    return { ...cost, text, items, proved };
  };
}

export function coverage(
  items: { claimId: string; documentId: string }[],
  page: Collection["edition"]["pages"][number],
  proof: { doc: string }[],
) {
  const documents = new Set<string>();
  for (const pointer of items) {
    const claim = page.claims.find((c) => c.id === pointer.claimId);
    if (!claim || claim.doc !== pointer.documentId) throw Error("Wrong original behind the claim");
    documents.add(pointer.documentId);
  }
  const docs = [...documents];
  const ranks = proof.map((p) => docs.indexOf(p.doc) + 1);
  if (ranks.length > 2 || new Set(proof.map((p) => p.doc)).size !== ranks.length)
    throw Error("Invalid proof");
  const first = ranks.includes(1);
  const complete = ranks.length > 0 && !ranks.includes(0);
  return {
    docs,
    first,
    topThree: complete && Math.max(...ranks) <= 3,
    complete,
    necessary: ranks.filter(Boolean).length,
    other: docs.filter((doc) => !proof.some((p) => p.doc === doc)).length,
  };
}

/** The mirror upsert stamps the host clock. Give the disposable mirror
 * the study's clock before reading, so its write never comes from the
 * future. Each pair still shares the real gateway-assigned page ID. */
export async function openSnapshot(now: number, collection: Collection) {
  const source = await publishLibrary(collection.rows, collection.edition, true, now);
  try {
    const db = source.gatewayDb;
    if (!db.memory) throw Error("Expected a disposable library");
    db.prepare("UPDATE documents SET updated_at=? WHERE source_id=?").run(
      new Date(now).toISOString(),
      KNOWLEDGE_SOURCE_ID,
    );
    return source;
  } catch (error) {
    source.close();
    throw error;
  }
}

export async function collect(now: number, collection: Collection, capped = false) {
  const source = await openSnapshot(now, collection);
  try {
    const read = reader(source.gatewayDb, now, capped);
    const results = [];
    for (const request of collection.requests) {
      const { items, proved, bytes, ms, cut } = await read(request.page, request.q);
      const page = collection.edition.pages.find((p) => p.id === request.page);
      if (!page) throw Error("Unknown page");
      results.push({
        id: request.id,
        kind: request.kind,
        bytes,
        ms,
        cut,
        proofComplete: coverage(proved, page, request.proof).complete,
        ...coverage(items, page, request.proof),
      });
    }
    return results;
  } finally {
    source.close();
  }
}

if (import.meta.main) {
  const bank = process.argv[2];
  const capped = process.argv[3] === "--capped";
  if (
    process.argv.length !== (capped ? 4 : 3) ||
    (bank !== "seasons" && bank !== "almanac" && bank !== "winter" && bank !== "solstice")
  )
    throw Error("Expected seasons, almanac, winter or solstice with optional --capped");
  const restore = isolate();
  try {
    const results = [];
    for (const { now, collection } of { seasons, almanac, winter, solstice }[bank]())
      results.push(...(await collect(now, collection, capped)));
    process.stdout.write(JSON.stringify(results) + "\n");
  } finally {
    restore();
  }
}
