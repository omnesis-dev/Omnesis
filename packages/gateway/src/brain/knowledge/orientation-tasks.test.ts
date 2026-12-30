// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { createOpenLoop, updateOpenLoop, type CreateOpenLoopInput } from "../storage/open-loops.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { orientationWindow } from "./orientation-clock.js";
import { createOrientationDeadlineIndex } from "./orientation-index.js";
import { withKnowledgeLookups } from "./read-lookups.js";
import { knowledgeNodeFence } from "./storage-fence.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { matchWorldChanges } from "./world-routing.js";
import { convertKnowledgeOwner } from "./owner-adapters.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { taskCandidates } from "./orientation-tasks.js";
import { recordStatements, queryPlan } from "./test-utils.js";
import type Database from "better-sqlite3";
import type { OrientationWindow } from "./orientation-types.js";

let db: Database.Database;
const day = "2026-03-08";
const now = Date.parse(day + "T12:00:00Z");
beforeEach(() => {
  db = createFreshTestMemoryDatabase();
  createOrientationDeadlineIndex(db);
});
afterEach(() => db.close());

function createTask(id: string, patch: Partial<CreateOpenLoopInput> = {}) {
  return createOpenLoop(
    db,
    {
      id,
      title: "Prepare sample " + id,
      confidence: 1,
      importance: 0.8,
      createdByRun: "task_fixture",
      origin: "user",
      deadline: day,
      ...patch,
    },
    now,
  );
}
const request = {
  now,
  timeZone: "America/New_York",
  excludedSources: [],
  tasks: true,
  query: "",
  rootMaxChars: 0,
};
const window = orientationWindow(request);
function read(options: Partial<OrientationWindow> = {}) {
  return taskCandidates(db, { ...window, ...options }, () => {});
}

it("separates plans, deadlines and calendar precision, including a deadline on another civil date", () => {
  createTask("sample", { deadline: { type: "by", date: "2026-03-09" }, scheduledFor: day });
  createTask("tonight", { deadline: "2026-03-09T03:15:00Z" });
  createTask("midnight", { deadline: "2026-03-09T04:00:00Z" });
  createTask("vague", { deadline: { type: "approximate", date: day } });
  createTask("if", { deadline: { type: "by", date: day, note: "If the permit arrives" } });
  createTask("month", { deadline: null, scheduledFor: "2026-03" });
  createTask("miss", { deadline: "2026-02-30" });
  expect(read()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "task",
        at: window.todayStart,
        allDay: true,
        refs: ["loop:sample"],
      }),
      expect.objectContaining({
        kind: "deadline",
        at: window.weekEnd - 45 * 60000,
        allDay: false,
        refs: ["loop:tonight"],
      }),
    ]),
  );
  expect(read()).toHaveLength(2);
});

it("changes on acceptance, a new unresolved proposal, and closure, even with no knowledge mirror", () => {
  createTask("seal", { origin: "brain" });
  createTask("note", { origin: "note", state: "snoozed" });
  expect(read()).toEqual([]);
  updateOpenLoop(db, "seal", { accepted: true }, now);
  expect(read()).toMatchObject([{ kind: "deadline", status: "open, due", refs: ["loop:seal"] }]);
  expect(read({ tasks: false })).toEqual([]);
  expect(read({ excludedSources: [OPEN_LOOP_SOURCE_ID] })).toEqual([]);
  updateOpenLoop(
    db,
    "seal",
    {
      proposedChange: {
        kind: "complete",
        reason: "Check dispatch",
        evidence: [],
        runId: "task_fixture",
        proposedAt: now,
      },
    },
    now,
  );
  expect(read()).toEqual([]);
  updateOpenLoop(db, "seal", { proposedChange: null }, now);
  expect(read()).toHaveLength(1);
  updateOpenLoop(db, "seal", { state: "done" }, now);
  expect(read()).toEqual([]);
});

it("omits missing sources, tombstoned owners, malformed and unresolvable inputs", () => {
  createTask("missing", { docs: ["no_record"] });
  createTask("corrupt", { scheduledFor: day });
  db.exec("UPDATE open_loops SET deadline_json='broken' WHERE id='corrupt'");
  createTask("live");
  createTask("removed");
  db.exec("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES ('removed',123)");
  createOrientationDeadlineIndex(db);
  expect(read()).toMatchObject([{ refs: ["loop:live"] }]);
});

