// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { buildBuiltinTools, CitationReads, type SearchPort, type ToolHandle } from "@omnesis/agent";
import { ProviderId, SourceId } from "@omnesis/types";
import { createGatewayDocumentPort } from "../../agent/ports.js";
import { ownerTurnReceipt } from "../../agent/conversation-owner-turn.js";
import { recallTool } from "../../agent/knowledge-recall.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { upsertDocuments } from "../../db.js";
import {
  recordSourceInventoryDocument,
  recordSourceInventoryPage,
} from "../../data/repositories/SourceInventoryRepository.js";
import { upsertConversationDocument } from "../../sources/omnesis-chat/document-writer.js";
import {
  buildDocumentInput,
  renderedCitationsToInputs,
} from "../../sources/omnesis-chat/upsert.js";
import { renderConversation } from "../../sources/omnesis-chat/render.js";
import { conversationEvidenceProjection } from "../../sources/omnesis-chat/evidence-projection.js";
import { resolveBrainSettings } from "../config.js";
import { advanceKnowledgeOwnerSync, queueKnowledgeOwnerReview } from "../knowledge/owner-sync.js";
import { ledgerScans, recordStatements } from "../knowledge/test-utils.js";
import { createObservation, transitionObservation } from "../storage/observations.js";
import { insertInterestSignal } from "../storage/interest.js";
import { planReflection } from "./plan.js";
import { RecentComparisons } from "./recent.js";
import type { ConversationRecord } from "../../agent/conversation-store.js";
import type Database from "better-sqlite3";

