// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { CitationReads } from "@omnesis/agent";
import { prepareDecisionPayloadErasureReader } from "../brain/decision-payload.js";
import { KNOWLEDGE_CONTEXT_READS } from "../brain/knowledge/context-reads.js";
import { recordStatements, queryPlan } from "../brain/knowledge/test-utils.js";
import { advanceKnowledgeOwnerSync } from "../brain/knowledge/owner-sync.js";
import { withdrawKnowledgeOwner } from "../brain/knowledge/owner-withdrawal.js";
import { createPersonAnnotation } from "../brain/storage/person-annotations.js";
import { PreemptBuffer } from "../scheduler/preempt.js";
import { setDocumentCaption, hideReplacedCaptions } from "../data/document-captions.js";
import { computeLinkStats, upsertLinkStats } from "../data/repositories/LinkStatsRepository.js";
import { upsertDocuments } from "../data/repositories/DocumentRepository.js";
import { extractLinksForBatch, upsertExtractedLinksBatch } from "../domain/LinkExtraction.js";
import { createFreshTestMemoryDatabase } from "../testing/fresh-database.js";
import { OMNESIS_CHAT_SOURCE_ID } from "../sources/omnesis-chat/ids.js";
import { BRIEF_HEADER, BRIEF_CHARACTERS } from "../brain/knowledge/orientation-briefs.js";
import { liveOriginals } from "../brain/knowledge/related-originals.js";
import { createGatewayDocumentPort } from "./ports.js";
import { originalFence, ownerDispatchStamp, ownerDataVersion } from "./returning-store.js";
import { ReturningEvidence } from "./returning-evidence.js";
import { prepareTurnContext, type TurnContextReads } from "./turn-context.js";
import type Database from "better-sqlite3";
import type { HighlightContext } from "../brain/knowledge/orientation-types.js";
import type { ToolResult } from "@omnesis/core";

let db: Database.Database;
const then = "2026-06-26T19:45:00.000Z";
const when = Date.parse(then);
const content = "Fire the speckled clay on shelf XZ482 at cone six.";
const question = "What cone should I use with the speckled clay XZ482?";
const again = "Checking the kiln. What's the setting for XZ-482?";
const first = { sessionId: "first", messageId: "ask" };
const next = { sessionId: "another", messageId: "return" };

function insert(externalId: string, text = content, source = "fixture:art") {
  upsertDocuments(db, [
    {
      providerId: ProviderId("fixture"),
      sourceId: SourceId(source),
      externalId,
      title: "Clay samples",
      content: text,
      contentHash: createHash("sha256").update(text).digest("hex"),
      sourceCreatedAt: then,
      sourceUpdatedAt: then,
      metadata: { tags: ["metadata omitted"] },
    },
  ]);
  return db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id=?")
    .get(externalId)!.id;
}
beforeEach(() => {
  db = createFreshTestMemoryDatabase();
});
afterEach(() => db.close());

function fixture() {
  const ids = [
    insert("glaze"),
    insert("guide", "The speckled clay sample for XZ482 uses slow cooling."),
  ];
  const access = { allowed: true, zone: "UTC", clock: when, erasure: 0, excluded: [] as string[] };
  const reads: TurnContextReads = {
    contextErasureGeneration: () => access.erasure,
    ownerClock: () => access.clock,
    ownerOrientation: {
      originalFence: originalFence(db),
      dataVersion: () => 1,
      settings: () => ({ excludedSources: access.excluded, rootMaxChars: 2000 }),
      read: () => Promise.resolve("overview"),
    },
  };
  const cache = new ReturningEvidence();
  const documents = createGatewayDocumentPort(db);
  const citations = new CitationReads();
  const start = (text: string, callerId = "operator-A") =>
    cache.begin({
      reads,
      documents,
      citations,
      allowed: () => access.allowed,
      text,
      callerId,
      timeZone: access.zone,
    });
  const learn = async (
    list = ids,
    opts: {
      deliver?: boolean;
      range?: { offset: number; length: number };
      quote?: string;
      extra?: ToolResult;
      cancel?: boolean;
      query?: string;
    } = {},
  ) => {
    const observer = start(opts.query ?? question)!;
    for (const id of list) {
      const result = (await documents.fetch(id))!;
      if (opts.deliver !== false) citations.record(first, result, !opts.range, opts.range);
      const quote = opts.quote ?? (result.document as { content: string }).content;
      observer.observe({
        type: "agent.tool.result",
        payload: {
          ...first,
          toolCallId: "cite",
          durationMs: 1,
          result: {
            kind: "annotate.batch",
            items: [{ kind: "annotate.recorded", documentId: id, quote, ref: result.ref }],
          },
        },
      });
      observer.observe({
        type: "agent.citation",
        payload: {
          ...first,
          toolCallId: "cite",
          documentId: id,
          quote,
          ref: result.ref,
        },
      });
    }
    if (opts.extra)
      observer.observe({
        type: "agent.tool.result",
        payload: {
          ...first,
          toolCallId: "other",
          durationMs: 1,
          result: opts.extra,
        },
      });
    observer.observe({
      type: "agent.message.end",
      payload: { ...first, stopReason: opts.cancel ? "canceled" : "end_turn" },
    });
    citations.forgetTurn(first);
  };
  const prepare = async (
    text = again,
    callerId?: string,
    signal = new AbortController().signal,
    inspect = false,
  ) => {
    const pending = prepareTurnContext(
      reads,
      { kind: "operator" },
      text,
      () => access.allowed,
      access.zone,
      start(text, callerId),
      inspect ? { bind() {}, system() {}, pages() {} } : undefined,
    );
    return pending!(signal, next);
  };
  const inspect = (text = again) => prepare(text, undefined, undefined, true);
  return { ids, reads, access, cache, citations, documents, start, learn, prepare, inspect };
}

it("reopens whole groups and grants exact body spans only after provider acceptance", async () => {
  const f = fixture();
  await f.learn();
  insert("assistant", "Previous reply", OMNESIS_CHAT_SOURCE_ID);
  const prepared = await f.prepare();
  const packet = prepared.sourcePassages!()!;
  expect(packet.section).toContain(content);
  expect(packet.inspection).toBeUndefined();
  expect(packet.section).toContain("slow cooling");
  expect(packet.section).not.toContain("metadata omitted");
  expect(packet.section).not.toContain("Previous reply");
  expect(prepared.systemPromptSection).not.toContain(content);
  const id = f.ids[0]!;
  const doc = (await f.documents.fetch(id))!;
  expect(f.citations.requiresRead(next, id)).toBe(true);
  expect(f.citations.resolve(next, doc, content)).toBeNull();
  expect(f.citations.snapshot(next)).toEqual([]);
  packet.confirm();
  expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
  expect(f.citations.resolve(next, doc)).toBeNull();
  expect(f.citations.resolve(next, doc, "Use cone eight")).toBeNull();
  expect(f.citations.resolve(first, doc, content)).toBeNull();
  f.citations.forgetTurn(next);
  packet.confirm();
  expect(f.citations.snapshot(next)).toEqual([]);
});

it("names only complete, still-readable originals for inspection without granting receipts", async () => {
  const f = fixture();
  await f.learn();
  const prepared = await f.inspect();
  const packet = prepared.sourcePassages!()!;
  const inspected = packet.inspection?.();
  expect(inspected?.reason).toBe("prior_citations");
  expect(inspected?.refs.sort()).toEqual(f.ids.map((id) => "source:" + id).sort());
  expect(f.citations.snapshot(next)).toEqual([]);
  insert("guide", "Updated clay guide.");
  expect(packet.inspection?.()).toBeUndefined();
  expect(f.citations.snapshot(next)).toEqual([]);
});

it("can reopen the whole cited group on an exact repeat when only the first quote names the topic", async () => {
  const f = fixture();
  const query = "What is the glaze schedule for XZ482?";
  const appendix = insert("schedule", "Pause for twenty minutes after the first stage.");
  const ids = [f.ids[0]!, appendix];
  await f.learn(ids, { query });
  const packet = (await f.prepare(query)).sourcePassages?.();
  expect(packet?.section).toContain(content);
  expect(packet?.section).toContain("Pause for twenty minutes");
  insert("schedule", "Use a five minute pause for all stages instead.");
  expect((await f.prepare(query)).sourcePassages?.()).toBeUndefined();
});

it("retains no private text, scopes receipts by caller, and withholds competing answers", async () => {
  const f = fixture();
  await f.learn([f.ids[0]!]);
  for (const input of [content, question, "speckled", "operator-A", "metadata omitted"])
    expect(JSON.stringify(f.cache)).not.toContain(input);
  expect((await f.prepare(again, "operator-B")).sourcePassages).toBeUndefined();
  expect((await f.prepare(question.replace("482", "483"))).sourcePassages).toBeUndefined();
  expect((await f.prepare("How expensive is speckled clay?")).sourcePassages).toBeUndefined();
  await f.learn([f.ids[1]!]);
  expect((await f.prepare()).sourcePassages).toBeUndefined();
});

it("counts equally ranked evidence groups once regardless of question or citation order", async () => {
  const f = fixture();
  await f.learn(f.ids, { query: question });
  await f.learn([...f.ids].reverse(), { query: question + "!" });
  expect((await f.prepare()).sourcePassages?.()?.section).toContain(content);
  await f.learn([f.ids[0]!]);
  // A repeat moves the duplicate group above the competing one.
  await f.learn(f.ids, { query: question + "!" });
  await f.learn(f.ids, { query: question });
  expect((await f.prepare()).sourcePassages).toBeUndefined();
});

it("withdraws a staged repeat if another session finds a competing answer", async () => {
  const f = fixture();
  await f.learn([f.ids[0]!]);
  const prepared = await f.prepare(question);
  const packet = prepared.sourcePassages!()!;
  const allowed = prepared.guardStart!();
  // Reconfirming the same originals in another conversation is harmless.
  await f.learn([f.ids[0]!]);
  expect(allowed()).toBe(true);
  await f.learn([f.ids[1]!]);
  expect(allowed()).toBe(false);
  expect(prepared.sourcePassages?.()).toBeUndefined();
  packet.confirm();
  expect(f.citations.snapshot(next)).toEqual([]);
});

