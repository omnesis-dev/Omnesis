// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  CitationReads,
  createAnnotateTool,
  type ChatBackend,
  type SearchPort,
  type ToolContext,
} from "@omnesis/agent";
import { PendingDocumentReads } from "@omnesis/agent/src/pending-document-reads.js";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { ProviderId, SourceId } from "@omnesis/types";
import { originalSnapshot } from "../brain/knowledge/related-originals.js";
import { readKnowledgeSourceRevision } from "../brain/knowledge/source-revision.js";
import { recordStatements, ledgerScans, queryPlan } from "../brain/knowledge/test-utils.js";
import { OMNESIS_CHAT_SOURCE_ID } from "../sources/omnesis-chat/ids.js";
import { upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "../testing/fresh-database.js";
import { recallTool } from "./knowledge-recall.js";
import { createGatewayDocumentPort } from "./ports.js";
import { originalFence } from "./returning-store.js";
import { ReturningEvidence } from "./returning-evidence.js";
import { AgentService } from "./service.js";
import type { AgentEvent, ToolResult } from "@omnesis/core";
import type { TurnContextReads } from "./turn-context.js";

const start = Date.parse("2026-04-22T10:10:00Z");
const question = "Where do I file salt archive slides?";
const alternate = "Paper wing";
const follow = "Dune row";
const seed = "Salt archive slides use the Dune row index. Paper wing labels mark uncut slides.";
const peer = "The maple drawer takes the Dune row negatives.";
const caller = { kind: "operator" } as const;
function received(result: ToolResult) {
  if (result.kind !== "document.batch") throw Error(result.kind);
  return result.items.map((i) => (i.kind === "document" ? i.ref.documentId : "failed"));
}
afterEach(() => {
  vi.useRealTimers();
});

function fixture(original = seed, secondTitle = follow, secondBody = peer, clue = follow) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  const db = createFreshTestMemoryDatabase();
  onTestFinished(() => {
    db.close();
  });
  const add = (
    externalId: string,
    title: string,
    content: string,
    sourceId = "fiction:front",
    stream = "",
  ) => {
    const time = new Date().toISOString();
    upsertDocuments(
      db,
      [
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
      ],
      { streams: { [sourceId]: stream } },
    );
    const { id } = db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id=?")
      .get(externalId)!;
    return { documentId: id, title, sourceId, sourceType: "fiction" };
  };
  const anchor = add("anchor", "Salt archive slides", original);
  const preview = add("preview", "Salt archive", "The public archive opens after noon.");
  const tail = add("tail", "Archive", "The city stamp log is at the far end.");
  const extra = add("extra", secondTitle, secondBody, "fiction:staff");
  const rival = add(
    "rival",
    alternate,
    "Paper wing boxes belong in the painted rack.",
    "fiction:staff",
  );
  const other = (
    content = "Water the herb pots before the courtyard gates open.",
    source = "fiction:yard",
    id = "notes",
  ) => add(id, "Terrace chores", content, source);
  const link = (from: string, to: string, kind = "succeeds") =>
    db
      .prepare(
        `INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,created_at)
     VALUES(?,?,?,?,?,?)`,
      )
      .run(from, kind, to, to, to, new Date().toISOString());
  const candidates = [anchor, preview, tail];
  const port: SearchPort = {
    originalSnapshot: (ids) => originalSnapshot(db, ids),
    originalRevision: (id) => readKnowledgeSourceRevision(db, id),
    async search({ query }) {
      return {
        query,
        durationMs: 1,
        results: query === clue ? [extra] : query === alternate ? [rival] : candidates,
      };
    },
  };
  const documents = createGatewayDocumentPort(db);
  const policy = { erased: 0, allowed: true, excludedSources: [] as string[] };
  const reads: TurnContextReads = {
    ownerClock: Date.now,
    contextErasureGeneration: () => policy.erased,
    ownerOrientation: {
      originalFence: originalFence(db),
      dataVersion: () => 1,
      settings: () => ({ excludedSources: policy.excludedSources, rootMaxChars: 1600 }),
      read: async () => "",
    },
  };
  const citations = new CitationReads();
  const cache = new ReturningEvidence();
  const fetch = createFetchManyTool({ port: documents, citationReads: citations });
  const annotate = createAnnotateTool({
    port: documents,
    citationReads: citations,
    checkOwnerQuotes: () => true,
  });
  let n = 0;
  const turn = (text = question, callerId = "owner") => {
    const ctx: ToolContext = {
      sessionId: "room" + ++n,
      messageId: "ask" + n,
      caller,
      requireCitationRead: true,
    };
    const memory = cache.begin({
      callerId,
      text,
      reads,
      documents,
      citations,
      timeZone: "UTC",
      allowed: () => policy.allowed,
    });
    const tool = recallTool(
      port,
      fetch,
      () => policy.allowed,
      undefined,
      Date.now,
      citations,
      () => memory?.recall,
    );
    const call = (q = question, opts: Partial<ToolContext> = {}, alreadyRead?: string[]) =>
      tool.invoke({ question: q, limit: 3, alreadyRead }, { ...ctx, ...opts });
    const end = async (second = extra, ok = true) => {
      for (const ref of [anchor, second]) {
        const quote = (await documents.fetch(ref.documentId))!.document as { content: string };
        const proof = await annotate.invoke(
          { documentId: ref.documentId, quote: quote.content },
          ctx,
        );
        if (proof.kind !== "annotate.recorded") throw Error(proof.kind);
        memory!.observe({
          type: "agent.citation",
          payload: {
            ...ctx,
            toolCallId: "cite",
            documentId: ref.documentId,
            ref: proof.ref,
            quote: proof.quote,
          },
        });
      }
      memory!.observe({
        type: "agent.message.end",
        payload: { ...ctx, stopReason: ok ? "end_turn" : "canceled" },
      });
      citations.forgetTurn(ctx);
    };
    return { call, ctx, end, memory };
  };
  vi.setSystemTime(start + 1000);
  const plain = candidates.map((r) => r.documentId),
    learnt = [plain[0]!, plain[1]!, extra.documentId];
  const teach = async (ok = true) => {
    const a = turn();
    expect(received(await a.call())).toEqual(plain);
    expect(received(await a.call(clue))).toEqual([extra.documentId]);
    await a.end(extra, ok);
    vi.setSystemTime(start + 2000);
  };
  return {
    db,
    add,
    link,
    fetch,
    other,
    port,
    documents,
    citations,
    policy,
    reads,
    cache,
    turn,
    plain,
    learnt,
    teach,
    anchor,
    extra,
    rival,
    candidates,
  };
}