const now = Date.parse("2026-01-20T10:00:00Z");
const day = 86400000;
const cfg = resolveBrainSettings();
let db: Database.Database;
let path: string;
beforeEach(() => {
  path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"])
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
});
function doc(
  title: string,
  age: number,
  source: string,
  hash = title,
  externalId: string = randomUUID(),
  content = title,
) {
  const at = new Date(now - day * age).toISOString();
  upsertDocuments(db, [
    {
      externalId,
      providerId: ProviderId("fixture"),
      sourceId: SourceId(source),
      title,
      content,
      contentHash: hash,
      metadata: { documentType: "file" },
      sourceCreatedAt: at,
      sourceUpdatedAt: at,
    },
  ]);
  return db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id=?")
    .get(externalId)!.id;
}
function plan() {
  return planReflection(db, now, cfg);
}
function suppress(id: string, otherStream = false) {
  expect(
    db
      .prepare(
        `INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
    SELECT provider_id,source_id,external_id,CASE WHEN ? THEN stream_id||'-other' ELSE stream_id END,?
    FROM documents WHERE id=?`,
      )
      .run(Number(otherStream), now, id).changes,
  ).toBe(1);
}
test.each(["compare", "change", "revisit", "hidden request"] as const)(
  "respects the whole removal key before suggesting a reading (%s)",
  (mode) => {
    let hidden: string;
    if (mode === "compare") {
      doc("Cobalt lantern revised delivery", 1, "dispatch:one");
      hidden = doc("Cobalt lantern order confirmation", 10, "orders");
    } else if (mode === "change") {
      const title = "Cerulean project allocation";
      recurring(title, 9, "The proposal for the mezzanine rental is pending.");
      hidden = recurring(title, 1, "The mezzanine rental is now confirmed for twelve tables.");
    } else {
      request("recall");
      const conversation = db.prepare<[], { id: string }>("SELECT id FROM documents").get()!.id;
      const original = doc("Quartz telescope maintenance", 90, "workshop:one");
      hidden = mode === "hidden request" ? conversation : original;
    }
    const expected = mode === "hidden request" ? "revisit" : mode;
    suppress(hidden, true);
    expect(plan().leads).toMatchObject([{ mode: expected }]);
    suppress(hidden);
    const trace = recordStatements(db);
    const result = plan();
    trace.stop();
    expect(result.leads).toEqual([]);
    expect(ledgerScans(db, trace.statements)).toEqual([]);
  },
);
test("links a fresh independent update to an older baseline, respecting exclusions and pending deletions", () => {
  const a = doc("Cobalt lantern revised delivery", 1, "dispatch:one");
  const b = doc("Cobalt lantern order confirmation", 10, "orders");
  const duplicate = doc(
    "Cobalt lantern copied invoice",
    11,
    "archive",
    "Cobalt lantern order confirmation",
  );
  expect(plan().leads).toEqual([{ mode: "compare", ids: [a, b] }]);
  expect(planReflection(db, now, { ...cfg, excludedSources: ["dispatch"] }).leads).toEqual([]);
  const hide = db.prepare(
    "INSERT OR REPLACE INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES(?, 'erased', 1, ?)",
  );
  hide.run(b, now);
  expect(plan().leads).toEqual([{ mode: "compare", ids: [a, duplicate] }]);
  hide.run(duplicate, now);
  expect(plan().leads).toEqual([]);
});
test("reversible owner feedback steers independent subjects, silence and the agent's own output confer no preference", () => {
  const a = doc("Tungsten glider exhibition", 1, "arts");
  const b = doc("Tungsten glider transport", 2, "freight");
  const c = doc("Chromium camera demonstration", 0.5, "studio");
  doc("Chromium camera shipment", 2, "freight");
  expect(plan().leads[0]!.ids[0]).toBe(c);
  insertInterestSignal(db, {
    id: "vote",
    source: "statement",
    kind: "statement",
    createdAt: now - 1,
    subjectText: "Tungsten glider",
    polarity: 1,
  });
  expect(plan().leads[0]).toEqual({ mode: "compare", ids: [a, b] });
  db.prepare("UPDATE interest_signals SET polarity=-1 WHERE id='vote'").run();
  expect(plan().leads.flatMap((l) => l.ids)).not.toContain(a);
  expect(
    planReflection(db, now, { ...cfg, interest: { ...cfg.interest, enabled: false } }).leads,
  ).toHaveLength(2);
  db.prepare("UPDATE interest_signals SET superseded_at=? WHERE id='vote'").run(now);
  expect(plan().leads).toHaveLength(2);
  createObservation(
    db,
    { id: "obs", createdByRun: "run", summary: "Tungsten glider", citations: [a] },
    now,
  );
  expect(plan().leads).toHaveLength(1);
  expect(plan().compact).toBe(false);
  db.prepare("INSERT INTO cognition_run_attribution VALUES ('run','noticing',2,'scripted',?)").run(
    now,
  );
  db.prepare("UPDATE observations SET user_action='disputed'").run();
  expect(plan()).toMatchObject({ compact: true, disputed: true });
  db.prepare("UPDATE observations SET user_action=NULL").run();
  expect(plan().compact).toBe(false);
});
test("a disabled task's vote cannot suppress a lead, but independent owner feedback still applies", () => {
  const a = doc("Ceramic glider showcase", 1, "studio");
  const b = doc("Ceramic glider shipping", 2, "freight");
  const signal = {
    createdAt: now - 1,
    subjectText: "Ceramic glider",
    polarity: -1,
  } as const;
  insertInterestSignal(db, {
    ...signal,
    id: "ignored",
    source: "task_ignored",
    kind: "task",
    loopId: "old",
  });
  expect(planReflection(db, now, cfg, true).leads).toEqual([]);
  expect(planReflection(db, now, cfg, false).leads).toEqual([{ mode: "compare", ids: [a, b] }]);
  insertInterestSignal(db, { ...signal, id: "statement", source: "statement", kind: "statement" });
  expect(planReflection(db, now, cfg, false).leads).toEqual([]);
});
test("a task-linked observation and its reaction stay hidden with Tasks off", () => {
  const a = doc("Ceramic glider showcase", 1, "studio");
  const b = doc("Ceramic glider shipping", 2, "freight");
  createObservation(
    db,
    {
      id: "prior",
      createdByRun: "run",
      summary: "Ceramic glider",
      citations: [a],
      relatedLoopIds: ["old"],
    },
    now,
  );
  db.prepare("INSERT INTO cognition_run_attribution VALUES ('run','noticing',2,'scripted',?)").run(
    now,
  );
  db.prepare("UPDATE observations SET user_action='disputed'").run();
  insertInterestSignal(db, {
    id: "vote",
    source: "brief_not_interested",
    kind: "observation",
    observationId: "prior",
    createdAt: now - 1,
    subjectText: "Ceramic glider",
    polarity: -1,
  });
  expect(planReflection(db, now, cfg, true)).toMatchObject({ compact: true, leads: [] });
  expect(planReflection(db, now, cfg, false)).toMatchObject({
    compact: false,
    leads: [{ mode: "compare", ids: [a, b] }],
  });
  db.prepare("DELETE FROM observation_related_loops").run();
  expect(planReflection(db, now, cfg, false)).toMatchObject({ compact: true, leads: [] });
  expect(planReflection(db, now, { ...cfg, excludedSources: ["unrelated"] }, false).compact).toBe(
    false,
  );
});
function request(
  mode: "search" | "recall" | "mixed",
  topic = "Quartz telescope?",
  age = 2,
  previous?: ConversationRecord,
) {
  const at = new Date(now - age * day).toISOString();
  const record: ConversationRecord = {
    id: previous?.id ?? randomUUID(),
    callerId: "test",
    title: "Glacier tickets",
    createdAt: previous?.createdAt ?? at,
    updatedAt: at,
    pinned: false,
    model: "test",
    backend: "replay",
    messages: [
      { role: "user", parts: [{ kind: "text", text: topic }] },
      {
        role: "assistant",
        parts: [
          {
            kind: "tool_use",
            toolCallId: "s",
            tool: "search_documents",
            args: { query: "Glacier tickets" },
          },
        ],
      },
      {
        role: "user",
        parts: [
          {
            kind: "tool_result",
            toolCallId: "s",
            result: {
              kind: "search.results",
              query: "Glacier tickets",
              results: [],
              durationMs: 1,
            },
          },
        ],
      },
      { role: "assistant", parts: [{ kind: "text", text: "**You**: Glacier tickets." }] },
    ],
  };
  if (mode === "recall") record.messages.splice(1, 2);
  if (mode !== "search") {
    record.messages.splice(
      -1,
      0,
      {
        role: "assistant",
        parts: [
          {
            kind: "tool_use",
            toolCallId: "r",
            tool: "knowledge_recall",
            args: { question: "Glacier tickets" },
          },
        ],
      },
      {
        role: "user",
        parts: [
          {
            kind: "tool_result",
            toolCallId: "r",
            result: {
              kind: "document.batch",
              items:
                mode === "mixed"
                  ? [
                      {
                        kind: "document",
                        ref: { documentId: "read", sourceId: "fixture", sourceType: "fixture" },
                        document: { id: "read" },
                      },
                    ]
                  : [],
            },
          },
        ],
      },
    );
  }
  if (previous) record.messages.unshift(...previous.messages);
  record.lastOwnerTurn = ownerTurnReceipt(
    record.id,
    record.createdAt,
    record.messages,
    Date.parse(at),
    previous?.lastOwnerTurn,
  );
  const projection = conversationEvidenceProjection(renderConversation(record));
  expect(projection.lastRetrieval).toBe(mode === "mixed" ? "mixed" : "empty");
  upsertConversationDocument(db, buildDocumentInput(record), projection, []);
  return { record, projection };
}