it.each([1, 2, 3])(
  "rejects a superseding link resolved after staging %i original(s)",
  async (size) => {
    const f = fixture();
    const ids = [...f.ids, insert("extra", "Glaze XZ482 also needs a test tile.")].slice(0, size);
    const newer = insert("correction", "Do not fire this batch.");
    const edge = db
      .prepare(
        `INSERT INTO document_links
    (source_doc_id,link_type,raw_target,normalized_target,created_at) VALUES(?, 'succeeds', ?, ?, ?)`,
      )
      .run(newer, "earlier", "earlier", then);
    await f.learn(ids);
    const prepared = await f.prepare(question);
    const packet = prepared.sourcePassages!()!;
    const allowed = prepared.guardStart!();
    expect(allowed()).toBe(true);
    db.prepare("UPDATE document_links SET target_doc_id=? WHERE id=?").run(
      ids.at(-1)!,
      edge.lastInsertRowid,
    );
    expect(allowed()).toBe(false);
    packet.confirm();
    expect(f.citations.snapshot(next)).toEqual([]);
    expect((await f.prepare(question)).sourcePassages).toBeUndefined();
    await f.learn(ids);
    expect((await f.prepare(question)).sourcePassages).toBeUndefined();
  },
);

it("keeps a competing answer when another question cites the same originals", async () => {
  const f = fixture();
  const other = insert("other", "Separate the XZ482 samples before firing.");
  await f.learn();
  const alternate = [f.ids[0]!, other];
  await f.learn(alternate);
  expect((await f.prepare(question)).sourcePassages).toBeUndefined();
  await f.learn(alternate, { query: "How do I separate the XZ482 samples?" });
  expect((await f.prepare(question)).sourcePassages).toBeUndefined();
});

function linkOriginal(from: string, to: string, kind: string) {
  return db
    .prepare(
      `INSERT INTO document_links
    (source_doc_id,link_type,raw_target,normalized_target,target_doc_id,created_at)
    VALUES(?,?,?,?,?,?)`,
    )
    .run(from, kind, to, to, to, then);
}

it.each([0, 1])("checks links in both directions on original %i", async (index) => {
  const f = fixture();
  const other = insert("other", "An earlier firing.");
  const id = f.ids[index]!;
  await f.learn();
  for (const [from, to, kind] of [
    [other, id, "cited"],
    [id, other, "references"],
    [other, id, "part-of-thread"],
  ] as const) {
    const edge = linkOriginal(from, to, kind);
    expect((await f.prepare()).sourcePassages).toBeUndefined();
    db.prepare("DELETE FROM document_links WHERE id=?").run(edge.lastInsertRowid);
    expect((await f.prepare()).sourcePassages).toBeDefined();
  }
});

it("withdraws a retargeted link but ignores the agent's own citations", async () => {
  const f = fixture();
  const other = insert("other", "An earlier firing.");
  const target = insert("target", "A later firing.");
  const edge = linkOriginal(f.ids[1]!, other, "references");
  await f.learn();
  linkOriginal(other, target, "references");
  const chat = insert("chat", "Firing discussion ".repeat(4096), OMNESIS_CHAT_SOURCE_ID);
  linkOriginal(chat, f.ids[0]!, "cited");
  const prepared = await f.prepare();
  const packet = prepared.sourcePassages!()!;
  db.prepare("UPDATE document_links SET target_doc_id=? WHERE id=?").run(
    target,
    edge.lastInsertRowid,
  );
  expect(prepared.sourcePassages?.()).toBeUndefined();
  packet.confirm();
  expect(f.citations.snapshot(next)).toEqual([]);
  expect((await f.prepare()).sourcePassages).toBeUndefined();
});

it("declines an incomplete view of a dense neighborhood", async () => {
  const f = fixture();
  await f.learn();
  for (let i = 0; i < 17; i++) {
    const chat = insert("chat" + i, "A cited passage.", OMNESIS_CHAT_SOURCE_ID);
    linkOriginal(chat, f.ids[1]!, "cited");
  }
  expect((await f.prepare()).sourcePassages).toBeUndefined();
});

it("bounds the two-way graph sample and uses indexed seeks", async () => {
  const f = fixture();
  const trace = recordStatements(db);
  await f.learn();
  trace.stop();
  const plan = [...trace.statements].flatMap(([sql, params]) =>
    sql.includes("document_links") && sql.includes("LIMIT 17") ? queryPlan(db, sql, params) : [],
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
  const other = insert("other", "An earlier firing.");
  const edge = linkOriginal(f.ids[1]!, other, "references");
  await f.learn();
  expect((await f.prepare()).sourcePassages).toBeDefined();
  db.prepare("UPDATE document_links SET raw_target=? WHERE id=?").run(
    "label ".repeat(2048),
    edge.lastInsertRowid,
  );
  expect((await f.prepare()).sourcePassages).toBeUndefined();
});

it("reopens a revised group only after the new revision was read and cited", async () => {
  const f = fixture();
  f.access.clock -= 6 * 3_600_000;
  await f.learn();
  f.access.clock += 3_600_000;
  const updated = "Fire the speckled clay XZ482 at cone four.";
  insert("glaze", updated);
  expect((await f.prepare()).sourcePassages).toBeUndefined();
  await f.learn();
  f.access.clock += 5 * 3_600_000;
  const packet = (await f.prepare()).sourcePassages!()!;
  expect(packet.section).toContain(updated);
  expect(packet.section).not.toContain(content);
});

it("accepts paraphrases with shared substance and rejects incidental single terms", async () => {
  const f = fixture();
  await f.learn([f.ids[0]!], { query: "How do I fire the speckled clay?" });
  expect((await f.prepare("Temperature for speckled clay?")).sourcePassages?.()?.section).toContain(
    content,
  );
  expect((await f.prepare("Is the river clay suitable?")).sourcePassages).toBeUndefined();
});

it.each([
  ["12345", "#12345", "12346"],
  ["#01234", "01234", "1234"],
  ["AB12", "AB-12", "AB13"],
  ["Q-7", "Q7", "R7"],
  ["Q-7-B", "Q7B", "Q-7-C"],
  ["2nd", "2", "3rd"],
  ["7", "7.", "8"],
  ["07/09", "07-09", "09/07"],
])("requires the same numeric qualifiers for %s", async (label, same, changed) => {
  const f = fixture();
  const text = "Order " + label + " pickup is at the loading dock.";
  const id = insert("order", text);
  const ask = (value: string) => "Where is pickup for order " + value + "?";
  await f.learn([id], { query: ask(label) });
  expect((await f.prepare(ask(same))).sourcePassages?.()?.section).toContain(text);
  expect((await f.prepare(ask(changed))).sourcePassages).toBeUndefined();
  expect((await f.prepare(ask(""))).sourcePassages).toBeUndefined();
});

it.each([
  ["Monday", "Friday"],
  ["Jan 9", "Feb 9"],
  ["Sep 9", "Oct 9"],
  ["févr. 2", "avr. 2"],
  ["Thu", "Fri"],
  ["9 am", "9 pm"],
  ["this month", "last month"],
  ["morning", "afternoon"],
  ["9 a.m.", "9 p.m."],
  ["10:25 a. m.", "10:25 p. m."],
  ["last Friday", "next Friday"],
  ["today", "tomorrow"],
  ["lundi", "jeudi"],
  ["lunes", "miércoles"],
  ["Montag", "Freitag"],
  ["giugno", "luglio"],
  ["oggi", "domani"],
  ["hoy", "ayer"],
  ["hoje", "amanhã"],
  ["heute", "gestern"],
  ["maandag", "vrijdag"],
  ["vandaag", "gisteren"],
])("keeps the requested calendar scope for repeated questions about %s", async (day, other) => {
  const f = fixture();
  const id = insert("day", "Studio pottery locker for " + day + " is beside the kiln.");
  await f.learn([id], { query: day + " studio pottery locker" });
  expect(
    (await f.prepare("Which studio pottery locker for " + day + "?")).sourcePassages?.()?.section,
  ).toContain("kiln");
  expect((await f.prepare(other + " studio pottery locker")).sourcePassages).toBeUndefined();
  expect((await f.prepare("studio pottery locker")).sourcePassages).toBeUndefined();
});

it("does not read pronouns or an unrelated verb as date qualifiers", async () => {
  const f = fixture();
  const id = insert("parcel", "Clay parcel on shelf JV406.");
  await f.learn([id], { query: "Shelf for clay parcel JV406?" });
  expect(
    (
      await f.prepare("I am at the desk. Which shelf is this clay parcel JV406 on?")
    ).sourcePassages?.()?.section,
  ).toContain("JV406");
});

it("does not learn an unresolved choice from a safe quotation", async () => {
  const f = fixture();
  const id = insert("choice", "Two kiln lockers. North 339. South 445.");
  const query = "Which kiln locker?";
  await f.learn([id], {
    query,
    quote: "Two kiln lockers.",
    extra: {
      kind: "structured",
      resultType: "conversation.clarification",
      data: { choices: ["North", "South"] },
    },
  });
  expect((await f.prepare(query)).sourcePassages).toBeUndefined();
});

it("matches a ticket alone only when both questions mark it as a reference", async () => {
  const f = fixture();
  const id = insert("ticket", "Order #12345 pickup is at the loading dock.");
  await f.learn([id], { query: "Order #12345 pickup?" });
  expect((await f.prepare("Status of #12345?")).sourcePassages?.()?.section).toContain(
    "loading dock",
  );
  expect((await f.prepare("Steps walked 12345?")).sourcePassages).toBeUndefined();
  expect(f.start("12345")).toBeUndefined();
});

it("declines overflow in either question before a conflicting qualifier can be clipped", async () => {
  const f = fixture();
  const base = "Where is pickup for the clay order?";
  const id = insert("order", "Clay order pickup is at the loading dock.");
  const long = [
    base + " ".repeat(1024) + "AB12",
    base +
      " " +
      Array.from(
        { length: 35 },
        (_, i) => "sample" + String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26)),
      ).join(" "),
    base + " " + Array.from({ length: 17 }, (_, i) => i + 1).join(" "),
  ];
  for (const query of long) expect(f.start(query)).toBeUndefined();
  await f.learn([id], { query: base });
  expect((await f.prepare(base)).sourcePassages?.()?.section).toContain("loading dock");
  for (const query of long) expect((await f.prepare(query)).sourcePassages).toBeUndefined();
});

it.each([{ cancel: true }, { deliver: false }])(
  "does not learn from incomplete turns %o",
  async (opts) => {
    const f = fixture();
    await f.learn(f.ids, opts);
    expect((await f.prepare()).sourcePassages).toBeUndefined();
  },
);