it("seeks current work before filling the week even after a long closed or earlier backlog", () => {
  for (let n = 0; n < 60; n++) {
    createTask("earlier_" + n, { deadline: "2026-03-03", scheduledFor: "2026-03-03" });
    createTask("complete_" + n, { state: "done", scheduledFor: day, importance: 1 });
  }
  createTask("now", { scheduledFor: day, deadline: null });
  createTask("urgent", { deadline: { type: "on_day", date: day } });
  createTask("late", { deadline: "2026-03-09T03:15:00Z" });
  createTask("early", { deadline: { type: "by", date: "2026-03-07T23:30:00-06:00" } });
  createTask("next", { deadline: "2026-03-09T04:00:00Z" });
  const recording = recordStatements(db);
  try {
    const refs = read().map((entry) => entry.refs[0]);
    expect(refs).toEqual(
      expect.arrayContaining(["loop:now", "loop:urgent", "loop:early", "loop:late"]),
    );
    expect(refs).not.toContain("loop:next");
    expect(new Set(refs).size).toBe(refs.length);
  } finally {
    recording.stop();
  }
  const plans = [...recording.statements]
    .filter(([sql]) => sql.includes("INDEXED BY knowledge_active"))
    .map(([sql, params]) => queryPlan(db, sql, params).join(" "));
  expect(plans.join(" ")).toContain("knowledge_active_plans");
  expect(plans.join(" ")).toContain("knowledge_active_deadlines");
  for (const plan of plans) {
    expect(plan).toContain("SEARCH open_loops");
    expect(plan).not.toContain("TEMP B-TREE");
  }
});

it("reserves today's instant even when the stored date is two labels behind across the date line", () => {
  const local = orientationWindow({
    ...request,
    timeZone: "Pacific/Kiritimati",
    now: Date.parse("2026-03-07T12:00:00Z"),
  });
  for (let i = 0; i < 20; i++) createTask("old_" + i, { deadline: "2026-03-03" });
  createTask("dispatch", { deadline: "2026-03-06T23:10:00-12:00" });
  expect(read(local)).toContainEqual(
    expect.objectContaining({
      at: local.todayStart + 70 * 60000,
      refs: ["loop:dispatch"],
    }),
  );
});

it("reserves each local day for deadlines and plans even if the padded weekend and Monday are full", () => {
  const local = orientationWindow({
    ...request,
    timeZone: "UTC",
    now: Date.parse("2026-03-02T08:00:00Z"),
  });
  for (let i = 0; i < 30; i++) {
    createTask("earlier_" + i, { deadline: "2026-02-28" });
    createTask("monday_" + i, { deadline: "2026-03-02", scheduledFor: "2026-03-02" });
  }
  createTask("near", { deadline: "2026-03-03" });
  createTask("later", { deadline: null, scheduledFor: "2026-03-07" });
  createTask("edge", { deadline: "2026-03-09T01:00:00+03:00" });
  createTask("outside", { deadline: "2026-03-09" });
  const rows = read(local);
  expect(rows.filter((row) => row.at === local.todayStart)).toHaveLength(16);
  expect(rows.filter((row) => row.at !== local.todayStart)).toMatchObject([
    { kind: "deadline", refs: ["loop:near"] },
    { kind: "task", refs: ["loop:later"] },
    { kind: "deadline", refs: ["loop:edge"], at: local.weekEnd - 2 * 3600000 },
  ]);
});