test.each(
  (["search", "recall"] as const).flatMap((mode) =>
    [1, 2, 3, 4].flatMap((later) => [false, true].map((resolved) => ({ mode, later, resolved }))),
  ),
)(
  "one chat after a miss ($mode, $later newer turns, resolved=$resolved)",
  ({ mode, later, resolved }) => {
    const topic = "Quartz telescope?";
    let { record } = request(mode, topic, 6);
    for (let i = 1; i <= later; i++) {
      const next = i === 1 && resolved ? topic : "Lantern batteries?";
      record = request("mixed", next, 6 - i, record).record;
    }
    const id = doc("Quartz telescope dispatch", 90, "studio");
    doc("Glacier tickets available", 1, "rail");
    const result = plan();
    expect(result.leads).toEqual(!resolved && later <= 3 ? [{ mode: "revisit", ids: [id] }] : []);
    expect(JSON.stringify(result)).not.toMatch(/quartz|telescope|lantern|glacier/i);
  },
);

test("an equal-time success closes only the matching reference in one conversation", () => {
  const first = request("search", "Quartz telescope FCL-0715?", 3);
  const second = request("recall", "Quartz telescope FCL-0716?", 3, first.record);
  request("mixed", "Quartz telescope FCL/0715?", 3, second.record);
  doc("FCL_0715", 90, "studio");
  const stillMissing = doc("FCL_0716", 90, "studio");
  expect(plan().leads).toEqual([{ mode: "revisit", ids: [stillMissing] }]);
});

test("earlier owner requests keep their time and disappear with their source or permission", () => {
  const first = request("search", "Quartz telescope?", 6);
  vi.setSystemTime(now - 5 * day);
  const beforeChange = doc("Quartz telescope dispatch", 90, "studio");
  vi.setSystemTime(now);
  const { record, projection } = request("mixed", "Lantern batteries?", 2, first.record);
  expect(JSON.stringify(projection)).not.toMatch(/quartz|telescope|lantern|glacier/i);
  const conversation = db
    .prepare<[], { id: string }>("SELECT id FROM documents WHERE source_id='omnesis-chat'")
    .get()!.id;
  const trace = recordStatements(db);
  const result = plan();
  trace.stop();
  expect(result.leads).toEqual([{ ids: [beforeChange], mode: "revisit" }]);
  expect(JSON.stringify(trace.statements)).not.toMatch(/quartz|telescope|lantern|glacier/i);
  expect(ledgerScans(db, trace.statements)).toEqual([]);
  expect(
    planReflection(db, now, { ...cfg, interest: { ...cfg.interest, enabled: false } }).leads,
  ).toEqual([]);
  expect(planReflection(db, now, { ...cfg, excludedSources: ["omnesis-chat"] }).leads).toEqual([]);
  expect(planReflection(db, now, { ...cfg, synthesisLookbackMs: 4 * day }).leads).toEqual([]);
  expect(planReflection(db, now - 7 * day, cfg).leads).toEqual([]);
  record.updatedAt = new Date(now).toISOString();
  upsertConversationDocument(
    db,
    buildDocumentInput(record),
    conversationEvidenceProjection(renderConversation(record)),
    [],
  );
  expect(plan().leads).toEqual(result.leads);
  suppress(conversation);
  expect(plan().leads).toEqual([]);
});

test("a later same-topic miss can reopen a recovered subject without moving its arrival boundary", () => {
  const subject = "Quartz telescope?";
  const first = request("search", subject, 6);
  const resolved = request("mixed", subject, 5, first.record);
  vi.setSystemTime(now - 4 * day);
  doc("Quartz telescope dispatch", 90, "studio");
  vi.setSystemTime(now);
  const reopened = request("recall", subject, 3, resolved.record);
  request("mixed", "Lantern batteries?", 1, reopened.record);
  expect(plan().leads).toEqual([]);
  const id = doc("Quartz telescope acknowledgement", 90, "studio");
  expect(plan().leads).toEqual([{ mode: "revisit", ids: [id] }]);
});

test.each(["search", "recall", "mixed"] as const)(
  "only a sealed owner request with empty retrieval enables a revisit, never the assistant or tool query (%s)",
  (mode) => {
    request(mode);
    const id = doc("Quartz telescope maintenance", 1, "workshop");
    doc("Glacier tickets available", 1, "rail");
    expect(plan().leads).toEqual(mode === "mixed" ? [] : [{ mode: "revisit", ids: [id] }]);
    expect(planReflection(db, now, { ...cfg, excludedSources: ["omnesis-chat"] }).leads).toEqual(
      [],
    );
    db.prepare("UPDATE conversation_evidence_projections SET digest='changed'").run();
    expect(plan().leads).toEqual([]);
  },
);
test("ignores a legacy miss and keeps a queue-only save behind a newer owner recovery", () => {
  const { record, projection } = request("search", "Quartz telescope?", 3);
  const id = doc("Quartz telescope dispatch", 1, "studio");
  expect(plan().leads).toEqual([{ mode: "revisit", ids: [id] }]);
  const legacy = { ...projection };
  delete legacy.ownerTurnAt;
  upsertConversationDocument(db, buildDocumentInput(record), legacy, []);
  expect(plan().leads).toEqual([]);
  request("mixed", "Quartz telescope?", 2);
  record.updatedAt = new Date(now - day).toISOString();
  const saved = conversationEvidenceProjection(renderConversation(record));
  expect(saved.ownerTurnAt).toBe(now - 3 * day);
  upsertConversationDocument(db, buildDocumentInput(record), saved, []);
  expect(plan().leads).toEqual([]);
});