it("keeps the new search and exchanges one tail hit only after a two-read recovery", async () => {
  const f = fixture();
  expect(received(await f.turn().call())).toEqual(f.plain);
  await f.teach();
  expect(f.turn().memory?.prepare).toBeDefined();
  f.other();
  const next = f.turn();
  // New material still blocks automatic reopening, even after an independent append.
  expect(next.memory?.prepare).toBeUndefined();
  const calls = vi.spyOn(f.port, "search");
  const trace = recordStatements(f.db);
  expect(received(await next.call())).toEqual(f.learnt);
  trace.stop();
  // The sole range operation is capped before inspecting a single body.
  expect(ledgerScans(f.db, trace.statements)).toEqual([]);
  const plans = [...trace.statements].flatMap(([sql, params]) =>
    /idx_documents_updated_at_id|idx_document_links_(source|target)\b/u.test(sql)
      ? queryPlan(f.db, sql, params)
      : [],
  );
  expect(plans).toEqual(
    expect.arrayContaining([
      expect.stringContaining("USING COVERING INDEX idx_documents_updated_at_id"),
      expect.stringContaining("USING COVERING INDEX idx_document_links_source "),
      expect.stringContaining("USING COVERING INDEX idx_document_links_target "),
    ]),
  );
  expect(calls).toHaveBeenCalledTimes(1);
  expect(f.citations.deliveredSourceRevision(next.ctx, f.extra.documentId, "whole")).toBeTruthy();
  expect(f.citations.deliveredSourceRevision(next.ctx, f.plain[2]!, "whole")).toBeFalsy();
  for (const term of [question, follow, seed, peer, "maple", "owner"])
    expect(JSON.stringify(f.cache)).not.toContain(term);
});