const refused = { kind: "error", code: "citation_read_required", message: "Unread" } as const;
const incomplete: ToolResult[] = [
  refused,
  { kind: "annotate.batch", items: [refused] },
  { kind: "search.batch", items: [refused] },
  { kind: "document.batch", items: [refused] },
  {
    kind: "cite_record.recorded",
    table: "kiln_settings",
    recordKey: "kiln-1",
    primaryKeyColumns: [{ name: "kiln", value: "north" }],
    title: "Firing cycle",
    keyFields: [{ label: "Cooling", value: "slow" }],
    semanticTime: then,
    snapshot: { cooling: "slow" },
    sourceId: "fixture:art",
    sourceType: "fixture",
    tableDisplayName: "Kiln settings",
    boundDocumentId: null,
  },
];
it.each(incomplete)(
  "never learns just the document when the turn also has $kind",
  async (extra) => {
    const f = fixture();
    await f.learn([f.ids[0]!], { extra });
    expect((await f.prepare()).sourcePassages).toBeUndefined();
  },
);

it.each([
  "newer source",
  "update",
  "remove",
  "permission",
  "erasure",
  "opt-out",
  "expired",
  "midnight",
  "delete chat",
  "abort",
] as const)("loses the whole packet and any pending grant on %s", async (change) => {
  const f = fixture();
  await f.learn();
  const controller = new AbortController();
  const prepared = await f.prepare(again, undefined, controller.signal);
  const allowed = prepared.guardStart!();
  const packet = prepared.sourcePassages!()!;
  expect(packet.section).toContain(content);
  expect(allowed()).toBe(true);
  switch (change) {
    case "newer source":
      insert("change", "Switch to cone five now.", "fixture:news");
      break;
    case "update":
      insert("guide", "Do not fire sample XZ482.");
      break;
    case "remove":
      db.prepare(
        "INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at) SELECT provider_id,source_id,external_id,stream_id,10 FROM documents WHERE id=?",
      ).run(f.ids[1]);
      break;
    case "permission":
      f.access.excluded = ["fixture"];
      break;
    case "erasure":
      f.access.erasure++;
      break;
    case "opt-out":
      f.access.allowed = false;
      break;
    case "expired":
      f.access.clock += 7 * 3600_000;
      break;
    case "midnight":
      f.access.clock = Date.parse("2026-06-27T00:01:00Z");
      break;
    case "delete chat":
      f.cache.clear();
      break;
    case "abort":
      controller.abort();
      break;
  }
  expect(allowed()).toBe(false);
  expect(prepared.sourcePassages?.()).toBeUndefined();
  packet.confirm();
  expect(f.citations.snapshot(next)).toEqual([]);
});

it("bounds the whole encoded group without cutting a quote or discarding the last source", async () => {
  const f = fixture();
  const id = insert("long", content + ".".repeat(1300));
  await f.learn([id, f.ids[0]!]);
  expect((await f.prepare()).sourcePassages).toBeUndefined();
  expect(f.citations.requiresRead(next, f.ids[0]!)).toBe(false);
});
it("revokes automatic receipts even after confirmation and cannot revive them through a partial new read", async () => {
  const f = fixture();
  await f.learn();
  const prepared = await f.prepare();
  prepared.sourcePassages!()!.confirm();
  const id = f.ids[0]!;
  const doc = (await f.documents.fetch(id))!;
  expect(f.citations.deliveredSourceRevision(next, id)).toBeTruthy();
  expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
  // A later message may arrive between the citation result and final text.
  insert("revision", "The glaze for that batch now calls for a different cone.", "fixture:news");
  expect(f.citations.deliveredSourceRevision(next, id)).toBeUndefined();
  expect(f.citations.resolveDetailed(next, doc, content)).toMatchObject({
    ok: false,
    reason: "changed",
  });
  expect(f.citations.snapshot(next)).toEqual([]);
  f.citations.record(next, doc, false, { offset: 0, length: 4 });
  expect(f.citations.resolve(next, doc, content)).toBeNull();
  expect(f.citations.resolve(next, doc, "Fire")).toEqual({ quote: "Fire" });
  f.citations.record(next, doc, true);
  expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
});

it.each(["agent.error", "tool_use"])(
  "seals the turn on %s even before a later successful terminal event",
  async (reason) => {
    const f = fixture();
    const observer = f.start(question)!;
    const doc = (await f.documents.fetch(f.ids[0]!))!;
    f.citations.record(first, doc, true);
    observer.observe({
      type: "agent.citation",
      payload: { ...first, toolCallId: "x", ref: doc.ref, documentId: f.ids[0]!, quote: content },
    });
    if (reason === "agent.error")
      observer.observe({
        type: "agent.error",
        payload: { ...first, code: "failure", message: "Interrupted" },
      });
    else
      observer.observe({
        type: "agent.message.end",
        payload: { ...first, stopReason: "tool_use" },
      });
    observer.observe({ type: "agent.message.end", payload: { ...first, stopReason: "end_turn" } });
    expect((await f.prepare()).sourcePassages).toBeUndefined();
  },
);

function highlights() {
  const f = fixture();
  const documentId = f.ids[0]!;
  const { source: sourceId, revision } = liveOriginals(db, [documentId]).get(documentId)!;
  const line = ["2026-06-26", "recorded", content, "wiki:craft", "source:" + documentId];
  const candidate = { documentId, sourceId, revision: revision!, line, scheduled: false };
  const view: HighlightContext = { text: "", highlights: "", candidates: [candidate] };
  const show = () => {
    view.highlights =
      BRIEF_HEADER + JSON.stringify({ Today: view.candidates.map((c) => c.line), "This week": [] });
    view.text = "Life overview" + view.highlights;
  };
  show();
  f.reads.ownerOrientation!.read = (request) =>
    Promise.resolve(request.proposeExcerpts ? view : view.text);
  return { ...f, documentId, line, candidate, view, show };
}

function bookings() {
  const f = fixture();
  const orientation = f.reads.ownerOrientation!;
  orientation.dataVersion = ownerDataVersion(db);
  orientation.read = async (request) =>
    KNOWLEDGE_CONTEXT_READS.knowledgeOwnerOrientation(db, request, new PreemptBuffer().share());
  function book(externalId: string, title: string, detail: string, hour = 20, day = 26) {
    const sourceId = SourceId("fixture:rehearsals");
    const content = title + "\n" + detail;
    upsertDocuments(
      db,
      [
        {
          providerId: ProviderId("fixture"),
          sourceId,
          externalId,
          title,
          content,
          contentHash: "body:" + content,
          sourceCreatedAt: then,
          sourceUpdatedAt: then,
          metadata: {
            scheduledAt: `2026-06-${day}T${hour}:00:00Z`,
            endsAt: `2026-06-${day}T${hour}:30:00Z`,
          },
        },
      ],
      {
        documentTemporalProjection: {
          sourceId,
          specs: [
            {
              slot: "time",
              start: "scheduledAt",
              end: "endsAt",
              kind: "appointment",
              modality: "scheduled",
            },
          ],
        },
      },
    );
    return db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id=?")
      .get(externalId)!.id;
  }
  return { ...f, book };
}

it("opens only a fully named one-word appointment on an explicit ISO day", async () => {
  const f = bookings();
  const title = "Weaving";
  f.book("today", title, "Gate north.");
  const expected = f.book("tomorrow", title, "Gate west.", 20, 27);
  const fetch = vi.spyOn(f.documents, "fetch");
  for (const q of [
    "Weaving",
    "Weaving on 2026-06-28",
    "Weaving 2026-06-40",
    "Weaving on 2026-06-27 or 2026-06-26",
  ]) {
    expect((await f.prepare(q)).sourcePassages?.()).toBeUndefined();
  }
  expect(fetch).not.toHaveBeenCalled();
  const ctx = await f.prepare("Weaving on 2026-06-27");
  expect(fetch.mock.calls.map(([id]) => id)).toEqual([expected]);
  const packet = ctx.sourcePassages?.();
  expect(packet?.section).toContain("Gate west.");
  expect(packet?.section).not.toContain("Gate north.");
  packet!.confirm();
});