test.each([65_535, 65_536, 65_537])(
  "only considers owner misses up to 64 KiB (%i bytes)",
  (size) => {
    const { record } = request("recall");
    const previous = record.messages.at(-1)!;
    const text = previous.parts[0]!;
    if (text.kind !== "text") throw Error("Missing fixture response");
    const extra = size - Buffer.byteLength(renderConversation(record).body);
    record.messages[record.messages.length - 1] = {
      role: "assistant",
      parts: [
        {
          kind: "text",
          text: text.text + "é".repeat(Math.floor(extra / 2)) + "x".repeat(extra % 2),
        },
      ],
    };
    record.lastOwnerTurn = ownerTurnReceipt(
      record.id,
      record.createdAt,
      record.messages,
      Date.parse(record.updatedAt),
    );
    const rendered = renderConversation(record);
    expect(Buffer.byteLength(rendered.body)).toBe(size);
    upsertConversationDocument(
      db,
      buildDocumentInput(record),
      conversationEvidenceProjection(rendered),
      [],
    );
    const id = doc("Quartz telescope maintenance", 90, "workshop:one");
    expect(plan().leads).toEqual(size <= 65_536 ? [{ mode: "revisit", ids: [id] }] : []);
  },
);
test("an older event arriving after a miss is a private lead, never new chronological evidence", () => {
  request("recall");
  const id = doc("Quartz telescope maintenance", 90, "workshop:one");
  doc("Quartet lantern recording", 90, "tapes");
  doc("Quartet lantern arrangement", 95, "studio");
  const before = db.prepare("SELECT total_changes()").pluck().get();
  const trace = recordStatements(db);
  const result = plan();
  trace.stop();
  expect(result.leads).toEqual([{ mode: "revisit", ids: [id] }]);
  expect(db.prepare("SELECT total_changes()").pluck().get()).toEqual(before);
  expect(JSON.stringify([result, ...trace.statements])).not.toMatch(/quartz|telescope|glacier/i);
  expect(ledgerScans(db, trace.statements)).toEqual([]);
  for (const excludedSources of [["workshop"], ["omnesis-chat"]])
    expect(planReflection(db, now, { ...cfg, excludedSources }).leads).toEqual([]);
  expect(
    planReflection(db, now, { ...cfg, interest: { ...cfg.interest, enabled: false } }).leads,
  ).toEqual([]);
  db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES('workshop:one',?)").run(now);
  expect(plan().leads).toEqual([]);
});

test("a live tool refusal can nominate only a later independent record, and a retry cancels the hint", async () => {
  vi.setSystemTime(now - 4 * day);
  const documentId = doc("Gallery floor plan", 90, "studio");
  doc("Quartz telescope earlier promise", 90, "files");
  const search: SearchPort = {
    search: async ({ query }) => ({
      query,
      durationMs: 1,
      results: [
        { documentId, sourceId: "studio", sourceType: "fixture", title: "Gallery floor plan" },
      ],
    }),
  };
  const receipts = new CitationReads();
  const tools = buildBuiltinTools({
    citationReads: receipts,
    ports: { search, document: createGatewayDocumentPort(db) },
  });
  const recall = recallTool(
    search,
    tools.find((tool) => tool.name === "fetch_many")!,
    () => true,
    undefined,
    Date.now,
    receipts,
  );
  const annotate = tools.find((tool) => tool.name === "annotate_many")!;
  async function turn(age: number, retry: boolean) {
    const at = new Date(now - age * day).toISOString();
    const record: ConversationRecord = {
      id: randomUUID(),
      callerId: "test",
      title: "Gallery floor plan",
      createdAt: at,
      updatedAt: at,
      pinned: false,
      model: "test",
      backend: "replay",
      messages: [{ role: "user", parts: [{ kind: "text", text: "Quartz telescope?" }] }],
    };
    async function invoke(tool: ToolHandle, args: unknown) {
      const result = await tool.invoke(args, {
        caller: { kind: "operator" },
        sessionId: record.id,
        messageId: "turn",
      });
      const toolCallId = String(record.messages.length);
      record.messages.push(
        { role: "assistant", parts: [{ kind: "tool_use", tool: tool.name, toolCallId, args }] },
        { role: "user", parts: [{ kind: "tool_result", toolCallId, result }] },
      );
      return result;
    }
    expect(await invoke(recall, { question: "Gallery floor plan" })).toMatchObject({
      items: [{ kind: "document", ref: { documentId } }],
    });
    const cite = (quote: string) => invoke(annotate, { annotations: [{ documentId, quote }] });
    expect(await cite("Sapphire permit")).toMatchObject({
      items: [{ code: "citation_read_required" }],
    });
    if (retry)
      expect(await cite("Gallery floor plan")).toMatchObject({
        items: [{ kind: "annotate.recorded" }],
      });
    record.messages.push({
      role: "assistant",
      parts: [{ kind: "text", text: "Resolution: glacier tickets." }],
    });
    record.lastOwnerTurn = ownerTurnReceipt(
      record.id,
      record.createdAt,
      record.messages,
      Date.parse(at),
    );
    const rendered = renderConversation(record);
    const projection = conversationEvidenceProjection(rendered);
    expect(projection.lastRetrieval).toBe(retry ? "found" : "proof_gap");
    expect(JSON.stringify(projection)).not.toMatch(
      /gallery|quartz|sapphire|glacier|citation_read_required/i,
    );
    upsertConversationDocument(
      db,
      buildDocumentInput(record),
      projection,
      renderedCitationsToInputs(rendered.citations),
    );
  }
  vi.setSystemTime(now);
  await turn(2, false);
  expect(plan().leads).toEqual([]);
  const late = doc("Quartz telescope dispatched", 90, "files");
  for (const title of ["Gallery floor plan", "Glacier tickets arrived", "Sapphire permit issued"])
    doc(title, 90, "archive", randomUUID());
  const trace = recordStatements(db);
  const suggest = plan();
  trace.stop();
  expect(suggest.leads).toEqual([{ mode: "revisit", ids: [late] }]);
  expect(JSON.stringify([suggest, ...trace.statements])).not.toMatch(
    /quartz|sapphire|gallery|glacier|proof_gap/i,
  );
  expect(ledgerScans(db, trace.statements)).toEqual([]);
  expect(db.prepare("SELECT count(*) FROM interest_signals").pluck().get()).toBe(0);
  for (const excludedSources of [["omnesis-chat"], ["files"]])
    expect(planReflection(db, now, { ...cfg, excludedSources }).leads).toEqual([]);
  expect(
    planReflection(db, now, { ...cfg, interest: { ...cfg.interest, enabled: false } }).leads,
  ).toEqual([]);
  await turn(1, true);
  expect(plan().leads).toEqual([]);
});
test("matches a single precise reference across spellings and honors a newer mixed result", () => {
  request("search", "Quartz telescope CGL-0715");
  const id = doc("CGL_0715", 120, "dispatch");
  doc("Quartz telescope CGL-715", 90, "dispatch");
  doc("Quartz telescope CGL/0715 CGL/0716", 120, "dispatch");
  expect(plan().leads).toEqual([{ mode: "revisit", ids: [id] }]);
  insertInterestSignal(db, {
    id: "skip",
    source: "statement",
    kind: "statement",
    createdAt: now - 1,
    subjectText: "CGL/0715",
    polarity: -1,
  });
  expect(plan().leads).toEqual([]);
  db.prepare("UPDATE interest_signals SET superseded_at=? WHERE id='skip'").run(now);
  expect(plan().leads).toEqual([{ mode: "revisit", ids: [id] }]);
  request("mixed", "CGL0715?", 1);
  expect(plan().leads).toEqual([]);
});
test("a provider date or resync after a miss does not make an earlier arrival new", () => {
  vi.setSystemTime(now - 4 * day);
  const title = "Quartz telescope delivery";
  const id = doc(title, 1, "studio", title, "stable");
  vi.setSystemTime(now);
  request("recall");
  expect(doc(title, 1, "studio", title, "stable")).toBe(id);
  expect(plan().leads).toEqual([]);
});
test("neither initial inventory nor its subsequent rewrite can masquerade as a late arrival", () => {
  request("recall");
  const title = "Quartz telescope report";
  const id = doc(title, 90, "archive", title, "existing");
  const inventory = { id: "enumeration", startedAt: new Date(now).toISOString() };
  recordSourceInventoryPage(db, "archive", "cursor", inventory, true, now);
  recordSourceInventoryDocument(db, {
    documentId: id,
    revision: title,
    inventoryId: inventory.id,
    now,
  });
  expect(plan().leads).toEqual([]);
  expect(doc(title, 90, "archive", "another revision", "existing")).toBe(id);
  expect(db.prepare("SELECT * FROM source_inventory_documents").all()).toEqual([]);
  expect(plan().leads).toEqual([]);
});
test("a dense or excluded insert tail never extends the bound, and no usable miss means no extra sample", () => {
  doc("Quartz telescope parts", 90, "workshop");
  request("search", "Quartz?");
  request("search", "Quartz telescope CGL-0715 or CGL-0716?");
  const trace = recordStatements(db);
  expect(plan().leads).toEqual([]);
  trace.stop();
  expect([...trace.statements.keys()].join(" ")).not.toContain("ORDER BY rowid DESC");
  request("search");
  expect(plan().leads).toHaveLength(1);
  for (let i = 0; i < 48; i++) doc("Other archive", 90, "bulk", String(i));
  expect(planReflection(db, now, { ...cfg, excludedSources: ["bulk"] }).leads).toEqual([]);
});