it.each([
  "caller",
  "question",
  "query",
  "age",
  "erase",
  "scope",
  "clear",
  "cancelled",
  "partial",
  "competing pair",
  "changed search",
  "withdrawn",
  "revision",
  "unreadable append",
  "challenge via companion",
  "unspecified correction",
  "same source",
  "sibling stream",
  "editing an existing note",
  "too many arrivals",
  "large append",
  "new ranking",
] as const)("keeps the fresh selection with %s", async (reason) => {
  const f = fixture();
  if (reason === "partial") {
    const a = f.turn();
    // The controller can retain a batch result while discarding its staged
    // reads. Seeing the same two originals subsequently cannot teach it.
    await a.call(question, { deliverDocumentRead: () => {} });
    await a.call(follow);
    await a.call();
    await a.end();
  } else {
    await f.teach(reason !== "cancelled");
  }
  if (reason === "competing pair") {
    const a = f.turn();
    await a.call();
    await a.call(alternate);
    await a.end(f.rival);
  }
  if (reason === "challenge via companion") f.other("Dune row cartons go upstairs to the loft.");
  else if (reason === "same source") f.other(undefined, "fiction:staff");
  else if (reason === "sibling stream") {
    f.add("side", "Food", "Sweet pears ripen on the orchard bench.", "fiction:staff", "sibling");
    expect(
      f.db
        .prepare("SELECT DISTINCT stream_id FROM documents WHERE source_id=? ORDER BY 1")
        .pluck()
        .all(f.extra.sourceId),
    ).toEqual(["", "sibling"]);
  } else if (reason === "unspecified correction")
    f.other("Replacement instructions in the yellow folder supersede the undated note.");
  else if (reason === "large append") f.other("spare ".repeat(450));
  else if (reason === "too many arrivals")
    for (let i = 0; i < 9; i++) f.other(undefined, undefined, "many-" + i);
  else if (reason === "editing an existing note") {
    f.other();
    vi.setSystemTime(start + 3000);
    f.other("Pigeons emptied the feeder before dawn.");
  } else f.other();
  if (reason === "erase") f.policy.erased++;
  if (reason === "scope") f.policy.excludedSources.push("fiction:yard");
  if (reason === "clear") f.cache.clear();
  if (reason === "age") vi.setSystemTime(start + 7 * 3600000);
  if (reason === "changed search") f.add("tail", "Archive", "Returns are due back next month.");
  if (reason === "revision")
    f.add("extra", follow, "Ask for the new rack at checkout.", "fiction:staff");
  if (reason === "withdrawn" || reason === "unreadable append") {
    f.db
      .prepare(
        `INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
    SELECT provider_id,source_id,external_id,stream_id,? FROM documents WHERE id=?`,
      )
      .run(Date.now(), reason === "withdrawn" ? f.extra.documentId : f.other().documentId);
  }
  if (reason === "new ranking") f.candidates[2] = f.rival;
  const repeat = f.turn(
    reason === "question" ? question + " Last month?" : question,
    reason === "caller" ? "another" : "owner",
  );
  const detail = reason === "query" ? question + " filing" : question;
  expect(received(await repeat.call(detail))).toEqual(f.candidates.map((r) => r.documentId));
});

it.each([
  "withdrawn",
  "cleared",
  "competed",
  "expired",
  "new material",
  "turn ended",
  "new link",
] as const)("withdraws learned choices before a held result is released (%s)", async (why) => {
  const f = fixture();
  await f.teach();
  const fresh = f.other();
  const next = f.turn();
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  expect(received(await next.call(question, { citationPublication: publication }))).toEqual(
    f.learnt,
  );
  expect(f.citations.snapshot(next.ctx)).toEqual([]);
  if (why === "turn ended")
    next.memory?.observe({
      type: "agent.message.end",
      payload: { ...next.ctx, stopReason: "canceled" },
    });
  if (why === "new link") f.link(fresh.documentId, f.extra.documentId);
  if (why === "withdrawn") f.policy.erased++;
  if (why === "cleared") f.cache.clear();
  if (why === "expired") vi.setSystemTime(start + 7 * 3600000);
  if (why === "new material")
    f.other("Ask the courier for an alternative location.", "fiction:later", "later");
  if (why === "competed") {
    const rival = f.turn();
    await rival.call();
    await rival.call(alternate);
    await rival.end(f.rival);
  }
  expect(publication.check!()).toMatchObject({ kind: "error" });
  expect(f.citations.snapshot(next.ctx)).toEqual([]);
});