it("shows the owner's edit while its independent task waits to be mirrored", () => {
  createTask("hand");
  createTask("suggested", { origin: "brain" });
  updateOpenLoop(db, "suggested", { accepted: true }, now);
  createTask("advised", { origin: "note" });
  createTask("dependent");
  createTask("review");
  createTask("untracked");
  db.exec(`
    INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
    SELECT id,'loop',title,'','',1,1,'h','current','{}','{}',1,1 FROM open_loops WHERE id!='untracked';
    UPDATE knowledge_owner_changes SET operation='review' WHERE owner_id IN ('review','untracked');
    INSERT INTO knowledge_claims(node_id,id,text,span_start,span_end,support_logic,verification,fingerprint,meaning_revision,meaning_hash)
    VALUES ('dependent','part','Part',0,4,'all','verified','f',1,'h');
    INSERT INTO knowledge_dependencies(node_id,claim_id,ref,target_id,target_kind,relation,input_version_json)
    VALUES ('dependent','part','loop:hand','hand','node','supports','1')`);
  const title = "Move the tracing stand";
  updateOpenLoop(db, "hand", { title }, now + 1);
  // A page or an agent reading the old mirror must still see it as stale.
  expect(knowledgeNodeFence(db, "hand")).toEqual({ hidden: false, stale: true });
  expect(read()).toMatchObject([{ text: title, refs: ["loop:hand"] }]);
  db.exec("UPDATE knowledge_owner_changes SET operation='review' WHERE owner_id='hand'");
  expect(read()).toEqual([]);
  db.exec("UPDATE knowledge_owner_changes SET operation='update' WHERE owner_id='hand'");
  db.exec("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES ('hand',1)");
  expect(read()).toEqual([]);
});

it("looks up pending owner edits by ID when checking the ancestors of task highlights", () => {
  const recorded = recordStatements(db);
  try {
    knowledgeNodeFence(db, "sample");
  } finally {
    recorded.stop();
  }
  const plans = [...recorded.statements]
    .filter(([sql]) => sql.includes("FROM knowledge_owner_changes"))
    .map(([sql, params]) => queryPlan(db, sql, params).join(" "));
  expect(plans.join(" ")).toContain("knowledge_pending_owner");
});

it("omits a task with an overflowing graph, keeping independent and unmirrored tasks", () => {
  for (const id of ["assembly", "pack", "adjust", "preflight"]) createTask(id);
  db.exec(`
    INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
    SELECT id,'loop',title,'','',1,1,'h','current','{}','{}',1,1 FROM open_loops WHERE id!='preflight';
    DELETE FROM knowledge_owner_changes WHERE owner_id IN ('assembly','pack');
    UPDATE knowledge_owner_changes SET operation='review' WHERE owner_id='adjust';
    -- 64 groups of 64 leaves. Only the assembly reaches them.
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<4160)
    INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
    SELECT 'part'||i,'wiki','Diagram','','',1,1,'h','current','{}','{}',1,1 FROM seq;
    INSERT INTO knowledge_claims(node_id,id,text,span_start,span_end,support_logic,verification,fingerprint,meaning_revision,meaning_hash)
    SELECT id,'tree','Tree',0,4,'all','verified','f',1,'h' FROM knowledge_nodes
      WHERE id='assembly' OR (id LIKE 'part%' AND CAST(substr(id,5) AS INTEGER)<=64);
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<4160)
    INSERT INTO knowledge_dependencies(node_id,claim_id,ref,target_id,target_kind,relation,input_version_json)
    SELECT CASE WHEN i<=64 THEN 'assembly' ELSE 'part'||((i-65)/64+1) END,
      'tree','wiki:part'||i,'part'||i,'node','supports','1' FROM seq`);
  expect(knowledgeNodeFence(db, "assembly")).toEqual({ hidden: false, stale: false });
  expect(
    read()
      .map((t) => t.refs[0])
      .sort(),
  ).toEqual(["loop:pack", "loop:preflight"]);
  db.exec("UPDATE knowledge_nodes SET validity='stale' WHERE id='pack'");
  expect(read().map((t) => t.refs[0])).toEqual(["loop:preflight"]);
});