function recurring(title: string, age: number, body: string, source = "workshop") {
  return doc(title, age, source, body + age, undefined, body);
}

const missingPermit = "Did permit MNT-0642 go through?";
const granted = "MNT-0642 was approved.";

test.each([
  ["Update", "MNT-0642 was approved. Bring the permit to gate five."],
  ["FYI", "MNT_0642: rejected."],
  ["Reply", "Permit mnt/0642 has been renewed."],
  ["Re:", "MNT0642 — cancelled."],
  ["Updated", "MNT-0642 confirmée."],
  ["Status update", "MNT-0642 is accepted."],
  ["Message", "MNT-0642 aprobada."],
  ["Update", "MNT-0642 verschoben."],
  ["FYI", "ＭＮＴ－０６４２ 確定。"],
] as const)("revisits a short late status behind %s (%s)", (title, body) => {
  const previous = request("search", missingPermit, 3);
  request("mixed", "Which lamp for the table?", 1, previous.record);
  const id = recurring(title, 120, body, "permits");
  expect(plan().leads).toEqual([{ mode: "revisit", ids: [id] }]);
});

test.each<[string, string, string?, string?]>([
  ["different ticket", "MNT-0643 approved."],
  ["leading zeros", "MNT-642 approved."],
  ["suffix", "MNT-0642R approved."],
  ["subpart", "MNT-0642/2 approved."],
  ["compound", "MNT-0642-XYZ approved."],
  ["other ticket", granted + " See also MNT-0641."],
  ["unrelated outcome", "Your drawing was approved. Keep MNT-0642."],
  ["question", "Was MNT-0642 approved?"],
  ["hypothetical", "If MNT-0642 is approved, we will write."],
  ["quoted reply", "> " + granted],
  ["inline quote", "“" + granted + "”"],
  ["forward", "Forwarded: " + granted],
  ["copied thread", "Report\n-----Original Message-----\n" + granted],
  ["copied tail", granted + "\n-----Original Message-----\nDraft only."],
  ["reply tail", granted + "\nOn Tuesday a colleague wrote:\nDraft only."],
  ["link", "https://example.org/MNT-0642 approved."],
  ["footer", granted + "\nUnsubscribe"],
  ["instruction", "Use MNT-0642 when your permit is approved."],
  ["bare reference", "MNT-0642"],
  ["truncated", granted + " ".repeat(1024) + " MNT-0116"],
  ["large", granted + " ".repeat(9000)],
  ["title conflict", granted, "MNT-0915"],
  ["clipped title", granted, "FYI\u0000MNT-0915"],
  ["marketing", granted + " Apply coupon today."],
  ["unrelated title", granted, "Cookbook"],
  ["terse topic", granted, "Tax"],
  ["numeric title", granted, "65432"],
  ["forward heading", granted, "Fwd: Update"],
  ["year", "APR-2027 approved.", "Update", "What about APR-2027?"],
  ["bare number", "#74198 approved.", "Update", "Did #74198 go through?"],
  ["two choices", granted, "Update", "MNT-0642 or MNT-0643?"],
  ["part of a longer code", granted, "Update", "MNT-0642-XYZ?"],
  ["ambiguous request with a named original", granted, "MNT-0642", "MNT-0642-XYZ?"],
  ["embedded after a slash", granted, "Update", "CLEAR/MNT-0642?"],
  ["dotted subpart", granted, "Update", "MNT-0642.11?"],
])(
  "ignores uncertain status behind an unhelpful title (%s)",
  (_, body, title = "Update", question = missingPermit) => {
    request("search", question);
    recurring(title, 90, body);
    expect(plan().leads).toEqual([]);
  },
);