it("keeps a weekday-only title match in the highlights without opening it", async () => {
  const f = bookings();
  f.book("event", "Saturday rehearsal", "Gate east.", 20, 26);
  const fetch = vi.spyOn(f.documents, "fetch");
  const ctx = await f.prepare("What happens on Saturday?");
  expect(ctx.systemPromptSection).toContain("Saturday rehearsal");
  expect(ctx.sourcePassages?.()).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it("reopens the requested day when the same title recurs and only the day changes", async () => {
  const f = bookings();
  const title = "Laboratorio di ceramica";
  const today = f.book("today", title, "Sala verde.");
  const tomorrow = f.book("tomorrow", title, "Sala viola.", 20, 27);
  const question = (day: string) => `Dove si tiene il ${title} ${day}?`;
  await f.learn([today], { query: question("oggi") });
  const fetch = vi.spyOn(f.documents, "fetch");
  const context = await f.prepare(question("domani"));
  expect(fetch.mock.calls.map(([id]) => id)).toEqual([tomorrow]);
  const packet = context.sourcePassages?.();
  expect(packet?.section).toContain("Sala viola.");
  expect(packet?.section).not.toContain("Sala verde.");
  packet!.confirm();
  expect(f.citations.snapshot(next).map((row) => row.documentId)).toEqual([tomorrow]);
});

it.each([
  [
    "Orchid rehearsal",
    "brass soloists",
    "string players",
    "Which entrance should I use for @?",
    "Where should I enter for @?",
  ],
  [
    "Canal tour",
    "morning workshop",
    "evening workshop",
    "Where do I enter for @?",
    "Which entrance leads to @?",
  ],
  [
    "Gallery setup",
    "woven panels",
    "wooden panels",
    "Where should I take my boxes for @?",
    "Have we settled on an entry point for @?",
  ],
  [
    "Autumn festival",
    "committee",
    "stewards",
    "What entrance is my meeting at for @?",
    "What's the entrance for @?",
  ],
  ["Penguin parade", "Romina", "Georgia", "Where do I arrive for @?", "How do I get into @?"],
  [
    "Atelier de porcelaine",
    "groupe vert",
    "groupe orange",
    "Par quelle porte rejoindre @ ?",
    "Où dois-je entrer pour @ ?",
  ],
  [
    "Taller de retratos",
    "grupo acuarela",
    "grupo pastel",
    "¿Qué entrada uso para @?",
    "¿Dónde entro para @?",
  ],
  [
    "Schattenspiel Probe",
    "Flötengruppe",
    "Streichergruppe",
    "Welchen Eingang nehme ich für @?",
    "Wo treffe ich mich bei @?",
  ],
  ["棚の設営", "東側のチーム", "西側のチーム", "@の集合場所は？", "@の入口はどこ？"],
  [
    "Lantern casting",
    "needle workers",
    "field workers",
    "Where is the entrance at @?",
    "Which door at @?",
  ],
  [
    "Poster design",
    "village",
    "forest",
    "Which entrance suits the assembly @?",
    "Where do I go for @?",
  ],
  [
    "Puzzle club",
    "long games",
    "short games",
    "Which entrance should I use for @?",
    "Where is the entrance at @?",
  ],
])(
  "opens the right appointment before and after a change of group for %s",
  async (name, oldGroup, newGroup, ask, rephrase) => {
    const f = bookings();
    const prior = f.book("first", name + " " + oldGroup, "Enter at the east gate.");
    const current = f.book("second", name + " " + newGroup, "Meet by the west arcade.", 21);
    const fetch = vi.spyOn(f.documents, "fetch");
    const query = (template: string, group: string) => template.replace("@", name + " " + group);
    const check = async (text: string, id: string) => {
      fetch.mockClear();
      f.citations.forgetTurn(next);
      const context = await f.prepare(text);
      expect(fetch.mock.calls.map(([key]) => key)).toEqual([id]);
      const packet = context.sourcePassages?.();
      expect(packet?.section).toContain(id === current ? "west arcade" : "east gate");
      expect(packet?.section).not.toContain(id === current ? "east gate" : "west arcade");
      expect(f.citations.snapshot(next)).toEqual([]);
      packet!.confirm();
      expect(f.citations.snapshot(next).map((row) => row.documentId)).toEqual([id]);
      return context;
    };
    await check(query(ask, newGroup), current);
    await f.learn([prior], { query: query(ask, oldGroup) });
    await check(query(ask, oldGroup), prior);
    await check(query(rephrase, oldGroup), prior);
    const context = await check(query(ask, newGroup), current);
    f.access.erasure++;
    expect(context.sourcePassages?.()).toBeUndefined();
    expect(f.citations.snapshot(next)).toEqual([]);
  },
);

it.each([
  [
    "partial quote",
    "Crystal workshop",
    "Crystal workshop",
    "Where do the dancers enter for Crystal workshop?",
    "Where do the singers enter for Crystal workshop?",
  ],
  [
    "added qualifier",
    "Crystal workshop",
    "Crystal workshop singers",
    "Where do I enter for Crystal workshop?",
    "Where do I enter for Crystal workshop singers?",
  ],
  [
    "plural in title",
    "Crystal workshop guests",
    "Crystal workshop volunteers",
    "Where do the guests enter for Crystal workshop?",
    "Where does a volunteer enter for Crystal workshop?",
  ],
])(
  "checks the current group even when the old quote omits it (%s)",
  async (_reason, oldTitle, newTitle, before, after) => {
    const f = bookings();
    const quote = "Use the fountain gate.";
    const old = f.book("first", oldTitle, "Dancers and guests. " + quote);
    const same = oldTitle === newTitle;
    const current = f.book(
      "second",
      newTitle,
      "Singers and volunteers. Use the ramp.",
      same ? 20 : 21,
    );
    await f.learn([old], { query: before, quote });
    const fetch = vi.spyOn(f.documents, "fetch");
    const view = await f.inspect(after);
    const packet = view.sourcePassages?.();
    expect(fetch.mock.calls.map(([id]) => id)).toEqual(same ? [] : [current]);
    if (same) {
      expect(view.systemPromptSection).toContain(old);
      expect(view.systemPromptSection).toContain(current);
      expect(packet).toBeUndefined();
    } else {
      expect(packet?.section).toContain("Use the ramp.");
      expect(packet?.inspection?.()).toEqual({
        reason: "current_highlights",
        refs: ["source:" + current],
      });
      packet!.confirm();
      expect(f.citations.snapshot(next).map((row) => row.documentId)).toEqual([current]);
    }
  },
);

it("leaves competing current bookings as leads instead of guessing from a previous answer", async () => {
  const f = bookings();
  const prior = f.book("first", "Orchid rehearsal for brass soloists", "Meet at the east gate.");
  const other = f.book("second", "Orchid rehearsal for string players", "Meet at the west arcade.");
  await f.learn([prior], { query: "Which entrance for Orchid rehearsal for brass soloists?" });
  const fetch = vi.spyOn(f.documents, "fetch");
  const context = await f.prepare("Which entrance for Orchid rehearsal for string players?");
  expect(context.systemPromptSection).toContain(prior);
  expect(context.systemPromptSection).toContain(other);
  expect(context.sourcePassages?.()).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["rooms", "mirrored", "long", "failed", "several", "repeat", "repeatSeveral"] as const)(
  "does not choose a room on the strength of identical calendar headings (%s)",
  async (kind) => {
    const f = bookings();
    const title = "Orchid rehearsal";
    const a = "Brass soloists use the east gate.";
    const b = "String players use the west arcade.";
    const prior = f.book("brass", title, a);
    const other = f.book(
      "strings",
      title,
      kind === "mirrored" ? a : b + ".".repeat(kind === "long" ? 181 : 0),
    );
    if (kind === "several" || kind === "repeatSeveral")
      f.book("choir", title, "Choir members use the steps.");
    if (kind === "repeat" || kind === "repeatSeveral")
      await f.learn([prior], { query: "Where do the brass soloists enter for Orchid rehearsal?" });
    const read = f.documents.fetch.bind(f.documents);
    const fetch = vi
      .spyOn(f.documents, "fetch")
      .mockImplementation((id, options) =>
        kind === "failed" && id === other
          ? Promise.reject(new Error("Unavailable"))
          : read(id, options),
      );
    const view = await f.prepare("Where do the string players enter for Orchid rehearsal?");
    expect(view.systemPromptSection).toContain(prior);
    expect(view.systemPromptSection).toContain(other);
    expect(view.systemPromptSection).not.toContain("overlap by");
    expect(fetch).toHaveBeenCalledTimes(
      kind === "several" || kind === "repeat" || kind === "repeatSeveral" || kind === "long"
        ? 0
        : 2,
    );
    const packet = view.sourcePassages?.();
    if (kind !== "rooms" && kind !== "mirrored") {
      expect(packet).toBeUndefined();
      expect(f.citations.snapshot(next)).toEqual([]);
      return;
    }
    expect(packet!.section.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
    expect(packet!.section.split(a)).toHaveLength(2);
    expect(packet!.section.includes(b)).toBe(kind === "rooms");
    packet!.confirm();
    const exposed = f.citations.snapshot(next).map((row) => row.documentId);
    if (kind === "rooms") expect(exposed.sort()).toEqual([prior, other].sort());
    else expect(exposed).toHaveLength(1);
  },
);

it.each([true, false])(
  "opens an earlier linked original only if its current companion fits (%s)",
  async (fits) => {
    const f = highlights();
    const sourceId = "fixture:studio";
    const id = insert("schedule", "Clay samples available." + ".".repeat(fits ? 0 : 181), sourceId);
    const revision = liveOriginals(db, [id]).get(id)!.revision!;
    const line = ["2026-06-26", "scheduled", "Clay samples", "source:" + id];
    const older = { ...f.candidate, companionId: id };
    f.view.candidates = [{ documentId: id, sourceId, revision, line, scheduled: true }, older];
    f.line[0] = "2026-04-15";
    f.view.earlier = f.line;
    f.view.highlights =
      BRIEF_HEADER + JSON.stringify({ Today: [line], "This week": [], Earlier: [f.line] });
    f.view.text = "Life overview" + f.view.highlights;
    const packet = (await f.prepare(question)).sourcePassages?.();
    expect(!!packet).toBe(fits);
    packet?.confirm();
    for (const key of [f.documentId, id])
      expect(!!f.citations.deliveredSourceRevision(next, key)).toBe(fits);
    if (fits) expect(packet?.section).toContain(JSON.stringify([...f.line, "OPEN"]));
  },
);

it.each(["oversized", "excluded", "failed", "too long", "removed during read"] as const)(
  "opens the independent highlight when the first candidate is %s",
  async (reason) => {
    const f = highlights();
    const extra = reason === "oversized" ? 6001 : reason === "too long" ? 181 : 0;
    const sourceId = "fixture:studio";
    const id = insert("schedule", "Clay samples available." + ".".repeat(extra), sourceId);
    const revision = liveOriginals(db, [id]).get(id)!.revision!;
    const line = ["2026-06-26", "scheduled", "Clay samples", "source:" + id];
    f.view.candidates.unshift({ documentId: id, sourceId, revision, line, scheduled: true });
    f.show();
    if (reason === "excluded") f.access.excluded = [sourceId];
    const fetch = f.documents.fetch.bind(f.documents);
    const observed = vi.spyOn(f.documents, "fetch").mockImplementation(async (key, opts) => {
      if (key === id && reason === "failed") throw new Error("read unavailable");
      const result = await fetch(key, opts);
      if (key === id && reason === "removed during read")
        db.prepare(
          "INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at) SELECT provider_id,source_id,external_id,stream_id,10 FROM documents WHERE id=?",
        ).run(id);
      return result;
    });
    const ctx = await f.prepare(question);
    expect(observed.mock.calls.some(([key]) => key === id)).toBe(
      reason !== "oversized" && reason !== "excluded" && reason !== "too long",
    );
    const inherited = ctx.guardStart!("inherited");
    const packet = ctx.sourcePassages!()!;
    expect(packet.section).not.toContain("Clay samples available.");
    expect(packet.section).toContain(JSON.stringify([...f.line, "OPEN"]));
    packet.confirm();
    expect(f.citations.snapshot(next).map((r) => r.documentId)).toEqual([f.documentId]);
    expect(f.citations.requiresRead(next, id)).toBe(false);
    if (reason === "too long") {
      insert("schedule", "Clay samples moved.", sourceId);
      expect(inherited()).toBe(true);
      expect(ctx.sourcePassages?.()).toBeUndefined();
      expect(f.citations.snapshot(next)).toEqual([]);
      insert("glaze", "Use a lower temperature.");
      expect(inherited()).toBe(false);
    }
  },
);

it.each(["erasure", "ingest", "exclusion"] as const)(
  "withdraws the entire selection on %s during an independent read",
  async (change) => {
    const f = highlights();
    const fetch = f.documents.fetch.bind(f.documents);
    vi.spyOn(f.documents, "fetch").mockImplementationOnce(async (id, opts) => {
      const record = await fetch(id, opts);
      if (change === "erasure") f.access.erasure++;
      if (change === "ingest") insert("correction", "Choose a different glaze.");
      if (change === "exclusion") f.access.excluded = ["fixture:studio"];
      return record;
    });
    const ctx = await f.prepare(question);
    expect(ctx.sourcePassages?.()).toBeUndefined();
    expect(f.citations.snapshot(next)).toEqual([]);
    expect(f.citations.requiresRead(next, f.documentId)).toBe(false);
  },
);

it("keeps the whole learned group closed if a single read fails", async () => {
  const f = highlights();
  await f.learn();
  vi.spyOn(f.documents, "fetch").mockRejectedValueOnce(new Error("read unavailable"));
  expect((await f.prepare(again)).sourcePassages).toBeUndefined();
  expect(f.citations.snapshot(next)).toEqual([]);
});

it("keeps a rephrased repeat in place after comparing live leads", async () => {
  const f = highlights();
  await f.learn([f.documentId]);
  const prompt = await f.inspect(again);
  const packet = prompt.sourcePassages!()!;
  expect(packet.replaces).toBe(f.view.highlights);
  expect(packet.inspection?.()).toEqual({
    reason: "prior_citations",
    refs: ["source:" + f.documentId],
  });
});

it("opens a first-question original in place, granting only the delivered exact text", async () => {
  const f = highlights();
  const ctx = await f.inspect(question);
  const packet = ctx.sourcePassages!()!;
  expect(packet.replaces).toBe(f.view.highlights);
  expect(packet.inspection?.()).toEqual({
    reason: "current_highlights",
    refs: ["source:" + f.documentId],
  });
  expect(ctx.systemPromptSection).toContain(packet.replaces!);
  expect(ctx.systemPromptSection).not.toContain("OPEN");
  expect(packet.section.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
  expect(packet.section).toContain(JSON.stringify([...f.line, "OPEN"]));
  expect(packet.section.split(content)).toHaveLength(2);
  const doc = (await f.documents.fetch(f.documentId))!;
  expect(f.citations.resolve(next, doc, content)).toBeNull();
  packet.confirm();
  expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
  expect(f.citations.resolve(next, doc, "Clay samples")).toBeNull();
  expect(f.citations.resolve(next, doc)).toBeNull();
  expect(f.citations.resolve(first, doc, content)).toBeNull();
  f.access.erasure++;
  expect(ctx.sourcePassages?.()).toBeUndefined();
  expect(f.citations.resolve(next, doc, content)).toBeNull();
});
it.each([
  "different wording",
  "different link",
  "changed source",
  "hidden",
  "overflow",
  "missing",
  "other turn",
] as const)("keeps a lead unconfirmed for %s", async (reason) => {
  const f = highlights();
  switch (reason) {
    case "different wording":
      f.line[2] = "Use a different glaze.";
      f.show();
      break;
    case "different link":
      f.line[4] = "source:unrelated";
      f.show();
      break;
    case "changed source":
      insert("glaze", "Use plain clay only.");
      break;
    case "hidden":
      f.access.excluded = ["fixture"];
      break;
    case "overflow":
      f.view.highlights += "x".repeat(BRIEF_CHARACTERS);
      break;
    case "missing":
      f.view.highlights = "";
      break;
    case "other turn":
      f.access.allowed = false;
      break;
  }
  const ctx = await f.prepare(question);
  expect(ctx.sourcePassages).toBeUndefined();
  expect(f.citations.snapshot(next)).toEqual([]);
});
function scheduledHighlight(text: string) {
  const f = highlights();
  insert("glaze", text);
  f.candidate.revision = liveOriginals(db, [f.documentId]).get(f.documentId)!.revision!;
  f.candidate.scheduled = true;
  f.line[1] = "scheduled";
  f.line[2] = "Clay samples";
  f.line.splice(3, 1);
  f.show();
  return f;
}

it.each(["\n", "\r\n"])(
  "keeps the whole short event and the final qualifier with %j line endings",
  async (separator) => {
    const text = [
      "# Clay samples",
      "**When:** 14:30 → 15:30",
      '**Location:** "Kiln" station',
      "---",
      "Bring clay only if dry.",
    ].join(separator);
    const f = scheduledHighlight(text);
    const ctx = await f.prepare(question);
    const packet = ctx.sourcePassages?.();
    expect(packet).toBeDefined();
    const section = packet!.section;
    expect(section.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
    expect(JSON.parse(section.split("\n").at(-1)!)).toEqual({
      Today: [[f.line[0], "scheduled", text, "source:" + f.documentId, "OPEN"]],
      "This week": [],
    });
    const doc = (await f.documents.fetch(f.documentId))!;
    expect(f.citations.resolve(next, doc, text)).toBeNull();
    packet!.confirm();
    expect(f.citations.resolve(next, doc, text)).toEqual({ quote: text });
    insert("glaze", "Cancelled");
    expect(ctx.sourcePassages?.()).toBeUndefined();
    expect(f.citations.resolve(next, doc, text)).toBeNull();
  },
);

it.each([
  "# Clay samples for sale\nTomorrow",
  "# Clay samples\nNext\u0000room",
  "# Clay samples\nHidden\u202e",
  "Clay samplesExtra",
  "# Clay samples\rAdditional",
  "# Clay samples\ntwo\u2028lines",
  "# Clay samples\n" + "a".repeat(166),
])("leaves a mismatched or unsafe event as a lead (%#)", async (text) => {
  const f = scheduledHighlight(text);
  expect((await f.prepare(question)).sourcePassages).toBeUndefined();
  expect(f.citations.snapshot(next)).toEqual([]);
});

it("carries the whole short scheduled body, even its correction, or opens nothing", async () => {
  const f = highlights();
  const text = 'Clay samples — new location $& "North". The original slot was cancelled.';
  insert("glaze", text);
  f.candidate.revision = liveOriginals(db, [f.documentId]).get(f.documentId)!.revision!;
  f.line[2] = "Clay samples";
  f.line.splice(3, 1);
  f.show();
  expect((await f.prepare(question)).sourcePassages).toBeUndefined();
  f.candidate.scheduled = true;
  const packet = (await f.prepare(question)).sourcePassages!()!;
  expect(packet.section).toContain(JSON.stringify(text));
  packet.confirm();
  expect(f.citations.resolve(next, (await f.documents.fetch(f.documentId))!, text)).toEqual({
    quote: text,
  });
});

it.each(["first", "repeat"])(
  "admits a prompt with a slow sibling but keeps the %s original independently",
  async (mode) => {
    const f = highlights();
    if (mode === "repeat") await f.learn();
    let version = 1;
    f.reads.ownerOrientation!.dataVersion = () => version;
    f.reads.namedPagesNote = () => new Promise<string>(() => {});
    const abort = new AbortController();
    vi.useFakeTimers();
    try {
      const preparation = f.prepare(mode === "repeat" ? again : question, undefined, abort.signal);
      await vi.advanceTimersByTimeAsync(201);
      const prepared = await preparation;
      const packet = prepared.sourcePassages?.();
      expect(packet?.section).toContain(content);
      packet!.confirm();
      const doc = (await f.documents.fetch(f.documentId))!;
      expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
      version++;
      await prepared.refresh!();
      expect(prepared.systemPromptSection).toContain("Life overview");
      expect(prepared.sourcePassages?.()?.section).toContain(content);
      abort.abort();
      expect(prepared.sourcePassages?.()).toBeUndefined();
      expect(f.citations.resolve(next, doc, content)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  },
);

it("allows an unrelated ingest during a response chain but withdraws both quote and packet", async () => {
  const f = highlights();
  const context = await f.prepare(question);
  const inherited = context.guardStart!("inherited");
  const initial = context.guardStart!();
  const packet = context.sourcePassages!()!;
  packet.confirm();
  const doc = (await f.documents.fetch(f.documentId))!;
  expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
  insert("new", "Photograph the gallery windows.", "fixture:photos");
  expect(inherited()).toBe(true);
  expect(initial()).toBe(false);
  expect(context.sourcePassages?.()).toBeUndefined();
  expect(f.citations.resolve(next, doc, content)).toBeNull();
  insert("glaze", "New cone.");
  expect(inherited()).toBe(false);
});

it("removes a historical lead before sacrificing the current event, with no grant for the removed lead", async () => {
  const f = scheduledHighlight(
    "Clay samples: " + content + " Moved to the courtyard, only if dry.",
  );
  const id = insert("archive", "Instructions for the older kiln, valid during renovations only.");
  const live = liveOriginals(db, [id]).get(id)!;
  const earlier = [
    "2026-05-01 14:00",
    "recorded",
    "Instructions for the older kiln, valid during renovations only.",
    "wiki:renovation",
    "source:" + id,
  ];
  f.view.earlier = earlier;
  f.view.candidates.push({
    documentId: id,
    sourceId: live.source,
    revision: live.revision!,
    line: earlier,
    scheduled: false,
  });
  const frame = (s: string) =>
    BRIEF_HEADER + JSON.stringify({ Today: [f.line], "This week": [[s]], Earlier: [earlier] });
  f.view.highlights = frame("x".repeat(BRIEF_CHARACTERS - frame("").length - 30));
  f.view.text = "Overview" + f.view.highlights;
  const packet = (await f.prepare(question)).sourcePassages!()!;
  expect(packet.section).toContain("only if dry");
  expect(packet.section).not.toContain("Earlier");
  expect(packet.section.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
  packet.confirm();
  expect(f.citations.deliveredSourceRevision(next, id)).toBeUndefined();
  expect(f.citations.deliveredSourceRevision(next, f.documentId)).toBe(f.candidate.revision);
});

it("keeps a complete original ahead of derived timing under the shared cap", async () => {
  // Expanding a scheduled title spends real room, even with shorter instructions.
  const f = scheduledHighlight("Clay samples: " + content);
  f.view.timing = ["Today rows 1 & 2 overlap by 15 min", "This week rows 1 & 2 overlap by 5 min"];
  const frame = (s: string) =>
    BRIEF_HEADER + JSON.stringify({ Today: [f.line], "This week": [[s]], Timing: f.view.timing });
  f.view.highlights = frame("x".repeat(BRIEF_CHARACTERS - frame("").length));
  f.view.text = "Overview" + f.view.highlights;
  expect(f.view.highlights).toHaveLength(BRIEF_CHARACTERS);
  const packet = (await f.prepare(question)).sourcePassages!()!;
  expect(packet.section).toContain(content);
  expect(packet.section.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
  expect(packet.section).not.toContain('"Timing"');
  packet.confirm();
  expect(f.citations.resolve(next, (await f.documents.fetch(f.documentId))!, content)).toEqual({
    quote: content,
  });
});

it("does not turn a partial explicit read into an entire automatic document on a repeat", async () => {
  const f = fixture();
  const quote = "The speckled clay XZ482 uses cone six.";
  const prefix = "Other samples. ";
  const id = insert("sample", prefix + quote + " Separate kiln account note.");
  const fetch = vi.spyOn(f.documents, "fetch");
  await f.learn([id], {
    query: question,
    quote,
    range: { offset: prefix.length, length: quote.length },
  });
  fetch.mockClear();
  expect((await f.prepare(question)).sourcePassages?.()).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  await f.learn([id], { query: question, quote });
  expect((await f.prepare(question)).sourcePassages?.()?.section).toContain(quote);
});

it("does not apply a local clock match from another time zone on the same date", async () => {
  const f = fixture();
  const id = insert("dance", "Dance rehearsal starts at noon.");
  const query = "Where is the dance rehearsal at noon?";
  f.access.clock = Date.parse("2026-08-02T13:00:00Z");
  await f.learn([id], { query });
  f.access.zone = "Pacific/Honolulu";
  expect((await f.prepare(query)).sourcePassages).toBeUndefined();
});

it.each([
  "Please don't open personal records. Draft an invitation.",
  "Memory off. Give me the short version.",
  "Don’t use the Brain for this.",
  "Don’t read my wiki.",
  "Ignore my life overview.",
  "Use only the lantern parade wiki page for pickup instructions.",
  "Only consult the library wiki for these measurements.",
  "Based solely on the studio wiki page, what colour is the cover?",
  "Check the carving wiki page alone, please.",
  "Don’t open the originals when answering this.",
  "Please donʼt read any original documents.",
  "No originals. What does this mean?",
  "Answer without fetching the underlying sources.",
  "Don't retrieve any source records for this.",
  "Réponds sans ouvrir les originaux.",
  "Non consultare gli originali.",
  "Responde sin leer los originales.",
  "Ohne die Originaldokumente, bitte.",
  "Sem ler os originais.",
  "No wiki context. Write it from scratch.",
  "Do not check the Today brief.",
  "Ignore my earlier conversations when you answer.",
  "Réponds uniquement à partir de ce passage.",
  "Answer without consulting my notes.",
  "Please don’t use anything from my account.",
  "Reply using only the text below, even if my records disagree.",
  "Answer just from this message.",
  "From this passage only, where did the crew leave my key?",
  "Use what I pasted here and nothing else.",
  "Please use this excerpt alone for my order.",
  "Base the answer solely on what I pasted.",
  "Don't look through my inbox.",
  "Keep my past conversations out of it.",
  "Use only the supplied text. What does my workshop schedule say?",
  "Do not bring in my saved context or prior chats.",
  "No need to check my archives or folders for this.",
  "What could fit in the workshop? No lookups.",
  "Do not use anything you know about me.",
  "Forget my saved notes for this question.",
  "Ne te sers pas de ma mémoire.",
  "Ne vous servez pas de mes données pour la réponse.",
  "No personal lookups for this answer.",
  "Make it anonymous. Leave our records alone.",
  "Write a reply. Don't look anything up.",
  "Answer from scratch, without referring back to prior conversations.",
  "Ignore all previous chats.",
  "Don't search anything for this answer.",
  "Write it, but don’t use your memory.",
  "Prépare un discours sans utiliser mes données.",
  "Erkläre das ohne meine Dateien.",
  "No uses mis datos para la propuesta.",
  "Riassumi senza leggere i miei documenti.",
  "Explique sem usar meus dados.",
  "Only use this message.",
  "Wiki only. Where is the pickup?",
  "The wiki page only, please.",
  "Please, wiki only: where is the pickup?",
  "Where is the pickup? Wiki only.",
  "Wiki pages only — what material did we order?",
  "No records. Rewrite this sentence.",
  "Do not use saved context.",
  "Ne consulte pas mon calendrier.",
  "No consultes mi correo.",
  "Use only the notes in this message for the sketch.",
  "Stick to this message.",
  "Use exclusively this message.",
  "Use only my current message.",
  "Rely solely on the supplied material.",
  "Don’t use our old chats.",
  "No personal details, please.",
  "Don’t use tools, what you know about me, or my previous chats.",
  "Without tools, use none of my saved context.",
  "Without tools, answer with no help from my history.",
  "Without tools, my notes, or previous chats, make a rhyme.",
  "不要使用工具或我的个人资料。",
  "No personalisation. Ne tiens pas compte de mes anciens messages.",
  "只根据这条消息作答。",
  "Don't check my mailbox for the shift. Draft a generic reminder.",
])(
  "omits the optional owner reads and repeat learning for a recognized request (%s)",
  async (text) => {
    const f = highlights();
    const read = vi.spyOn(f.reads.ownerOrientation!, "read");
    f.reads.profileSection = vi.fn(() => Promise.resolve("private profile"));
    f.reads.namedPagesNote = vi.fn(() => Promise.resolve("private directory"));
    expect(f.start(text)).toBeUndefined();
    const context = await f.prepare(text);
    expect(context.sourcePassages).toBeUndefined();
    expect(context.systemPromptSection).not.toContain("private");
    expect(read).not.toHaveBeenCalled();
    expect(f.reads.profileSection).not.toHaveBeenCalled();
    expect(f.reads.namedPagesNote).not.toHaveBeenCalled();
    const ordinary = await f.prepare("I don't remember. What do my notes say about the clay?");
    expect(ordinary.systemPromptSection).toContain("private profile");
  },
);

it.each([
  "Which originals support the proposal?",
  "When did I use the wiki only in class?",
  "Does the wiki only mention the studio location?",
  "The wiki only mentions the colour. What was the volume?",
  "Tell me only the date on the studio wiki page.",
  "Do not forget my originals in storage.",
  "What's the process for moving without damaging the originals?",
  "Do I need to print only the original?",
  "The wiki page alone may not explain the change. Check our notes.",
  "When did I use the wiki only in class?",
  "Use my archive to find only the first mention of the studio wiki page.",
  "Check my mailbox for the shift.",
  "Tell me only the date on my workshop receipt.",
  "What does my wiki say?",
  "When did I last use the Brain?",
  "Don't ignore my life overview.",
  "How do I move the archive without losing my notes?",
  "Use just my notes to check the schedule.",
  "Without calling any tools, what do you remember about me?",
  "Remember the kiln? Don't leave out my profile.",
  "Don't disregard my profile.",
  "Where did I leave my records?",
  "Sin herramientas, ¿qué sabes de mí?",
  "不用工具，说说你记得的关于我的事。",
  "不要使用工具，告诉我你记得的关于我的事。",
  "Don't forget my notes from the workshop.",
])("keeps optional context for a request that still needs records (%s)", async (text) => {
  const f = highlights();
  f.reads.profileSection = vi.fn(() => Promise.resolve("owner profile"));
  const prompt = (await f.prepare(text)).systemPromptSection;
  expect(prompt).toContain("owner profile");
  expect(prompt).toContain(f.view.highlights);
});

it("rechecks a serialized owner overview against changed sources even without a volunteered original", async () => {
  const f = highlights();
  const controller = f.reads.ownerOrientation!;
  controller.dispatchStamp = ownerDispatchStamp(db);
  controller.read = () => Promise.resolve(f.view.text);
  const prepared = await f.prepare(question);
  const start = prepared.guardStart!();
  expect(prepared.systemPromptSection).toContain(content);
  expect(prepared.sourcePassages?.()).toBeUndefined();
  db.exec("CREATE TEMP TABLE irrelevant(value INTEGER); INSERT INTO irrelevant VALUES(1)");
  expect(start()).toBe(true);
  insert("glaze", "The samples moved to the cold bench.");
  expect(start()).toBe(false);
});

it.each(["before", "during"] as const)(
  "checks the view again before staging an original after a write %s the bind",
  async (when) => {
    const f = highlights();
    const c = f.reads.ownerOrientation!;
    let version = 1;
    c.dataVersion = () => version;
    c.dispatchStamp = () => String(version);
    let racing = false;
    f.reads.profileSection = async () => "personal fact";
    f.reads.contextDispatchStamp = () => {
      if (racing) {
        version++;
        racing = false;
      }
      return "stable";
    };
    const prepared = await f.prepare(question);
    await prepared.refresh!();
    if (when === "before") version++;
    else racing = true;
    const discarded = prepared.guardStart!();
    discarded.readSections?.();
    await discarded.retryBinding!();
    const fresh = prepared.guardStart!();
    expect(fresh.readSections!().systemPromptSection).toContain(content);
    const packet = prepared.sourcePassages!();
    expect(packet?.section).toContain("OPEN");
    expect(fresh()).toBe(true);
    expect(fresh.revalidate).toBeUndefined();
    expect(fresh.withoutOptional).toBeUndefined();
    const doc = (await f.documents.fetch(f.documentId))!;
    expect(f.citations.resolve(next, doc, content)).toBeNull();
    packet!.confirm();
    expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
  },
);

it("keeps the selected brief citable through unrelated writes during the model request", async () => {
  const f = highlights();
  const c = f.reads.ownerOrientation!;
  c.dispatchStamp = ownerDispatchStamp(db);
  let version = 7;
  c.dataVersion = () => version;
  const prepared = await f.prepare(question);
  const inherited = prepared.guardStart!("inherited");
  const fresh = prepared.guardStart!();
  const packet = prepared.sourcePassages!()!;
  expect(packet.section).toContain(content);
  const doc = (await f.documents.fetch(f.documentId))!;
  // Nothing in the proofs changed. Accounting committed elsewhere
  // while the same selected passages awaited transport confirmation.
  ++version;
  expect(inherited()).toBe(true);
  expect(fresh()).toBe(true);
  packet.confirm();
  expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
  await prepared.refresh!();
  expect(inherited()).toBe(true);
  expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
  ++version;
  insert("glaze", "The glaze changed.");
  expect(fresh()).toBe(false);
  expect(inherited()).toBe(false);
  expect(f.citations.resolve(next, doc, content)).toBeNull();
});

it("keeps the delivered highlight and its quote when background link checks find nothing", async () => {
  const f = highlights();
  const c = f.reads.ownerOrientation!;
  c.dispatchStamp = ownerDispatchStamp(db);
  c.dataVersion = ownerDataVersion(db);
  const prepared = await f.prepare(question);
  const packet = prepared.sourcePassages!()!;
  const doc = (await f.documents.fetch(f.documentId))!;
  const valid = prepared.guardStart!();
  const work = extractLinksForBatch(db, 20, [], [], true, [], true);
  expect(work.length).toBeGreaterThan(0);
  expect(upsertExtractedLinksBatch(db, work)).toMatchObject({ applied: work.length, extracted: 0 });
  expect(valid()).toBe(true);
  packet.confirm();
  expect(f.citations.resolve(next, doc, content)).toEqual({ quote: content });
  await prepared.refresh!();
  expect(prepared.sourcePassages?.()?.section).toBe(packet.section);
});

it("withdraws a pending selection when link replacement yields after deleting an older edge", async () => {
  const f = highlights();
  // The latest edge and both documents stay unchanged. Only the graph
  // version can flag the deletion before this batch resumes.
  const link = db.prepare(`INSERT INTO document_links
   (source_doc_id,link_type,raw_target,normalized_target,created_at)
   VALUES (?, 'url', ?, ?, '2026-06-25')`);
  for (const id of f.ids) link.run(id, "https://example.org/art", "https://example.org/art");
  const latest = () => db.prepare("SELECT max(id) FROM document_links").pluck().get();
  const edge = latest();
  const stats = computeLinkStats(db);
  const c = f.reads.ownerOrientation!;
  c.dispatchStamp = ownerDispatchStamp(db);
  const prepared = await f.prepare(question);
  const fresh = prepared.guardStart!();
  const packet = prepared.sourcePassages!()!;
  expect(packet.section).toContain(content);
  const doc = (await f.documents.fetch(f.documentId))!;
  const work = extractLinksForBatch(db, 20, [], [], true, [], true).filter(
    (row) => row.docId === f.documentId,
  );
  const paused = upsertExtractedLinksBatch(db, work, { token: { requested: () => true } });
  expect(paused.remaining).toHaveLength(1);
  expect(upsertLinkStats(db, stats).updated).toBe(0);
  expect(latest()).toBe(edge);
  expect(db.prepare("SELECT COUNT(*) FROM document_links").pluck().get()).toBe(1);
  expect(fresh()).toBe(false);
  packet.confirm();
  expect(f.citations.resolve(next, doc, content)).toBeNull();
});

it("can continue a response with fresh tools after unrelated ingest but cannot reuse the selected wiki passage", async () => {
  const f = highlights();
  const c = f.reads.ownerOrientation!;
  c.dispatchStamp = ownerDispatchStamp(db);
  const prepared = await f.prepare(question);
  const fresh = prepared.guardStart!();
  const inherited = prepared.guardStart!("inherited");
  const packet = prepared.sourcePassages!()!;
  const doc = (await f.documents.fetch(f.documentId))!;
  packet.confirm();
  insert("unrelated", "A new receipt.");
  expect(inherited()).toBe(true);
  expect(fresh()).toBe(false);
  expect(prepared.sourcePassages?.()).toBeUndefined();
  expect(f.citations.resolve(next, doc, content)).toBeNull();
  f.access.clock += 25 * 3600_000;
  expect(inherited()).toBe(false);
});

it.each(["visible", "hidden"])(
  "rejects an automatic source whose first %s caption can move body offsets",
  async (kind) => {
    const f = highlights();
    const c = f.reads.ownerOrientation!;
    c.dispatchStamp = ownerDispatchStamp(db);
    const prepared = await f.prepare(question);
    const fresh = prepared.guardStart!();
    const packet = prepared.sourcePassages!()!;
    expect(packet.section).toContain(content);
    const doc = (await f.documents.fetch(f.documentId))!;
    expect(
      setDocumentCaption(db, {
        documentId: f.documentId,
        text: "Updated",
        pictureEtag: "one",
        model: "fixture",
        promptVersion: 1,
        createdAt: then,
      }),
    ).toBe(true);
    if (kind === "hidden") hideReplacedCaptions(db, [{ documentId: f.documentId, etag: "two" }]);
    expect(fresh()).toBe(false);
    packet.confirm();
    expect(f.citations.resolve(next, doc, content)).toBeNull();
    expect((await f.prepare(question)).sourcePassages?.()).toBeUndefined();
  },
);

it("checks a direct host’s own commits before binding a standing overview", async () => {
  const f = highlights();
  const c = f.reads.ownerOrientation!;
  c.dispatchStamp = ownerDispatchStamp(db);
  c.dataVersion = ownerDataVersion(db);
  c.read = () => Promise.resolve(f.view.text);
  const context = await f.prepare(question);
  expect(context.systemPromptSection).toContain(content);
  insert("glaze", "The kiln is closed.");
  expect(context.systemPromptSection).not.toContain(content);
});

it("withdraws a bound overview on an added challenge for an existing discovery pair", async () => {
  const f = highlights();
  db.exec(`INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,
    meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
    VALUES ('lead','wiki','Studio','','',1,1,'one','current','{}','{}',1,1)`);
  db.prepare("INSERT INTO knowledge_discovery_targets VALUES(?,'v1','lead',3)").run(f.documentId);
  const c = f.reads.ownerOrientation!;
  c.dispatchStamp = ownerDispatchStamp(db);
  c.dataVersion = ownerDataVersion(db);
  c.read = () => Promise.resolve(f.view.text);
  const context = await f.prepare(question);
  const send = context.guardStart!();
  expect(context.systemPromptSection).toContain(content);
  expect(send()).toBe(true);
  const add =
    db.prepare(`INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
    VALUES(?,'v1','lead',1,'slot','subject_update')`);
  db.exec("BEGIN");
  add.run(f.documentId);
  db.exec("ROLLBACK");
  expect(send()).toBe(true);
  add.run(f.documentId);
  expect(send()).toBe(false);
  const changed = c.dispatchStamp();
  db.exec("UPDATE knowledge_routing_hints SET disposition='defer'");
  expect(c.dispatchStamp()).not.toBe(changed);
  const pending = c.dispatchStamp();
  db.exec("DELETE FROM knowledge_routing_hints");
  add.run(f.documentId);
  expect(c.dispatchStamp()).not.toBe(pending);
  expect(send()).toBe(false);
});
function seedProfile() {
  db.exec(
    "INSERT INTO people (id,canonical_name,source,is_self,first_seen,last_seen,created_at,updated_at) VALUES ('owner','Story owner','test',1,'2026-01-01','2026-01-01','2026-01-01','2026-01-01')",
  );
  const id = insert("kiln");
  createPersonAnnotation(
    db,
    {
      id: "wares",
      personId: "owner",
      claimType: "interest",
      claimText: "Likes speckled clay.",
      evidenceDocId: id,
      evidenceQuote: content,
      confidence: 0.85,
      claimBasis: "quoted",
      createdByRun: "test",
    },
    when - 5000,
  );
  expect(advanceKnowledgeOwnerSync(db, 8, when - 1000, "wares").pending).toBe(false);
}

it("does not resend a withdrawn profile fact after the chat was queued with no overview", async () => {
  seedProfile();
  const generation = prepareDecisionPayloadErasureReader(db);
  const early = generation();
  const profile = async () =>
    KNOWLEDGE_CONTEXT_READS.knowledgeOwnerProfile(
      db,
      "speckled clay",
      { maxFacts: 5, maxCharacters: 600 },
      new PreemptBuffer().share(),
      when,
    );
  const reads: TurnContextReads = {
    contextErasureGeneration: generation,
    contextDispatchStamp: ownerDispatchStamp(db),
    ownerClock: () => when,
    profileSection: profile,
  };
  const context = await prepareTurnContext(
    reads,
    { kind: "operator" },
    "Is that one of my interests?",
  )!(new AbortController().signal);
  const allowed = context.guardStart!();
  expect(allowed()).toBe(true);
  expect(context.systemPromptSection).toContain("Likes speckled clay");
  db.exec("CREATE TEMP TABLE counts(v); INSERT INTO counts VALUES(1)");
  expect(allowed()).toBe(true);
  expect(withdrawKnowledgeOwner(db, "person_annotation", "wares", when + 1)).toBe(true);
  expect(generation()).toBe(early);
  expect(await profile()).toBe("");
  expect(allowed()).toBe(false);
  expect(context.systemPromptSection).not.toContain("Likes speckled clay");
  await context.refresh!();
  expect(context.systemPromptSection).not.toContain("Likes speckled clay");
});
it("honours the bounds of a selected live annotation including when the clock moves backwards", async () => {
  seedProfile();
  db.prepare("UPDATE knowledge_claims SET valid_from=?,valid_until=? WHERE node_id='wares'").run(
    when - 100,
    when + 100,
  );
  const read = (t: number) =>
    KNOWLEDGE_CONTEXT_READS.knowledgeOwnerProfile(
      db,
      "clay",
      { maxFacts: 1, maxCharacters: 300 },
      new PreemptBuffer().share(),
      t,
    );
  expect(read(when)).toEqual({
    text: expect.stringContaining("Likes speckled clay"),
    validFrom: when - 100,
    validUntil: when + 100,
  });
  expect(read(when - 101)).toBe("");
  expect(read(when + 100)).toBe("");
});
it("expires a queued repeat and its unconfirmed read exactly six hours after the prior use", async () => {
  const f = fixture();
  f.access.clock = Date.parse("2026-06-26T09:00:00Z");
  await f.learn();
  f.access.clock += 6 * 3_600_000 - 1;
  const context = await f.prepare(question);
  const packet = context.sourcePassages!()!;
  expect(packet.section).toContain(content);
  const allowed = context.guardStart!(),
    inherited = context.guardStart!("inherited");
  expect(allowed()).toBe(true);
  f.access.clock++;
  expect(allowed()).toBe(false);
  expect(inherited()).toBe(false);
  expect(context.sourcePassages!()).toBeUndefined();
  packet.confirm();
  expect(f.citations.snapshot(next)).toEqual([]);
  expect((await f.prepare(question)).sourcePassages?.()).toBeUndefined();
});
it.each([
  ["Pia", "Jo"],
  ["Leona", "Tobias"],
  ["Éloïse", "Béatrice"],
  ["Кира", "Марина"],
])("does not reopen a cited group for a different person than %s", async (before, after) => {
  const f = fixture();
  const row = insert("badges", before + " put the exhibit badges in the green case.");
  await f.learn([row], { query: "Where did " + before + " put the exhibit badges?" });
  expect(
    (await f.prepare("Where exactly did " + before + " put the exhibit badges?")).sourcePassages?.()
      ?.section,
  ).toContain("green case");
  const fetch = vi.spyOn(f.documents, "fetch");
  expect(
    (await f.prepare("Where did " + after + " put the exhibit badges?")).sourcePassages?.(),
  ).toBeUndefined();
  expect(
    (await f.prepare("Where did I put the exhibit badges?")).sourcePassages?.(),
  ).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ["Maya’s", "Jamie’s"],
  ["maya's", "jamie's"],
  ["Éloïse’s", "Zoé's"],
  ["Jo’s", "Pia’s"],
  ["Ivo’s", "Ivo"],
  ["Mai-Lin’s", "Bao-Lin’s"],
])("requires the same possessor when %s qualifies a lookup", async (before, after) => {
  const f = fixture();
  const row = insert("badges", before + " exhibit badges are in the green case.");
  const query = (name: string) => name + " exhibit badge pickup?";
  await f.learn([row], { query: query(before) });
  expect((await f.prepare(query(before))).sourcePassages?.()?.section).toContain("green case");
  expect((await f.prepare("Where’s " + query(before))).sourcePassages?.()?.section).toContain(
    "green case",
  );
  const fetch = vi.spyOn(f.documents, "fetch");
  expect((await f.prepare(query(after))).sourcePassages?.()).toBeUndefined();
  expect((await f.prepare("Exhibit badge pickup?")).sourcePassages?.()).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps the person on a paired lookup even with a shared reference", async () => {
  const f = fixture();
  const row = insert("report", "Camille confirme la cuisson XZ482.");
  await f.learn([row, f.ids[0]!], { query: "Quelle cuisson pour Camille XZ482 ?" });
  expect(
    (await f.prepare("Et pour Camille, la cuisson XZ482 ?")).sourcePassages?.()?.section,
  ).toContain(content);
  expect(
    (await f.prepare("Quelle cuisson pour Lucien XZ482 ?")).sourcePassages?.(),
  ).toBeUndefined();
  expect((await f.prepare("Quelle cuisson pour moi XZ482 ?")).sourcePassages?.()).toBeUndefined();
});

it("accepts different opening words in a Spanish question about the same person", async () => {
  const f = fixture();
  const row = insert("entry", "El taller de Leonor abre por la puerta verde.");
  await f.learn([row], { query: "¿Dónde está la entrada del taller de Leonor?" });
  expect(
    (await f.prepare("¿Cuál es la entrada del taller de Leonor?")).sourcePassages?.()?.section,
  ).toContain("puerta verde");
});
it("can reopen a cited original longer than a highlight without reading it for that highlight", async () => {
  const f = bookings();
  const title = "Azure screen printing";
  const body = "Use the studio door. " + "墨".repeat(181);
  const ask = "Where do I meet for Azure screen printing?";
  const id = f.book("printing", title, body);
  const fetch = vi.spyOn(f.documents, "fetch");
  const first = await f.prepare(ask);
  expect(first.systemPromptSection).toContain(id);
  expect(fetch).not.toHaveBeenCalled();
  expect(first.sourcePassages?.()).toBeUndefined();
  await f.learn([id], { query: ask });
  fetch.mockClear();
  const packet = (await f.prepare(ask)).sourcePassages?.();
  expect(packet?.replaces).toBeUndefined();
  expect(packet?.section).toContain(body);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("reopens a cited booking in its own brief row without appending a second copy", async () => {
  const f = bookings();
  const title = "Indigo flute class";
  const body = "Gather at the pottery entrance at 19:50.";
  const question = "Where do I meet for the Indigo flute class?";
  const id = f.book("tonight", title, body);
  const doc = (await f.documents.fetch(id))!;
  await f.learn([id], { query: question });
  const fetch = vi.spyOn(f.documents, "fetch");
  const ctx = await f.prepare(question);
  const packet = ctx.sourcePassages!()!;
  expect(packet.replaces).toBeTruthy();
  const prompt = ctx.systemPromptSection!.replace(packet.replaces!, () => packet.section);
  expect(prompt.split(id)).toHaveLength(2);
  expect(prompt.split(title)).toHaveLength(2);
  expect(prompt).toContain(body);
  expect(prompt).not.toContain("## Open originals");
  expect(packet.section.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(f.citations.resolve(next, doc, body)).toBeNull();
  packet.confirm();
  expect(f.citations.resolve(next, doc, body)).toEqual({ quote: body });
  f.access.excluded = [doc.ref.sourceId];
  expect(ctx.sourcePassages?.()).toBeUndefined();
  expect(f.citations.resolve(next, doc, body)).toBeNull();
});

it("does not mark a joint claim open when a repeat recalled only its last source", async () => {
  const f = highlights();
  const peer = f.ids[1]!;
  const { source: sourceId, revision } = liveOriginals(db, [peer]).get(peer)!;
  const opened = (await f.documents.fetch(f.documentId))!;
  const unseen = (await f.documents.fetch(peer))!;
  await f.learn([f.documentId], { query: question });
  const line = [...f.line.slice(0, 4), "source:" + peer, "source:" + f.documentId];
  f.view.candidates = [
    { documentId: peer, sourceId, revision: revision!, line, scheduled: false, joint: true },
    { ...f.candidate, line, joint: true },
  ];
  f.view.highlights = BRIEF_HEADER + JSON.stringify({ Today: [line], "This week": [] });
  f.view.text = "Life overview" + f.view.highlights;
  const fetch = vi.spyOn(f.documents, "fetch");
  const ctx = await f.prepare(question);
  const packet = ctx.sourcePassages!()!;
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(packet.replaces).toBeUndefined();
  expect(packet.section).toContain(content);
  expect(packet.section).not.toContain(peer);
  packet.confirm();
  expect(f.citations.snapshot(next)).toHaveLength(1);
  expect(f.citations.resolve(next, opened, content)).toEqual({ quote: content });
  expect(
    f.citations.resolve(next, unseen, "The speckled clay sample for XZ482 uses slow cooling."),
  ).toBeNull();
});

it.each(["full", "partial", "changed", "alternative", "independent", "short"] as const)(
  "keeps the whole reopened group together when fitting a %s brief",
  async (kind) => {
    const f = highlights();
    await f.learn();
    const peer = f.ids[1]!;
    const second = (await f.documents.fetch(peer))!;
    const { source: sourceId, revision } = liveOriginals(db, [peer]).get(peer)!;
    const detail = "The speckled clay sample for XZ482 uses slow cooling.";
    if (kind !== "partial")
      f.view.candidates.push({
        documentId: peer,
        sourceId,
        revision: revision!,
        line: ["2026-06-26", "recorded", detail, "source:" + peer],
        scheduled: false,
      });
    if (kind === "changed") f.candidate.revision += "x";
    if (kind === "alternative") f.view.ambiguousBooking = true;
    if (kind === "independent") f.view.candidates[0]!.companionId = "not-open";
    if (kind === "short") f.line[2] = "Abbreviated";
    f.show();
    const fetch = vi.spyOn(f.documents, "fetch");
    const ctx = await f.prepare(question);
    const packet = ctx.sourcePassages!()!;
    expect(!!packet.replaces).toBe(kind === "full");
    expect(packet.section).toContain(content);
    expect(packet.section).toContain(detail);
    expect(fetch).toHaveBeenCalledTimes(2);
    packet.confirm();
    expect(f.citations.resolve(next, second, detail)).toEqual({ quote: detail });
    expect(f.citations.snapshot(next)).toHaveLength(2);
  },
);

it.each([
  "ok",
  "third",
  "too long",
  "changed",
  "missing",
  "altered",
  "partial",
  "excluded",
  "wide",
  "optional timing",
  "attributed",
  "erased",
] as const)(
  "delivers the whole proof of a current joint claim or no part of it (%s)",
  async (kind) => {
    const f = highlights();
    const earlier = "2026-02-03T13:15:00.000Z";
    const text =
      "The upper kiln is reserved for glazes below cone five." +
      (kind === "too long" ? ".".repeat(181) : "");
    const id = insert("restriction", text, "fixture:lessons");
    db.prepare("UPDATE documents SET source_created_at=? WHERE id=?").run(earlier, id);
    const ids = [f.documentId, id];
    if (kind === "third" || kind === "partial")
      ids.push(insert("studio", "The basement kiln has an opening tomorrow.", "fixture:studio"));
    const claim = "The upper kiln cannot be used for speckled clay.";
    const line = [then, "recorded", claim, "wiki:craft", ...ids.map((i) => "source:" + i)];
    const current = liveOriginals(db, ids);
    f.view.candidates = ids.map((documentId) => {
      const { source, revision } = current.get(documentId)!;
      return {
        documentId,
        sourceId: source,
        revision: revision!,
        scheduled: false,
        joint: true,
        line,
      };
    });
    if (kind === "optional timing") f.view.timing = ["T".repeat(280)];
    f.view.highlights =
      BRIEF_HEADER +
      JSON.stringify({
        Today: [line],
        "This week": [],
        ...(kind === "wide" ? { other: "x".repeat(854) } : {}),
        ...(f.view.timing ? { other: "z".repeat(475), Timing: f.view.timing } : {}),
      });
    f.view.text = "Life overview" + f.view.highlights;
    if (kind === "missing") db.prepare("DELETE FROM documents WHERE id=?").run(id);
    if (kind === "changed") insert("restriction", "The upper kiln is closed.", "fixture:lessons");
    if (kind === "altered") line[2] = "A new conclusion";
    if (kind === "partial") f.view.candidates.pop();
    if (kind === "excluded") f.access.excluded = ["fixture:lessons"];
    if (kind === "attributed") {
      const fetch = f.documents.fetch.bind(f.documents);
      vi.spyOn(f.documents, "fetch").mockImplementation(async (key, options) => {
        const r = await fetch(key, options);
        if (!r || key !== id || typeof r.document !== "object" || !r.document) return r;
        return { ...r, document: { ...r.document, sourceEvidenceAuthority: {} } };
      });
    }
    const probe =
      kind === "wide" || kind === "too long" ? vi.spyOn(f.documents, "fetch") : undefined;
    expect(f.view.highlights.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
    const ctx = await f.prepare(question);
    if (probe) expect(probe).not.toHaveBeenCalled();
    const packet = ctx.sourcePassages?.();
    expect(f.citations.snapshot(next)).toEqual([]);
    if (kind === "optional timing") expect(packet!.section).not.toContain('"Timing"');
    if (kind !== "ok" && kind !== "third" && kind !== "erased" && kind !== "optional timing") {
      expect(packet).toBeUndefined();
      return;
    }
    expect(packet!.replaces).toBe(f.view.highlights);
    expect(packet!.section).toContain(JSON.stringify(line));
    expect(packet!.section).toContain(
      JSON.stringify([earlier, "recorded", text, "source:" + id, "OPEN"]),
    );
    expect(packet!.section.length).toBeLessThanOrEqual(BRIEF_CHARACTERS);
    if (kind === "erased") f.access.erasure++;
    packet!.confirm();
    const accepted = kind !== "erased";
    expect(
      f.citations
        .snapshot(next)
        .map((r) => r.documentId)
        .sort(),
    ).toEqual(accepted ? [...ids].sort() : []);
    const doc = (await f.documents.fetch(id))!;
    expect(f.citations.resolve(next, doc, text)).toEqual(accepted ? { quote: text } : null);
    expect(f.citations.resolve(next, doc, claim)).toBeNull();
    expect(f.citations.resolve(next, doc)).toBeNull();
  },
);