it("refuses the entire task when a linked original is suppressed in its own stream", () => {
  db.exec(`
    INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,
      source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES ('ticket','fixture','board:one','stub','Reservation','Counter receipt','v1','{}',
      '2026-03-02','2026-03-02','2026-03-02','2026-03-02');
    INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
      VALUES ('fixture','board:one','stub','elsewhere',1);
  `);
  for (let i = 0; i < 16; i++) createTask("dispatch" + i, { docs: ["ticket"] });
  const prepares = vi.spyOn(db, "prepare");
  const captured = withKnowledgeLookups(db, () => read());
  expect(
    prepares.mock.calls.filter(([sql]) => sql.includes("d.source_id source,json_extract")),
  ).toHaveLength(1);
  prepares.mockRestore();
  expect(captured).toHaveLength(16);
  expect(captured[0]).toMatchObject({ refs: ["loop:dispatch0", "source:ticket"] });
  expect(read({ excludedSources: ["board"] })).toEqual([]);
  db.exec(`INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
    VALUES ('fixture','board:one','stub','',2)`);
  expect(read()).toEqual([]);
});

function challenged() {
  db.exec(`INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,
       source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES ('booking','fixture','slips:desk','order','Mosaic fitting QK805','Collect the frame today.','original','{}','2026-03-06','2026-03-06','2026-03-06','2026-03-06'),
           ('update','fixture','alerts:studio','change','Mosaic fitting QK805','Cancelled.','changed','{}','2026-03-08','2026-03-08','2026-03-08','2026-03-08');`);
  createTask("standalone");
  createTask("collect", { title: "Collect the frame QK805", docs: ["booking"], origin: "brain" });
  updateOpenLoop(db, "collect", { accepted: true }, now);
  const { node } = convertKnowledgeOwner(db, "loop", "collect", now);
  // The mirror caught up before another source reported a change.
  db.prepare("DELETE FROM knowledge_owner_changes WHERE owner_id=?").run(node.id);
  expect(read().map((r) => r.refs)).toContainEqual(["loop:collect", "source:booking"]);
  publishKnowledgeCues(db, prepareKnowledgeCues(db));
  function challengeCurrentVersion() {
    const sourceRevision = readKnowledgeSourceRevision(db, "update")!;
    const routes = matchWorldChanges(db, {
      id: "update",
      revision: sourceRevision,
      excluded: [],
      tasks: true,
    });
    expect(routes).toMatchObject([
      { nodeId: "collect", claimId: "legacy", reason: "subject_update" },
    ]);
    recordKnowledgeDiscoveryTargets(
      db,
      { sourceId: "update", sourceRevision, nodeIds: [node.id], routes },
      now + 10,
    );
  }
  challengeCurrentVersion();
  return challengeCurrentVersion;
}

it("leaves an accepted task open but pauses the deadline and original while a later record challenges it", () => {
  const reroute = challenged();
  const held = () => expect(read()).toMatchObject([{ refs: ["loop:standalone"] }]);
  const shown = () =>
    expect(read().map((r) => r.refs)).toContainEqual(["loop:collect", "source:booking"]);
  held();
  expect(db.prepare("SELECT state FROM open_loops WHERE id='collect'").pluck().get()).toBe("open");
  // A record excluded from the Brain must not change what it injects.
  expect(read({ excludedSources: ["alerts"] })).toHaveLength(2);
  db.exec("UPDATE documents SET content_hash='another' WHERE id='update'");
  shown();
  db.exec("UPDATE documents SET content_hash='changed' WHERE id='update'");
  // Same text with a different generation needs its own review.
  shown();
  reroute();
  held();
  db.exec("UPDATE knowledge_routing_hints SET disposition='defer',basis='insufficient_evidence'");
  held();
  db.exec("UPDATE knowledge_routing_hints SET disposition='preserve',basis='different_scope'");
  shown();
});

function withDependency() {
  challenged();
  for (const id of ["derived", "context"]) {
    createTask(id);
    db.prepare(
      `INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
      VALUES (?,'loop','Packing','','',1,1,'h','current','{}','{}',1,1)`,
    ).run(id);
    db.prepare("DELETE FROM knowledge_owner_changes WHERE owner_id=?").run(id);
    db.prepare(
      `INSERT INTO knowledge_claims(node_id,id,text,span_start,span_end,support_logic,verification,fingerprint,meaning_revision,meaning_hash)
      VALUES (?,'packing','Pack',0,4,'all','verified','f',1,'h')`,
    ).run(id);
    db.prepare(
      `INSERT INTO knowledge_dependencies(node_id,claim_id,ref,target_id,target_kind,relation,input_version_json)
      SELECT ?,'packing','loop:collect#claim:legacy','collect','node',?,json_quote(meaning_revision) FROM knowledge_claims
      WHERE node_id='collect' AND id='legacy'`,
    ).run(id, id === "derived" ? "supports" : "context");
  }
  return () =>
    read()
      .map((r) => r.refs[0])
      .sort();
}