function inspected(options = cfg) {
  let opened = 0;
  const trace = recordStatements(db, (row) => {
    if (row && typeof row === "object" && "opening" in row) opened++;
  });
  try {
    const { leads } = planReflection(db, now, options);
    expect(JSON.stringify([leads, ...trace.statements])).not.toMatch(/mnt|permit|approved/i);
    return { leads, opened };
  } finally {
    trace.stop();
  }
}

test("only probes eligible originals while the authenticated reference is unresolved", () => {
  const { record } = request("search", missingPermit, 3);
  const id = recurring("Update", 1, granted, "dispatch:one");
  const quiet = { leads: [], opened: 0 };
  const active = { leads: [{ mode: "revisit", ids: [id] }], opened: 1 };
  expect(inspected()).toEqual(active);
  for (const excludedSources of [["dispatch"], ["omnesis-chat"]])
    expect(inspected({ ...cfg, excludedSources })).toEqual(quiet);
  expect(inspected({ ...cfg, interest: { ...cfg.interest, enabled: false } })).toEqual(quiet);
  insertInterestSignal(db, {
    id: "mute",
    source: "statement",
    kind: "statement",
    createdAt: now - 1,
    subjectText: "MNT-0642",
    polarity: -1,
  });
  expect(inspected()).toEqual(quiet);
  db.prepare("UPDATE interest_signals SET superseded_at=? WHERE id='mute'").run(now);
  const recovered = request("mixed", "MNT0642?", 3, record);
  expect(inspected()).toEqual(quiet);
  request("recall", missingPermit, 1, recovered.record);
  expect(inspected()).toEqual(active);
  suppress(id, true);
  expect(inspected()).toEqual(active);
  suppress(id);
  expect(inspected()).toEqual(quiet);
});

test("reopening a generic title requires a fresh arrival even after a resync", () => {
  request("recall", missingPermit, 2);
  for (const age of [3, 2, -1]) {
    vi.setSystemTime(now - age * day);
    recurring("Update", 5 + age, granted);
  }
  vi.setSystemTime(now);
  const id = recurring("Reply", 90, granted, "dispatch");
  const inventory = { id: "catalog", startedAt: new Date(now).toISOString() };
  recordSourceInventoryPage(db, "dispatch", "cursor", inventory, true, now);
  recordSourceInventoryDocument(db, {
    documentId: id,
    revision: granted + 90,
    inventoryId: inventory.id,
    now,
  });
  expect(inspected()).toEqual({ leads: [], opened: 0 });
  const key = db
    .prepare<[string], string>("SELECT external_id FROM documents WHERE id=?")
    .pluck()
    .get(id)!;
  expect(doc("Reply", 90, "dispatch", "second", key, granted)).toBe(id);
  expect(inspected()).toEqual({ leads: [], opened: 0 });
});

test("ignores invisible records before opening, and hides an invalidated request", () => {
  request("search", missingPermit);
  recurring("Reply", 90, granted, "brain-knowledge");
  recurring("Update", 90, granted, "legacy");
  db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES('legacy',?)").run(now);
  const helper = recurring("Update", 90, granted);
  const lost = recurring("FYI", 90, granted, "removed");
  db.prepare(
    "UPDATE documents SET metadata=json_set(metadata,'$.extra.harness','synthetic') WHERE id=?",
  ).run(helper);
  db.prepare("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id=?").run(lost);
  expect(inspected()).toEqual({ leads: [], opened: 0 });
  recurring("FYI", 1, granted);
  expect(inspected().opened).toBe(1);
  db.prepare("UPDATE conversation_evidence_projections SET digest='changed'").run();
  expect(inspected()).toEqual({ leads: [], opened: 0 });
});

test.each([granted, "MNT/0642 was rejected.", "Contact us about MNT-0642."])(
  "leaves a competing arrival for independent search (%s)",
  (body) => {
    request("recall", missingPermit);
    recurring("Reply", 4, granted, "dispatch");
    recurring("Update", 4, body, "studio");
    expect(inspected()).toEqual({ leads: [], opened: 2 });
  },
);

test("compares titles first and stays within the shared opening budget", () => {
  request("recall", missingPermit);
  const first = recurring("Leaflet printing", 2, "Price confirmed at €150.");
  const prior = recurring("Leaflet printing", 8, "Price confirmed at €210.");
  const late = recurring("Update", 90, granted);
  const comparison = { mode: "change", ids: [first, prior] };
  for (let i = 0; i < 13; i++) recurring("FYI", 90, "Incidental note " + i);
  expect(inspected()).toEqual({
    leads: [comparison, { ids: [late], mode: "revisit" }],
    opened: 16,
  });
  recurring("FYI", 90, "One more record");
  expect(inspected()).toEqual({ leads: [comparison], opened: 2 });
});

test("a successful check frees the single spare status slot for another request", () => {
  request("search", "PCB-753?", 3);
  request("recall", missingPermit);
  const first = recurring("Message", 90, granted);
  const second = recurring("FYI", 120, "PCB-753 delivered.");
  const recent = new RecentComparisons();
  const read = () => planReflection(db, now, cfg, false, recent).leads;
  expect(read()).toEqual([{ mode: "revisit", ids: [first] }]);
  recent.complete(read(), new Set([first]), now);
  expect(read()).toEqual([{ mode: "revisit", ids: [second] }]);
});

