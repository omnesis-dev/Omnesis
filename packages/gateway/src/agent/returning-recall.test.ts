// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  dispatchContext,
  type ChatBackend,
  type SearchPort,
  type ToolContext,
} from "@omnesis/agent";
import { PendingDocumentReads } from "@omnesis/agent/src/pending-document-reads.js";
import { ProviderId, SourceId } from "@omnesis/types";
import { originalSnapshot } from "../brain/knowledge/related-originals.js";
import { readKnowledgeSourceRevision } from "../brain/knowledge/source-revision.js";
import { upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "../testing/fresh-database.js";
import { createGatewayDocumentPort } from "./ports.js";
import { originalFence } from "./returning-store.js";
import { AgentService } from "./service.js";
import type { AgentEvent, ToolResult } from "@omnesis/core";

const start = Date.parse("2026-04-22T10:10:00Z");
const question = "Where do I file salt archive slides?";
const follow = "Dune row";
const seed = "Salt archive slides use the Dune row index. Paper wing labels mark uncut slides.";
const peer = "The maple drawer takes the Dune row negatives.";
const caller = { kind: "operator" } as const;
function received(result: ToolResult) {
  if (result.kind !== "document.batch") throw Error(result.kind);
  return result.items.map((i) => (i.kind === "document" ? i.ref.documentId : "failed"));
}

it("reopens confirmed citations only for their owner and leaves fresh search results intact", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  const db = createFreshTestMemoryDatabase();
  onTestFinished(() => {
    vi.useRealTimers();
    db.close();
  });
  const add = (externalId: string, title: string, content: string, sourceId = "fiction:front") => {
    const time = new Date().toISOString();
    upsertDocuments(db, [
      {
        externalId,
        providerId: ProviderId("fiction"),
        sourceId: SourceId(sourceId),
        title,
        content,
        contentHash: createHash("sha256").update(content).digest("hex"),
        metadata: { documentType: "file" },
        sourceCreatedAt: time,
        sourceUpdatedAt: time,
      },
    ]);
    const { id } = db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id=?")
      .get(externalId)!;
    return { documentId: id, title, sourceId, sourceType: "fiction" };
  };
  const anchor = add("anchor", "Salt archive slides", seed);
  const preview = add("preview", "Salt archive", "The public archive opens after noon.");
  const tail = add("tail", "Archive", "The city stamp log is at the far end.");
  const extra = add("extra", follow, peer, "fiction:staff");
  const candidates = [anchor, preview, tail];
  const port: SearchPort = {
    originalSnapshot: (ids) => originalSnapshot(db, ids),
    originalRevision: (id) => readKnowledgeSourceRevision(db, id),
    async search({ query }) {
      return {
        query,
        durationMs: 1,
        results: query === follow ? [extra] : candidates,
      };
    },
  };
  const plain = candidates.map((r) => r.documentId);
  const openings: (string | undefined)[] = [];
  const batches: string[][] = [];
  const notes: unknown[] = [];
  const answers: ToolResult[] = [];
  const searches: ToolResult[] = [];
  const plan = [
    { tool: "knowledge_recall", args: { question, limit: 3 } },
    { tool: "knowledge_recall", args: { question: follow, limit: 3, alreadyRead: plain } },
    {
      tool: "search_many",
      args: { queries: [{ query: "salt archive slides" }, { query: follow }] },
    },
    {
      tool: "annotate_many",
      args: {
        annotations: [
          { documentId: anchor.documentId, quote: seed },
          { documentId: extra.documentId, quote: peer },
        ],
      },
    },
  ];
  let completed = Promise.withResolvers<void>();
  const backend: ChatBackend = {
    name: "scripted",
    model: "fixture",
    supportsSourcePassages: true,
    async *runTurn(input): AsyncIterable<AgentEvent> {
      const frame = { sessionId: input.sessionId, messageId: input.messageId };
      yield { type: "agent.message.start", payload: { ...frame, role: "assistant" } };
      const packet = input[dispatchContext]?.sourcePassages?.();
      openings.push(packet?.section);
      packet?.confirm();
      let i = 0;
      // The returning owner's OPEN packet replaces the two recall calls.
      // A fresh search still runs before citing those same originals.
      const steps = batches.length === 0 ? plan : packet ? plan.slice(2) : plan.slice(0, 1);
      for (const { tool, args } of steps) {
        const toolCallId = "call-" + i++;
        const handle = input.tools.find((item) => item.name === tool)!;
        yield { type: "agent.tool.start", payload: { ...frame, toolCallId, tool, args } };
        const publication: NonNullable<ToolContext["citationPublication"]> = {};
        const pending = new PendingDocumentReads();
        const result = await handle.invoke(args, {
          ...frame,
          caller: input.caller,
          citationPublication: publication,
          deliverDocumentRead: pending.stage(0),
        });
        const released = publication.check?.() ?? result;
        pending.select([{ result: released }]);
        pending.confirm(true);
        if (released.kind === "document.batch") batches.push(received(released));
        else if (released.kind === "search.batch") searches.push(released);
        else answers.push(released);
        yield {
          type: "agent.tool.result",
          payload: { ...frame, toolCallId, result: released, durationMs: 1 },
        };
      }
      yield { type: "agent.message.end", payload: { ...frame, stopReason: "end_turn" } };
    },
  };
  const service = new AgentService({
    ownerClock: Date.now,
    contextErasureGeneration: () => 0,
    ownerOrientation: {
      originalFence: originalFence(db),
      dataVersion: () => 1,
      settings: () => ({ excludedSources: [], rootMaxChars: 1600 }),
      read: async () => "",
    },
    backendFactory: () => backend,
    systemPrompt: "test",
    labEnabled: (id) => id === "brain",
    ports: { document: createGatewayDocumentPort(db), search: port },
    broadcastEvent: (event) => {
      if (event.type === "agent.citation") notes.push(event.payload);
      if (event.type === "agent.message.end") completed.resolve();
    },
  });
  const ask = async (id: string) => {
    completed = Promise.withResolvers<void>();
    const { sessionId } = await service.createSession(id, { caller, timeZone: "UTC" });
    service.sendMessage(id, sessionId, question, { caller });
    await completed.promise;
  };
  try {
    vi.setSystemTime(start + 1000);
    await ask("device:owner");
    expect(batches).toEqual([plain, [extra.documentId]]);
    expect(answers).toMatchObject([
      {
        kind: "annotate.batch",
        items: [{ kind: "annotate.recorded" }, { kind: "annotate.recorded" }],
      },
    ]);
    expect(notes).toMatchObject([
      { documentId: anchor.documentId },
      { documentId: extra.documentId },
    ]);
    await ask("device:other");
    expect(openings).toEqual([undefined, undefined]);
    await ask("device:owner");
    expect(openings[2]).toContain(seed);
    expect(openings[2]).toContain(peer);
    const checked = {
      kind: "search.batch",
      items: [
        { kind: "search.results", results: candidates },
        { kind: "search.results", results: [extra] },
      ],
    };
    expect(searches).toMatchObject([checked, checked]);
    expect(notes.slice(2)).toMatchObject([
      { documentId: anchor.documentId },
      { documentId: extra.documentId },
    ]);
    vi.setSystemTime(start + 5000);
    add(
      "notes",
      "Terrace chores",
      "Water the herb pots before the courtyard gates open.",
      "fiction:yard",
    );
    await ask("device:owner");
    expect(openings[3]).toBeUndefined();
    expect(batches.slice(2)).toEqual([plain, plain]);
  } finally {
    await service.dispose();
  }
});
