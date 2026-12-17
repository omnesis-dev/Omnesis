// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { COGNITION_AUTHORED_SOURCES } from "../brain/cognition-authored.js";
import { ioGateFromScheduler } from "../scheduler/io-ops.js";
import { IoTaskRunner } from "../scheduler/runners/io.js";
import { Scheduler } from "../scheduler/scheduler.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { investigate } from "./investigation.js";
import { createInvestigationTools } from "./investigation-tools.js";
import type { Db } from "../data/types.js";

let path: string;
let db: Db;
const sinceMs = Date.UTC(2026, 4, 1);
const untilMs = Date.UTC(2026, 4, 4);
const start = new Date(sinceMs).toISOString();
const end = new Date(untilMs).toISOString();
const scope = { sinceMs, untilMs, sources: ["inbox"], maxDocuments: 5 };
const blocked = { document_ids: [], rows: [], partial: true };
beforeEach(() => {
  path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
  db = createFreshTestDatabase(path) as unknown as Db;
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
});

function insert(id: string, source = "inbox:red", at = start, text = "Maya confirms the order.") {
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,
    source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES (?,'sample',?,?,'Delivery',?,'h',?,?,?,?)`,
  ).run(id, source, id, text, at, at, at, at);
}
function link(from: string, to: string, at = start) {
  db.prepare(
    `INSERT INTO document_links(source_doc_id,target_doc_id,link_type,raw_target,
    normalized_target,created_at,resolved_at) VALUES (?,?,'url','hidden',?,?,?)`,
  ).run(from, to, to, at, at);
}

it("uses inclusive creation dates and refuses future revisions, late arrivals and mixed item windows", async () => {
  insert("first");
  insert("last", "inbox:blue", end);
  insert("old", "inbox:red", new Date(sinceMs - 1).toISOString());
  const later = new Date(untilMs + 1).toISOString();
  insert("future", "inbox:red", later);
  insert("mixed");
  db.prepare(
    `INSERT INTO document_items(document_id,item_id,at_ms,fingerprint,row_hash)
   VALUES ('mixed','a',?,'x','h')`,
  ).run(sinceMs - 1);
  for (const column of ["ingested_at", "source_updated_at", "updated_at"]) {
    insert(column);
    db.prepare(`UPDATE documents SET ${column} = ? WHERE id = ?`).run(later, column);
  }
  const execute = createInvestigationTools(db)(scope);
  for (const id of [
    "old",
    "future",
    "mixed",
    "ingested_at",
    "source_updated_at",
    "updated_at",
    "absent",
  ])
    expect(await execute("open_document", { id })).toEqual(blocked);
  expect(await execute("search", { query: "order" })).toMatchObject({
    document_ids: ["last", "first"],
    partial: true,
  });
  expect(await execute("analytics", { group_by: "day" })).toEqual({
    document_ids: ["last", "first"],
    rows: [
      { group: "2026-05-04", count: 1 },
      { group: "2026-05-01", count: 1 },
    ],
    partial: true,
  });
});

it("applies one document cap across calls and checks current source exclusions and deletion at each read", async () => {
  insert("a");
  insert("b", "inbox:red", end);
  insert("c", "inbox:blue");
  insert("other", "inbox-archive");
  let excluded: string[] = [];
  const execute = createInvestigationTools(
    db,
    undefined,
    () => excluded,
  )({ ...scope, sources: ["inbox:red"], maxDocuments: 1 });
  for (const id of ["other", "c"]) expect(await execute("open_document", { id })).toEqual(blocked);
  expect(await execute("search", { query: "CONFIRMS" })).toMatchObject({ document_ids: ["b"] });
  expect(await execute("open_document", { id: "a" })).toEqual(blocked);
  expect(await execute("open_document", { id: "b" })).toMatchObject({
    rows: [{ text: "Maya confirms the order." }],
    partial: false,
  });
  expect(await execute("analytics", { group_by: "source" })).toMatchObject({
    rows: [{ group: "inbox:red", count: 1 }],
  });
  excluded = ["inbox"];
  await expect(execute("open_document", { id: "b" })).rejects.toThrow(
    "Investigation access changed",
  );
  expect(
    await createInvestigationTools(db, undefined, () => excluded)(scope)("open_document", {
      id: "b",
    }),
  ).toEqual(blocked);
  excluded = [];
  db.prepare("DELETE FROM documents WHERE id = 'b'").run();
  expect(await execute("open_document", { id: "b" })).toEqual(blocked);
});

it("does not disclose cognition projections even when named explicitly", async () => {
  for (const { sourceId } of COGNITION_AUTHORED_SOURCES) {
    insert(sourceId, sourceId);
    expect(
      await createInvestigationTools(db)({ ...scope, sources: [sourceId] })("open_document", {
        id: sourceId,
      }),
    ).toEqual(blocked);
  }
});

it("finds only witnessed names and checks both endpoints and time of a link", async () => {
  insert("first");
  insert("last", "inbox:blue", end, "Shipped.");
  insert("hidden", "private");
  insert("tomorrow");
  link("first", "last");
  link("first", "hidden");
  link("first", "tomorrow", new Date(untilMs + 1).toISOString());
  for (const [id, name] of [
    ["maya", "Maya"],
    ["jamie", "Jamie"],
  ] as const) {
    db.prepare(
      `INSERT INTO people(id,canonical_name,source,first_seen,last_seen,created_at,updated_at)
      VALUES (?,?,'sample',?,?,?,?)`,
    ).run(id, name, start, start, start, start);
    db.prepare(
      "INSERT INTO document_people(document_id,person_id,role) VALUES ('first',?,'author')",
    ).run(id);
  }
  const execute = createInvestigationTools(db)(scope);
  expect(await execute("find_people", { query: "Jamie" })).toEqual(blocked);
  expect(await execute("find_people", { query: "maya" })).toMatchObject({
    rows: [{ id: "maya", name: "Maya", document_id: "first" }],
  });
  expect(await execute("related", { id: "hidden" })).toEqual(blocked);
  expect(await execute("related", { id: "first" })).toMatchObject({
    document_ids: ["first", "last"],
    rows: [{ id: "last" }],
  });
  expect(await execute("related", { id: "last" })).toMatchObject({
    document_ids: ["last", "first"],
    rows: [{ id: "first" }],
  });
});

it("rejects unknown tools and scope overrides, treats query syntax literally and clips long bodies", async () => {
  insert("long", "inbox:red", start, "A".repeat(8000) + "tail");
  const execute = createInvestigationTools(db)(scope);
  await expect(execute("run_sql", {})).rejects.toThrow("Invalid investigation");
  await expect(execute("search", { query: "x", sources: ["private"] })).rejects.toThrow(
    "Invalid investigation",
  );
  await expect(execute("analytics", { group_by: "other" })).rejects.toThrow(
    "Invalid investigation",
  );
  expect(await execute("search", { query: "%" })).toEqual(blocked);
  expect(await execute("open_document", { id: "long" })).toMatchObject({
    rows: [{ text: "A".repeat(8000) }],
    partial: true,
  });
});

it("uses the same scoped reads through the real io worker as on a direct handle", async () => {
  insert("a");
  insert("b", "private");
  const scheduler = new Scheduler({ enablePreemption: false });
  scheduler.registerRunner(
    new IoTaskRunner({
      gatewayDbPath: path,
      heartbeatIntervalMs: 1000,
      heartbeatWarnGapMs: 10000,
      workerUrl: new URL("../workers/io-worker.ts", import.meta.url),
      workerExecArgv: ["--import", new URL("../workers/register-tsx.mjs", import.meta.url).href],
    }),
  );
  try {
    await scheduler.start();
    const worker = createInvestigationTools(db, ioGateFromScheduler(scheduler))(scope);
    const local = createInvestigationTools(db)(scope);
    for (const [tool, args] of [
      ["search", { query: "delivery" }],
      ["open_document", { id: "b" }],
      ["analytics", { group_by: "source" }],
    ] as const)
      expect(await worker(tool, args)).toStrictEqual(await local(tool, args));
  } finally {
    await scheduler.dispose();
  }
}, 30000);

it("serializes the document allowance and refuses results when access changes during a read", async () => {
  insert("visible");
  let excluded: string[] = [];
  const execute = createInvestigationTools(db, undefined, () => excluded)(scope);
  const pending = execute("open_document", { id: "visible" });
  const overlapping = execute("open_document", { id: "visible" });
  excluded = ["inbox"];
  await expect(pending).rejects.toThrow("Investigation access changed");
  await expect(overlapping).rejects.toThrow("Invalid investigation tool call");
});

it("investigates from a search hit through a link and a document read without seeing hidden evidence", async () => {
  insert("first");
  insert("second", "inbox:blue", end, "Reference 154 accepted.");
  insert("private", "inbox-archive", start, "Reference 999 accepted.");
  link("first", "second");
  link("first", "private");
  const calls = [
    { tool: "search", args: { query: "Maya" } },
    { tool: "find_people", args: { query: "Maya" } },
    { tool: "related", args: { id: "first" } },
    { tool: "open_document", args: { id: "second" } },
    { tool: "analytics", args: { group_by: "source" } },
  ];
  let turn = 0;
  const verdict = { decision: "matched", supporting_doc_ids: ["first", "second"] };
  const result = await investigate(
    { ...scope, tools: calls.map((call) => call.tool), budget: { tool_calls: 5, tokens: 50000 } },
    "Has the order been accepted?",
    createInvestigationTools(db),
    async (prompt) => {
      expect(prompt).not.toContain("999");
      expect(prompt).not.toContain("inbox-archive");
      if (turn === 1) expect(prompt).toContain("Maya confirms the order.");
      if (turn === 3) expect(prompt).toContain('"id":"second"');
      if (turn === 4) expect(prompt).toContain("Reference 154 accepted.");
      if (turn === 5) expect(prompt).toContain('"group":"inbox:blue"');
      return JSON.stringify(calls[turn++] ?? verdict);
    },
  );
  expect(JSON.parse(result)).toEqual(verdict);
  expect(turn).toBe(6);
});

it("searches separated terms only on request and only in one visible document", async () => {
  insert("eligible", "inbox:red", start, "Festival tickets are now available");
  insert("elsewhere", "inbox:blue", start, "Festival available");
  insert("partial", "inbox:red", start, "Festival tickets");
  const execute = createInvestigationTools(db)({ ...scope, sources: ["inbox:red"] });
  expect(await execute("search", { query: "festival available" })).toEqual(blocked);
  expect(await execute("search", { query: "Festival  AVAILABLE", match: "all" })).toMatchObject({
    document_ids: ["eligible"],
    partial: true,
  });
  await expect(execute("search", { query: "Festival available", match: "any" })).rejects.toThrow(
    "Invalid investigation tool call",
  );
});