test("a full shortlist of independent title comparisons does not probe unhelpful titles", () => {
  request("search", missingPermit);
  recurring("Reply", 1, granted);
  for (const title of ["Silver compass", "Canvas canopy", "Window latch"]) {
    doc(title + " order", 1, "dispatch");
    doc(title + " invoice", 6, "ledger");
  }
  const { opened, leads } = inspected();
  expect(leads.map((lead) => lead.mode)).toEqual(["compare", "compare", "compare"]);
  expect(opened).toBe(0);
});

test("an old title is not an answer, but a newer matching title takes priority", () => {
  vi.setSystemTime(now - 4 * day);
  doc("MNT/0642", 5, "archive");
  vi.setSystemTime(now);
  request("search", missingPermit);
  const status = recurring("Update", 0, granted);
  expect(inspected()).toEqual({ leads: [{ ids: [status], mode: "revisit" }], opened: 1 });
  const titled = doc("MNT-0642 notification", 0, "desk");
  expect(inspected()).toEqual({ leads: [{ ids: [titled], mode: "revisit" }], opened: 0 });
});

test("a titled copy with another ticket disqualifies the same content", () => {
  request("search", missingPermit);
  recurring("Message", 1, granted);
  doc("Notice MNT-2682", 3, "desk", granted + 1, undefined, granted);
  expect(plan().leads).toEqual([]);
});
test("reads a bounded comparison when a decision changes under an unchanged subject", () => {
  const t = "Cerulean project allocation";
  const previous = recurring(t, 9, "The proposal for the mezzanine rental is pending.");
  const current = recurring(t, 1, "The mezzanine rental is now confirmed for twelve tables.");
  expect(plan().leads).toEqual([{ mode: "change", ids: [current, previous] }]);
  expect(planReflection(db, now, { ...cfg, excludedSources: ["workshop"] }).leads).toEqual([]);
});
test("keeps a material time change but skips another copy, routine date noise and a generic repeated title", () => {
  const title = "Lichen shuttle agreement";
  const scheduled = recurring(title, 8, "Departure from harbour gate at 15:20.");
  const moved = recurring(title, 1, "Departure from harbour gate at 16:35.");
  recurring("Canvas studio digest", 8, "2026-01-12 regular studio import completed.");
  recurring("Canvas studio digest", 1, "2026-01-19 regular studio import completed.");
  recurring("Visiting lecturer roster", 8, "Room upstairs. Doors are closed.");
  recurring("Visiting lecturer roster", 1, "room upstairs.  Doors are closed.");
  recurring("Statement", 8, "Disputed.");
  recurring("Statement", 1, "Resolved.");
  expect(plan().leads).toEqual([{ mode: "change", ids: [moved, scheduled] }]);
});
test("sampled leads skip oversized titles and metadata before reading the envelope", () => {
  const id = doc("Cornflower awning balance", 1, "studio");
  doc("Cornflower awning quote", 5, "pricing");
  expect(plan().leads).toHaveLength(1);
  db.prepare("UPDATE documents SET metadata=json_object('extra',?) WHERE id=?").run(
    "M".repeat(16384),
    id,
  );
  expect(plan().leads).toHaveLength(0);
  db.prepare("UPDATE documents SET title=title||?,metadata='{}' WHERE id=?").run(
    " ".repeat(4096),
    id,
  );
  expect(plan().leads).toHaveLength(0);
});
test("a repeated subject never loads an unbounded body or promotes harness text", () => {
  const title = "Copper tile restoration";
  recurring(title, 8, "The entire restoration grant is pending.");
  const id = recurring(title, 1, "Restoration approved. " + " ".repeat(32000));
  expect(plan().leads).toEqual([]);
  db.prepare(
    "UPDATE documents SET content='Restoration grant approved.',metadata=json_set(metadata,'$.extra.harness','mock') WHERE id=?",
  ).run(id);
  expect(plan().leads).toEqual([]);
});

test("an error-free whole-pair delivery retires the suggestion briefly, without hiding a new revision or owner preference", () => {
  const a = doc("Olive kite proposal", 1, "project", "first", "meeting");
  const b = doc("Olive kite packing", 6, "club", "second");
  const recent = new RecentComparisons();
  const read = (at = now) => planReflection(db, at, cfg, false, recent);
  const initial = read();
  expect(initial.leads).toEqual([{ mode: "compare", ids: [a, b] }]);
  recent.complete(initial.leads, new Set([a]), now);
  expect(read().leads).toEqual(initial.leads);
  recent.complete(read().leads, new Set([a, b]), now);
  expect(read(now + day).leads).toEqual([]);
  expect(read(now + 2 * day).leads).toEqual(initial.leads);
  expect(read().leads).toEqual([]);
  insertInterestSignal(db, {
    id: "fresh",
    source: "statement",
    kind: "statement",
    createdAt: now,
    subjectText: "Olive kite",
    polarity: 1,
  });
  expect(read().leads).toEqual(initial.leads);
  recent.complete(read().leads, new Set([a, b]), now);
  expect(read().leads).toEqual([]);
  expect(doc("Olive kite proposal", 1, "project", "third", "meeting")).toBe(a);
  expect(read().leads).toEqual(initial.leads);
});
test("checking the first suggestion leaves room for another subject on a subsequent pass", () => {
  const a = doc("Copper lantern project", 1, "maker");
  const b = doc("Copper lantern supplies", 8, "supplier");
  const c = doc("Velvet balloon project", 2, "studio");
  const d = doc("Velvet balloon supplies", 8, "courier");
  const recent = new RecentComparisons();
  const read = () => planReflection(db, now, cfg, false, recent);
  const before = read().leads;
  expect(before).toHaveLength(2);
  recent.complete(before.slice(0, 1), new Set([a, b, c, d]), now);
  expect(read().leads).toEqual(before.slice(1));
});
test.each([
  ["RX-041", "RX-942", false],
  ["RX-041", "rx/041", true],
  ["RX-041", "RX-041-B", false],
  ["RX-041", "", true],
  ["RX-041 ZX-728", "ZX728 QP-447", true],
] as const)(
  "compares distinct notices with compatible reference numbers (%s, %s)",
  (first, second, ok) => {
    const a = doc("Canopy repair dispatched " + first, 1, "workshop");
    const b = doc("Canopy repair accepted " + second, 9, "intake");
    expect(plan().leads).toEqual(ok ? [{ mode: "compare", ids: [a, b] }] : []);
  },
);