it("learns across owner sessions through the installed tool and the citation stream", async () => {
  const f = fixture();
  const batches: string[][] = [];
  const notes: unknown[] = [];
  const answers: ToolResult[] = [];
  const plan = [
    { tool: "knowledge_recall", args: { question, limit: 3 } },
    { tool: "knowledge_recall", args: { question: follow, limit: 3, alreadyRead: f.plain } },
    {
      tool: "annotate_many",
      args: {
        annotations: [
          { documentId: f.anchor.documentId, quote: seed },
          { documentId: f.extra.documentId, quote: peer },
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
      let i = 0;
      for (const { tool, args } of batches.length === 0 ? plan : plan.slice(0, 1)) {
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
    ...f.reads,
    backendFactory: () => backend,
    systemPrompt: "test",
    labEnabled: (id) => id === "brain",
    ports: { document: f.documents, search: f.port },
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
    await ask("device:owner");
    expect(batches).toEqual([f.plain, [f.extra.documentId]]);
    expect(answers).toMatchObject([
      {
        kind: "annotate.batch",
        items: [{ kind: "annotate.recorded" }, { kind: "annotate.recorded" }],
      },
    ]);
    expect(notes).toMatchObject([
      { documentId: f.anchor.documentId },
      { documentId: f.extra.documentId },
    ]);
    vi.setSystemTime(start + 5000);
    f.other();
    await ask("device:other");
    await ask("device:owner");
    expect(batches.slice(2)).toEqual([f.plain, f.learnt]);
  } finally {
    await service.dispose();
  }
});
it.each([
  ["absent first clue", "Salt archive slides are numbered.", follow, peer],
  ["partial first clue", "Salt archive slides go in the Dune rowboat.", follow, peer],
  ["astral word suffix", "Salt archive slides go in the Dune row𐐀.", follow, peer],
  ["absent second clue", seed, "Brush index", "The maple drawer takes the new order."],
  ["partial second clue", seed, "Coaching", "Dune rowing lessons start soon."],
])(
  "refuses even a sole pair of genuine quotes with %s",
  async (_kind, original, title, content) => {
    const f = fixture(original, title, content);
    await f.teach();
    expect(f.turn().memory?.prepare).toBeUndefined();
    f.other();
    expect(received(await f.turn().call())).toEqual(f.plain);
  },
);

it.each(["anchor", "extra"] as const)(
  "a structural link in either direction vetoes reuse for %s",
  async (key) => {
    const f = fixture();
    await f.teach();
    const arrival = f.other();
    for (const [from, to] of [
      [arrival, f[key]],
      [f[key], arrival],
    ] as const) {
      f.link(from.documentId, to.documentId);
      expect(received(await f.turn().call())).toEqual(f.plain);
      f.db.prepare("DELETE FROM document_links WHERE source_doc_id=?").run(from.documentId);
    }
    expect(received(await f.turn().call())).toEqual(f.learnt);
  },
);

it("rejects a large arrival before reading its ingest time or materializing the original", async () => {
  const f = fixture();
  await f.teach();
  const large = f.other("orchard ".repeat(65536));
  const trace = recordStatements(f.db);
  expect(received(await f.turn().call())).toEqual(f.plain);
  trace.stop();
  for (const [sql, params] of trace.statements) {
    expect(sql).not.toContain("ingested_at inserted");
    if (params.includes(large.documentId)) expect(sql).toContain("octet_length(content)");
  }
});

it.each(["confirmed", "discarded", "replaced", "no anchor", "unconfirmed earlier"] as const)(
  "learns guided follow-ups only from confirmed provider documents (%s)",
  async (scenario) => {
    const f = fixture();
    const t = f.turn();
    const deliver = async (q: string, alreadyRead?: string[]) => {
      const pending = new PendingDocumentReads();
      const publication: NonNullable<ToolContext["citationPublication"]> = {};
      const result = await t.call(
        q,
        { citationPublication: publication, deliverDocumentRead: pending.stage(0) },
        alreadyRead,
      );
      expect(publication.check!()).toBeUndefined();
      const drop = q === follow && scenario === "replaced";
      pending.select(drop ? [] : [{ result }]);
      pending.confirm(q === follow ? scenario !== "discarded" : scenario !== "unconfirmed earlier");
      return received(result);
    };
    const direct = async (documentId: string) => {
      expect(f.citations.deliveredSourceRevision(t.ctx, documentId, "whole")).toBeFalsy();
      const result = await f.fetch.invoke({ documents: [{ documentId }] }, t.ctx);
      expect(received(result)).toEqual([documentId]);
      expect(f.citations.deliveredSourceRevision(t.ctx, documentId, "whole")).toBeTruthy();
    };
    expect(await deliver(question)).toEqual(f.plain);
    if (scenario === "unconfirmed earlier") await direct(f.anchor.documentId);
    expect(await deliver(follow, scenario === "no anchor" ? f.plain.slice(1) : f.plain)).toEqual([
      f.extra.documentId,
    ]);
    // A later explicit fetch licenses a quote, but cannot retroactively
    // turn a lost follow-up into a successful recovery.
    if (scenario === "discarded" || scenario === "replaced") await direct(f.extra.documentId);
    await t.end();
    vi.setSystemTime(start + 2000);
    if (scenario !== "confirmed") expect(f.turn().memory?.prepare).toBeUndefined();
    f.other();
    expect(received(await f.turn().call())).toEqual(scenario === "confirmed" ? f.learnt : f.plain);
    expect(received(await f.turn().call(question, {}, ["untrusted"]))).toEqual(f.plain);
  },
);
it("a repeated phrase already in the owner's question is insufficient as a new clue", async () => {
  const f = fixture();
  const text = question + " Dune row?";
  const prior = f.turn(text);
  await prior.call();
  await prior.call(follow);
  await prior.end();
  expect(f.turn(text).memory?.prepare).toBeUndefined();
  vi.setSystemTime(start + 2000);
  f.other();
  expect(received(await f.turn(text).call())).toEqual(f.plain);
});

it("requires the initial witness to connect the question to the clue", async () => {
  const text = "Where are the charcoal prints kept?";
  const f = fixture(seed, follow, "Dune row holds charcoal prints.");
  const initial = f.turn(text);
  expect(received(await initial.call())).toEqual(f.plain);
  await initial.call(follow);
  await initial.end();
  expect(f.turn(text).memory?.prepare).toBeUndefined();
  vi.setSystemTime(start + 2000);
  f.other();
  expect(received(await f.turn(text).call())).toEqual(f.plain);
});

// A short phrase must remain visible even when the cue index drops
// each individual word. Unrelated material alone still permits the hit.
it.each(
  ["red box", "AX5-009", "霞草園"].flatMap((clue) => [
    { clue, label: "tea tin" },
    { clue, label: clue },
  ]),
)("protects a shared short clue $clue against $label", async ({ clue, label }) => {
  const f = fixture(
    "Salt archive slides belong to " + clue + ".",
    clue,
    "Use the maple drawer for negatives.",
    clue,
  );
  await f.teach();
  f.other(label + " labels rest beside violet cloth behind studio lights.");
  expect(received(await f.turn().call())).toEqual(label === clue ? f.plain : f.learnt);
});

it.each(["anchor", "extra"] as const)(
  "tracks both directions of old graph changes on %s",
  async (key) => {
    const f = fixture();
    await f.teach();
    for (const [from, to, kind] of [
      [f.rival, f[key], "succeeds"],
      [f[key], f.rival, "references"],
      [f.rival, f[key], "cited"],
    ] as const) {
      f.link(from.documentId, to.documentId, kind);
      expect(f.turn().memory?.prepare).toBeUndefined();
      expect(received(await f.turn().call())).toEqual(f.plain);
      f.db.prepare("DELETE FROM document_links WHERE source_doc_id=?").run(from.documentId);
    }
    f.other();
    expect(received(await f.turn().call())).toEqual(f.learnt);
    f.link(f.rival.documentId, f[key].documentId, "part-of-thread");
    expect(received(await f.turn().call())).toEqual(f.plain);
  },
);

it("tracks retargeting an existing edge while ignoring the agent's own quotations", async () => {
  const f = fixture();
  f.link(f.extra.documentId, f.rival.documentId, "references");
  await f.teach();
  f.link(f.rival.documentId, f.plain[1]!, "references");
  const chat = f.add("chat", "Reply", "Originals referenced here.", OMNESIS_CHAT_SOURCE_ID);
  f.link(chat.documentId, f.extra.documentId, "cited");
  expect(received(await f.turn().call())).toEqual(f.learnt);
  const hold: NonNullable<ToolContext["citationPublication"]> = {};
  const t = f.turn();
  expect(received(await t.call(question, { citationPublication: hold }))).toEqual(f.learnt);
  f.db
    .prepare("UPDATE document_links SET target_doc_id=? WHERE source_doc_id=?")
    .run(f.plain[2], f.extra.documentId);
  expect(hold.check!()).toMatchObject({ kind: "error" });
  expect(f.citations.snapshot(t.ctx)).toEqual([]);
  expect(received(await f.turn().call())).toEqual(f.plain);
});

it("declines an incomplete view of a dense neighborhood", async () => {
  const f = fixture();
  await f.teach();
  for (let i = 0; i < 17; i++) {
    const chat = f.add("chat" + i, "Note", "A cited passage.", OMNESIS_CHAT_SOURCE_ID);
    f.link(chat.documentId, f.extra.documentId, "cited");
  }
  expect(received(await f.turn().call())).toEqual(f.plain);
});

it.each(["unchanged", "independent", "discarded", "cancelled"] as const)(
  "keeps a recovered pair across a further arrival without extending expiry (%s)",
  async (kind) => {
    const f = fixture();
    await f.teach();
    if (kind !== "unchanged") f.other();
    const hour = 3600000;
    vi.setSystemTime(start + 2 * hour);
    const second = f.turn();
    const drop = kind === "discarded";
    expect(
      received(await second.call(question, drop ? { deliverDocumentRead: () => {} } : {})),
    ).toEqual(f.learnt);
    if (drop) {
      await f.fetch.invoke(
        { documents: [f.anchor, f.extra].map(({ documentId }) => ({ documentId })) },
        second.ctx,
      );
    }
    await second.end(f.extra, kind !== "cancelled");
    vi.setSystemTime(start + 3 * hour);
    // A fresh batch in the same independent source can only qualify
    // when the cited repeat moved the confirmed inventory forward.
    f.other("Grapes arrive packed in wooden crates.", "fiction:yard", "next");
    vi.setSystemTime(start + 4 * hour);
    const third = f.turn();
    const accepted = kind === "unchanged" || kind === "independent";
    expect(received(await third.call())).toEqual(accepted ? f.learnt : f.plain);
    if (!accepted) return;
    await third.end();
    vi.setSystemTime(start + 6 * hour + 999);
    expect(received(await f.turn().call())).toEqual(f.learnt);
    vi.setSystemTime(start + 6 * hour + 1000);
    expect(f.turn().memory?.prepare).toBeUndefined();
    expect(received(await f.turn().call())).toEqual(f.plain);
  },
);

it("does not treat a large generated transcript as an outside correction", async () => {
  const f = fixture();
  await f.teach();
  const chat = f.add(
    "chat",
    "Saved reply",
    "Filing discussion ".repeat(4096),
    OMNESIS_CHAT_SOURCE_ID,
  );
  f.link(chat.documentId, f.extra.documentId, "cited");
  f.other();
  expect(received(await f.turn().call())).toEqual(f.learnt);
});

it("relearns a revised source from fresh quotes, without reviving the old route", async () => {
  const f = fixture();
  await f.teach();
  vi.setSystemTime(start + 3600000);
  f.add("extra", follow, "The Dune row negatives now go on shelf six.", "fiction:staff");
  vi.setSystemTime(start + 3601000);
  const fresh = f.turn();
  expect(received(await fresh.call())).toEqual(f.plain);
  await fresh.call(follow);
  await fresh.end();
  vi.setSystemTime(start + 6 * 3600000 + 1001);
  expect(received(await f.turn().call())).toEqual(f.learnt);
});

it("quoting the same pair on another question neither transfers nor destroys a lesson", async () => {
  const f = fixture();
  await f.teach();
  const text = "How should I store the salt archive negatives?";
  const other = f.turn(text);
  await f.fetch.invoke(
    { documents: [f.extra, f.anchor].map(({ documentId }) => ({ documentId })) },
    other.ctx,
  );
  await other.end();
  f.other();
  expect(received(await f.turn(text).call())).toEqual(f.plain);
  expect(received(await f.turn().call())).toEqual(f.learnt);
});

it("keeps conflicting evidence when another question cites the same alternative", async () => {
  const f = fixture();
  await f.teach();
  for (const text of [question, "How should I store the salt archive negatives?"]) {
    const answer = f.turn(text);
    await f.fetch.invoke(
      { documents: [f.anchor, f.rival].map(({ documentId }) => ({ documentId })) },
      answer.ctx,
    );
    await answer.end(f.rival);
    expect(received(await f.turn().call())).toEqual(f.plain);
    expect(f.turn().memory?.prepare).toBeUndefined();
  }
  f.other();
  expect(received(await f.turn().call())).toEqual(f.plain);
});

it("finds a standalone clue after a partial match in evidence", async () => {
  const f = fixture("Salt archive slides use Dune rowboat and Dune row.");
  await f.teach();
  expect(received(await f.turn().call())).toEqual(f.learnt);
});

it("vetoes a clue after a partial match in the owner's question", async () => {
  const text = "Where do I file salt archive slides for Dune rowboat and Dune row?";
  const f = fixture();
  const explicit = f.turn(text);
  await explicit.call();
  await explicit.call(follow);
  await explicit.end();
  f.other();
  expect(received(await f.turn(text).call())).toEqual(f.plain);
});

it("a superseding edge also prevents ordinary reopening of a directly cited pair", async () => {
  const f = fixture();
  const t = f.turn();
  await f.fetch.invoke(
    { documents: [f.anchor, f.extra].map(({ documentId }) => ({ documentId })) },
    t.ctx,
  );
  await t.end();
  expect(f.turn().memory?.prepare).toBeDefined();
  f.link(f.rival.documentId, f.extra.documentId);
  expect(f.turn().memory?.prepare).toBeUndefined();
});

it("bounds the two-way graph sample and uses indexed seeks", async () => {
  const f = fixture();
  const trace = recordStatements(f.db);
  await f.teach();
  trace.stop();
  const plan = [...trace.statements].flatMap(([sql, params]) =>
    sql.includes("document_links") && sql.includes("LIMIT 17") ? queryPlan(f.db, sql, params) : [],
  );
  expect(plan).toEqual(
    expect.arrayContaining([
      expect.stringContaining("USING COVERING INDEX idx_document_links_source "),
      expect.stringContaining("USING COVERING INDEX idx_document_links_target "),
    ]),
  );
  expect(plan.some((detail) => detail.startsWith("SCAN "))).toBe(false);
});

it("bounds link addresses before materializing a related document id", async () => {
  const f = fixture();
  f.link(f.extra.documentId, f.rival.documentId, "references");
  await f.teach();
  expect(received(await f.turn().call())).toEqual(f.learnt);
  f.db
    .prepare("UPDATE document_links SET raw_target=? WHERE source_doc_id=?")
    .run("label ".repeat(2048), f.extra.documentId);
  expect(f.turn().memory?.prepare).toBeUndefined();
  expect(received(await f.turn().call())).toEqual(f.plain);
});