it("checks a task's actual supporting claims without treating a mention as support", () => {
  const visible = withDependency();
  expect(visible()).toEqual(["loop:context", "loop:standalone"]);
  db.exec("UPDATE knowledge_routing_hints SET disposition='preserve',basis='earlier_state'");
  expect(visible()).toEqual(["loop:collect", "loop:context", "loop:derived", "loop:standalone"]);
});

it("seeks possible task challenges with the partial index", () => {
  challenged();
  const recorded = recordStatements(db);
  try {
    read();
  } finally {
    recorded.stop();
  }
  const plan = [...recorded.statements]
    .filter(([sql]) => sql.includes("AS disputed"))
    .flatMap(([sql, params]) => queryPlan(db, sql, params))
    .join(" ");
  expect(plan).toContain("knowledge_answer_routes");
  expect(plan).not.toContain("SCAN knowledge_routing_hints");
});

it("keeps a live dispute out until resolution even when the review is complete", () => {
  const visible = withDependency();
  db.exec(`UPDATE knowledge_routing_hints SET disposition='conflict',basis='marked_disputed';
    UPDATE knowledge_claims SET epistemic_status='disputed' WHERE node_id='collect';`);
  expect(visible()).toEqual(["loop:context", "loop:standalone"]);
  db.exec("UPDATE knowledge_claims SET epistemic_status='asserted' WHERE node_id='collect'");
  expect(visible()).toContain("loop:collect");
  db.exec("UPDATE knowledge_dependencies SET relation='contradicts' WHERE node_id='collect'");
  expect(visible()).toEqual(["loop:context", "loop:standalone"]);
  db.exec("UPDATE knowledge_dependencies SET relation='supports' WHERE node_id='collect'");
  expect(visible()).toHaveLength(4);
});

it("follows only sufficient witnesses of an alternative, while deletion checks still cover all inputs", () => {
  const visible = withDependency();
  db.exec(`INSERT INTO knowledge_dependencies(node_id,claim_id,ref,target_id,target_kind,relation,input_version_json)
    SELECT 'derived','packing',ref,target_id,target_kind,'supports',input_version_json
    FROM knowledge_dependencies WHERE node_id='collect';
    UPDATE knowledge_claims SET support_logic='any',witness_refs_json=json_array('source:booking') WHERE node_id='derived'`);
  expect(visible()).toEqual(["loop:context", "loop:derived", "loop:standalone"]);
  db.exec(
    "UPDATE knowledge_claims SET witness_refs_json=json_array('loop:collect#claim:legacy') WHERE node_id='derived'",
  );
  expect(visible()).toEqual(["loop:context", "loop:standalone"]);
  db.exec(`UPDATE knowledge_claims SET witness_refs_json=json_array('source:booking') WHERE node_id='derived';
           UPDATE knowledge_claims SET verification='stale' WHERE node_id='collect'`);
  expect(visible()).not.toContain("loop:derived");
});

it("does not drop an independent claim on a large page when another assertion is challenged", () => {
  const visible = withDependency();
  db.exec(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<96)
    INSERT INTO knowledge_claims(node_id,id,text,span_start,span_end,support_logic,verification,fingerprint,meaning_revision,meaning_hash)
    SELECT 'collect','other'||i,'Part',0,4,'all','verified','f',1,'h' FROM seq;
    UPDATE knowledge_dependencies SET ref='loop:collect#claim:other5' WHERE node_id='derived'`);
  expect(visible()).toEqual(["loop:context", "loop:derived", "loop:standalone"]);
  db.exec("UPDATE knowledge_claims SET epistemic_status='disputed' WHERE id='other5'");
  expect(visible()).toEqual(["loop:context", "loop:standalone"]);
});