test("a shared title on two different tickets cannot take the single compact suggestion", () => {
  const id = doc("Album", 4, "gallery");
  doc("Canopy repair RX-041", 0.5, "works");
  doc("Canopy repair RX-942", 1, "billing");
  const a = doc("Garden chamber screens sent", 2, "supplier");
  const b = doc("Garden chamber hinges ordered", 8, "supplier");
  createObservation(
    db,
    { id: "obs", createdByRun: "run", summary: "Unrelated proposal", citations: [id] },
    now,
  );
  db.prepare("INSERT INTO cognition_run_attribution VALUES ('run','noticing',2,'scripted',?)").run(
    now,
  );
  db.prepare("UPDATE observations SET user_action='disputed'").run();
  expect(plan()).toMatchObject({ compact: true, leads: [{ mode: "change", ids: [a, b] }] });
});

test("a withdrawn stale observation releases a corrected pair, while another current observation still counts", () => {
  const original = doc("Meridian press clearance", 1, "room", "draft", "clearance");
  const baseline = doc("Meridian press width", 3, "manual");
  const both = [original, baseline];
  const note = (id: string, citations: string[]) =>
    createObservation(db, { id, createdByRun: "run", summary: "Press clearance", citations }, now);
  note("early", both);
  expect(plan().leads).toEqual([]);
  expect(doc("Meridian press approved clearance", 1, "room", "current", "clearance")).toBe(
    original,
  );
  expect(transitionObservation(db, "early", { state: "dropped", reason: "stale" }, now)).toBe(true);
  expect(plan().leads).toMatchObject([{ ids: both }]);
  note("later", [original]);
  expect(plan().leads).toEqual([]);
  // The owner can become stale before a morning recheck closes it.
  db.prepare(
    `INSERT INTO knowledge_nodes
    (id,kind,owner_id,title,markdown,plain_text,revision,meaning_revision,meaning_hash,
     validity,metadata_json,fields_json,created_at,updated_at)
    VALUES ('later','observation','later','Press','','',1,1,'initial','stale','{}','{}',?,?)`,
  ).run(now, now);
  expect(plan().leads).toMatchObject([{ ids: both }]);
});

test.each(["live", "shipped"] as const)(
  "a source edit releases %s coverage even when legacy observation links are context",
  (state) => {
    const original = doc("Marigold chute needs a narrow brace", 1, "floor", "v1", "brace");
    const spec = doc("Marigold chute brace width", 3, "workshop");
    const both = [original, spec];
    const note = (id: string) => {
      createObservation(
        db,
        {
          id,
          createdByRun: "review",
          summary: "Chute clearance",
          citations: both,
          claims: [{ docId: original, quote: "a narrow brace", verification: "unverified" }],
        },
        now,
      );
      if (state === "shipped")
        transitionObservation(
          db,
          id,
          { state, shipped: { conversationId: "c", messageId: id } },
          now,
        );
      advanceKnowledgeOwnerSync(db, 16, now, id);
      expect(
        db
          .prepare("SELECT relation FROM knowledge_dependencies WHERE node_id=? AND target_id=?")
          .get(id, original),
      ).toMatchObject({ relation: "context" });
    };
    note("prior");
    const edit = (title: string, version: string) =>
      expect(doc(title, 1, "floor", version, "brace")).toBe(original);
    edit("Marigold chute needs a narrow brace", "v1");
    expect(plan().leads).toEqual([]);
    edit("Marigold chute needs a wide brace", "v2");
    expect(plan().leads).toMatchObject([{ ids: both }]);
    // Returning to the original text does not reinstate old coverage.
    edit("Marigold chute needs a narrow brace", "v1");
    expect(plan().leads).toMatchObject([{ ids: both }]);
    note("current");
    expect(plan().leads).toEqual([]);
    queueKnowledgeOwnerReview(db, "observation", "current", now);
    expect(plan().leads).toMatchObject([{ ids: both }]);
  },
);

test("a single revisit is due until actually read, then waits for a new miss, arrival or two days", () => {
  request("search", "Quartz telescope?", 4);
  const id = doc("Quartz telescope supply", 60, "parts", "before", "kit");
  const recent = new RecentComparisons();
  const read = (at = now) => planReflection(db, at, cfg, false, recent).leads;
  const expected = [{ ids: [id], mode: "revisit" }];
  expect(read()).toEqual(expected);
  recent.complete(read(), new Set(["unrelated"]), now);
  expect(read()).toEqual(expected);
  recent.complete(read(), new Set([id]), now);
  expect(read(now + day)).toEqual([]);
  expect(read(now + 2 * day)).toEqual(expected);
  request("recall", "Quartz telescope?", 1);
  expect(read()).toEqual(expected);
  recent.complete(read(), new Set([id]), now);
  expect(read()).toEqual([]);
  // A rewrite is no longer a fresh arrival even after the cooldown.
  expect(doc("Quartz telescope supply", 60, "parts", "after", "kit")).toBe(id);
  expect(read(now + 2 * day)).toEqual([]);
  const next = doc("Quartz telescope invoice", 30, "workshop");
  expect(read()).toEqual([{ ids: [next], mode: "revisit" }]);
});
