// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, it } from "vitest";
import { upsertDocuments } from "../../data/repositories/DocumentRepository.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { readKnowledgeAnswerChecks } from "./answer-checks.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { buildKnowledgeDocumentInput } from "./mirror.js";
import { KnowledgeQueryService } from "./query-service.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { readKnowledgeMaintenanceStatus } from "./status-snapshot.js";
import { saveKnowledgeNode } from "./storage.js";
import { ledgerScans, recordStatements } from "./test-utils.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import type { KnowledgeClaimState, SaveKnowledgeNodeInput } from "./types.js";
import type { ReconciliationMatch } from "./world-routing.js";

let db: ReturnType<typeof createFreshTestMemoryDatabase>;
const confirmed = '<claim id="stage" refs="source:programme">Rehearse in hall B.</claim>';
const question = '<claim id="time" refs="source:programme">When does rehearsal end?</claim>';
const open: KnowledgeClaimState = {
  id: "time",
  modality: "question",
  epistemicStatus: "unsupported",
};

beforeEach(() => {
  db = createFreshTestMemoryDatabase();
  const insert = db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,
       source_created_at,source_updated_at,ingested_at,updated_at)
     VALUES(?,'fixture',?,?,?,?,'v1','{}','2026-01-01','2026-01-01','2026-01-01','2026-01-01')`,
  );
  insert.run("programme", "notes:one", "draft", "Stage plan", "Rehearse in hall B.");
  insert.run("response", "inbox:two", "reply", "New venue", "The hall is unavailable.");
});
afterEach(() => db.close());

function save(overrides: Partial<SaveKnowledgeNodeInput> = {}) {
  const { node } = saveKnowledgeNode(
    db,
    {
      id: "rehearsal",
      kind: "wiki",
      title: "Lantern rehearsals",
      markdown: confirmed,
      inputVersions: { "source:programme": readKnowledgeSourceRevision(db, "programme")! },
      expectedRevision: 0,
      ...overrides,
    },
    10,
  );
  // Seed the stored verdict. The preview must still re-evaluate live proof.
  db.prepare(
    `UPDATE knowledge_claims SET verification='verified',verifier=?
      WHERE node_id=? AND modality!='question'`,
  ).run(CONTEXTUAL_VERIFIER, node.id);
  upsertDocuments(db, [buildKnowledgeDocumentInput(node)]);
}

function lead(reason: ReconciliationMatch["reason"], claimId = "stage") {
  recordKnowledgeDiscoveryTargets(
    db,
    {
      sourceId: "response",
      sourceRevision: readKnowledgeSourceRevision(db, "response")!,
      nodeIds: ["rehearsal"],
      routes: [{ nodeId: "rehearsal", kind: "wiki", claimId, revision: 1, reason }],
    },
    20,
  );
}

function inspect(excluded: string[] = [], id = "rehearsal", now = 30) {
  const result = readKnowledgeAnswerChecks(db, id, now, excluded);
  if (result === "stale") throw new Error("A first page cannot have a stale cursor");
  return result;
}

it("separates searchable cues, possible replies and proof across edits", () => {
  save({ markdown: confirmed + "\n" + question, claims: [open] });
  expect(inspect()).toStrictEqual({
    revision: 1,
    applyingReview: false,
    index: { state: "pending", cues: null },
    checks: [
      { claimId: "stage", result: "qualified" },
      { claimId: "time", result: "open_question" },
    ],
    hasOpenQuestions: true,
    truncated: false,
  });
  const work = prepareKnowledgeCues(db);
  expect(work[0]!.keys.length).toBeGreaterThan(0);
  publishKnowledgeCues(db, work);
  expect(inspect()?.index).toEqual({ state: "indexed", cues: work[0]!.keys.length });
  expect(readKnowledgeMaintenanceStatus(db).cueQueue).toEqual({ pending: 0, truncated: false });
  lead("open_question", "time");
  expect(inspect()?.checks[1]).toStrictEqual({
    claimId: "time",
    result: "open_question",
    reason: "open_question",
    sourceId: "response",
  });
  expect(inspect(["inbox"])?.checks[1]).toStrictEqual({ claimId: "time", result: "open_question" });
  save({ title: "Paper lantern rehearsals", expectedRevision: 1 });
  expect(inspect()).toMatchObject({
    revision: 2,
    index: { state: "pending", cues: null },
    hasOpenQuestions: false,
  });
});

it.each(["linked_evidence", "subject_update"] as const)(
  "links the live %s reason to its readable document without assigning it authority",
  (reason) => {
    save();
    lead(reason);
    db.exec("UPDATE knowledge_routing_hints SET disposition='defer',result_revision=1");
    const recorder = recordStatements(db);
    const preview = inspect();
    recorder.stop();
    expect(preview?.checks).toStrictEqual([
      { claimId: "stage", result: "check_updates", reason, sourceId: "response" },
    ]);
    expect(JSON.stringify(preview)).not.toMatch(/programme|hall|venue|inbox|notes/i);
    expect(
      ledgerScans(db, recorder.statements, ["knowledge_routing_hints", "knowledge_cues"]),
    ).toEqual([]);
    expect(inspect(["inbox:two"])?.checks).toStrictEqual([{ claimId: "stage", result: "unknown" }]);
    db.exec("UPDATE knowledge_routing_hints SET disposition='preserve',basis='earlier_state'");
    expect(inspect()?.checks).toStrictEqual([{ claimId: "stage", result: "qualified" }]);
    db.exec("UPDATE knowledge_routing_hints SET disposition='defer',basis=NULL");
    db.exec("UPDATE documents SET content_hash='v2' WHERE id='response'");
    expect(inspect()?.checks).toStrictEqual([{ claimId: "stage", result: "qualified" }]);
  },
);

it.each(["title", "metadata"])(
  "withholds an oversized %s without turning a live challenge into proof",
  (field) => {
    save({ markdown: confirmed + "\n" + question, claims: [open] });
    const title = field === "title" ? "é".repeat(2049) : "New venue";
    const metadata = field === "metadata" ? JSON.stringify({ memo: "x".repeat(16_384) }) : "{}";
    const update = db.prepare("UPDATE documents SET title=?,metadata=? WHERE id=?");
    update.run(title, metadata, "response");
    lead("linked_evidence");
    lead("open_question", "time");
    const result = inspect();
    expect(result?.checks).toStrictEqual([
      { claimId: "stage", result: "unknown" },
      { claimId: "time", result: "open_question" },
    ]);
    expect(result).toMatchObject({ incomplete: true, truncated: true, hasOpenQuestions: true });
    update.run(title, metadata, "programme");
    save({ expectedRevision: 1 });
    expect(inspect()).toBeNull();
  },
);

it("keeps a deferred challenge through reproof and renaming, only while the original is live", () => {
  save();
  lead("linked_evidence");
  const markdown = confirmed.replace("Rehearse in hall B.", "Meet in hall B for rehearsal.");
  save({ markdown, expectedRevision: 1 });
  db.exec(`UPDATE knowledge_routing_hints
    SET disposition='defer',basis='unattributed_change',result_revision=2`);
  const challenged = {
    claimId: "stage",
    result: "check_updates",
    reason: "linked_evidence",
    sourceId: "response",
  };
  const qualified = { claimId: "stage", result: "qualified" };
  expect(inspect()?.checks).toStrictEqual([challenged]);
  save({ markdown, expectedRevision: 2 });
  save({ markdown, title: "Evening rehearsals", expectedRevision: 3 });
  expect(inspect()?.checks).toStrictEqual([challenged]);
  expect(inspect(["inbox"])?.checks).toStrictEqual([{ claimId: "stage", result: "unknown" }]);
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('inbox:two',31)");
  expect(inspect()?.checks).toStrictEqual([qualified]);
  db.exec("DELETE FROM removed_sources WHERE id='inbox:two'");
  expect(inspect()?.checks).toStrictEqual([challenged]);
  db.exec(`INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
    SELECT provider_id,source_id,external_id,stream_id,32 FROM documents WHERE id='response'`);
  expect(inspect()?.checks).toStrictEqual([qualified]);
  db.exec("DELETE FROM removed_documents WHERE source_id='inbox:two'");
  expect(inspect()?.checks).toStrictEqual([challenged]);
  save({ expectedRevision: 4 });
  expect(inspect()?.checks).toStrictEqual([qualified]);
});

it("withholds the challenge link while the current proof relies on that exact reply", () => {
  save();
  lead("linked_evidence");
  save({
    markdown: confirmed.replace("source:programme", "source:response"),
    inputVersions: { "source:response": readKnowledgeSourceRevision(db, "response")! },
    expectedRevision: 1,
  });
  expect(inspect()?.checks).toStrictEqual([{ claimId: "stage", result: "qualified" }]);
  save({ expectedRevision: 2 });
  expect(inspect()?.checks).toStrictEqual([
    { claimId: "stage", result: "check_updates", reason: "linked_evidence", sourceId: "response" },
  ]);
});

it("reports an expired prerequisite only for the affected overview claim", () => {
  save({ claims: [{ id: "stage", validUntil: 40 }] });
  const ref = "wiki:rehearsal#claim:stage";
  save({
    kind: "root",
    id: "overview",
    markdown: `<claim id="plan" refs="${ref}">Use hall B.</claim>\n${confirmed}`,
    inputVersions: { [ref]: 1, "source:programme": readKnowledgeSourceRevision(db, "programme")! },
  });
  const root = (now: number) => inspect([], "overview", now);
  expect(root(39)?.checks[0]).toEqual({ claimId: "plan", result: "qualified" });
  expect(root(40)).toMatchObject({
    index: { state: "not_applicable", cues: null },
    checks: [
      { claimId: "plan", result: "check_dates" },
      { claimId: "stage", result: "qualified" },
    ],
  });
  lead("linked_evidence");
  expect(root(39)?.checks[0]).toStrictEqual({ claimId: "plan", result: "check_updates" });
  expect(readKnowledgeAnswerChecks(db, "overview", 39, ["notes"])).toBeNull();
});

it("hides nested claims and live challenges while their originals await removal", () => {
  save();
  const ref = "wiki:rehearsal#claim:stage";
  save({
    kind: "root",
    id: "overview",
    markdown: `<claim id="plan" refs="${ref}">Use hall B.</claim>`,
    inputVersions: { [ref]: 1 },
  });
  lead("linked_evidence");
  expect(inspect([], "overview")?.checks[0]?.result).toBe("check_updates");
  expect(inspect()?.checks[0]?.sourceId).toBe("response");
  db.exec(`INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at)
    VALUES('purge','source','response','deleted',31)`);
  expect(inspect()?.checks[0]?.sourceId).toBeUndefined();
  db.exec("INSERT INTO removed_sources(id,removed_at) VALUES('notes:one',32)");
  expect(inspect([], "overview")).toBeNull();
  expect(inspect()).toBeNull();
});

const linked = '<claim id="plan" refs="wiki:rehearsal#claim:stage">## Venue\n\nUse hall B.</claim>';
const standalone =
  '<claim id="reply" refs="source:response">## Notices\n\nThe hall is unavailable.</claim>';

it("keeps a wiki with an excluded original private even across independent headings", () => {
  save({
    markdown: confirmed.replace("Rehearse", "## Schedule\n\nRehearse") + "\n\n" + standalone,
    inputVersions: {
      "source:programme": readKnowledgeSourceRevision(db, "programme")!,
      "source:response": readKnowledgeSourceRevision(db, "response")!,
    },
  });
  expect(inspect()?.checks).toHaveLength(2);
  expect(inspect(["notes"])).toBeNull();
  expect(inspect(["inbox"])).toBeNull();
});

function overview(markdown = linked + "\n\n" + standalone, claims?: KnowledgeClaimState[]) {
  save();
  save({
    kind: "root",
    id: "overview",
    markdown,
    claims,
    inputVersions: {
      "wiki:rehearsal#claim:stage": 1,
      "source:response": readKnowledgeSourceRevision(db, "response")!,
      ...(markdown.includes("source:programme")
        ? { "source:programme": readKnowledgeSourceRevision(db, "programme")! }
        : {}),
    },
  });
}

it("checks an independent part of a readable overview without disclosing unavailable inputs or leads", () => {
  overview();
  expect(inspect([], "overview")?.checks).toHaveLength(2);
  const partial = {
    revision: 1,
    standaloneOnly: true,
    incomplete: true,
    truncated: true,
    applyingReview: false,
    hasOpenQuestions: null,
    index: { state: "not_applicable", cues: null },
    checks: [{ claimId: "reply", result: "qualified" }],
  };
  expect(inspect(["notes"], "overview")).toStrictEqual(partial);
  expect(inspect(["notes", "inbox"], "overview")).toBeNull();
  db.exec(`INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at)
    VALUES('purge','source','programme','deleted',31)`);
  expect(inspect([], "overview")).toStrictEqual(partial);
  recordKnowledgeDiscoveryTargets(
    db,
    {
      sourceId: "programme",
      sourceRevision: readKnowledgeSourceRevision(db, "programme")!,
      nodeIds: ["overview"],
      routes: [
        {
          nodeId: "overview",
          kind: "root",
          claimId: "reply",
          revision: 1,
          reason: "linked_evidence",
        },
      ],
    },
    40,
  );
  expect(inspect([], "overview", 42)).toStrictEqual({
    ...partial,
    checks: [{ claimId: "reply", result: "unknown" }],
  });
  db.exec("UPDATE knowledge_nodes SET revision=revision+1 WHERE id='overview'");
  expect(inspect([], "overview", 43)).toBeNull();
});

it("keeps direct checks when a linked page exceeds the inspection budget, without widening the walk", () => {
  overview();
  db.exec(`WITH RECURSIVE entries(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM entries WHERE n<1024)
    INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,
      source_created_at,source_updated_at,ingested_at,updated_at)
    SELECT 'flyer-' || n,'fixture','notes:one','flyer-' || n,'Programme','Stage plan','v1','{}',
        '2026-01-01','2026-01-01','2026-01-01','2026-01-01' FROM entries;
    INSERT INTO knowledge_dependencies(node_id,claim_id,ref,target_kind,target_id,relation,input_version_json)
    SELECT 'rehearsal','stage','source:' || id,'source',id,'context','"v1"' FROM documents
      WHERE id LIKE 'flyer-%'`);
  expect(inspect([], "overview")).toMatchObject({
    standaloneOnly: true,
    checks: [{ claimId: "reply", result: "qualified" }],
  });
  db.exec(
    "UPDATE knowledge_claims SET span_end=span_end-1 WHERE node_id='overview' AND id='reply'",
  );
  expect(inspect([], "overview")).toBeNull();
});

it.each([
  ["shared heading", linked + "\n\n" + standalone.replace("## Notices\n\n", "")],
  ["nested assertion", linked.replace("</claim>", "\n\n" + standalone + "</claim>")],
  [
    "shared input",
    linked +
      "\n\n" +
      standalone.replace("source:response", "source:response wiki:rehearsal#claim:stage"),
  ],
])("leaves no standalone verdict for a %s with hidden context", (_, markdown) => {
  overview(markdown);
  expect(inspect(["notes"], "overview")).toBeNull();
});

it.each(["wiki:rehearsal#claim:stage", "source:programme"])(
  "withholds unavailable context or an unchosen alternative from %s",
  (ref) => {
    const markdown =
      linked + "\n\n" + standalone.replace("source:response", "source:response " + ref);
    overview(markdown, [{ id: "reply", relations: { [ref]: "context" } }]);
    expect(inspect(["notes"], "overview")).toBeNull();
    db.exec(`UPDATE knowledge_claims SET support_logic='any', witness_refs_json='["source:response"]'
    WHERE node_id='overview' AND id='reply';
    UPDATE knowledge_dependencies SET relation='supports' WHERE node_id='overview'`);
    expect(inspect(["notes"], "overview")).toBeNull();
  },
);

it("requires a readable, synchronized projection even if the editor has a stored verdict", () => {
  save();
  expect(inspect(["notes"])).toBeNull();
  expect(inspect(["notes:other"])?.checks[0]?.result).toBe("qualified");
  db.exec("UPDATE knowledge_nodes SET revision=revision+1");
  expect(inspect()).toBeNull();
  db.exec("UPDATE knowledge_nodes SET revision=revision-1,fields_json='{\"withdrawn\":true}'");
  expect(inspect()).toBeNull();
});

function longPage(count: number) {
  const ids = Array.from({ length: count }, (_, i) => "section-" + (count - i));
  const claims = ids.map((id) => confirmed.replace('id="stage"', `id="${id}"`));
  return { ids, markdown: [...claims, question].join("\n") };
}

it("applies the heading fence beyond the batch and never continues a cursor into a limited result", async () => {
  const direct = Array.from({ length: 18 }, (_, i) =>
    standalone.replace('id="reply"', 'id="reply-' + i + '"').replace("## Notices", "## Board " + i),
  );
  // A hidden assertion beyond the first batch shares the first heading.
  overview([...direct, linked.replace("## Venue", "## Board 0")].join("\n\n"));
  const query = new KnowledgeQueryService(db);
  const first = await query.answerChecks("overview", 30, []);
  expect(first.nextCursor).toBeTruthy();
  await expect(
    query.answerChecks("overview", 31, ["notes"], first.nextCursor),
  ).rejects.toMatchObject({ status: 404 });
  const partial = await query.answerChecks("overview", 31, ["notes"]);
  expect(partial.checks.map((row) => row.claimId)).toEqual(
    Array.from({ length: 16 }, (_, i) => "reply-" + (i + 1)),
  );
  expect(partial.standaloneOnly).toBe(true);
  expect(partial).not.toHaveProperty("nextCursor");
});

it("walks one revision in document order and checks live evidence beyond the first batch", async () => {
  const { ids, markdown } = longPage(32);
  save({ markdown, claims: [open] });
  const query = new KnowledgeQueryService(db);
  const first = await query.answerChecks("rehearsal", 30, []);
  expect(first).toMatchObject({ truncated: true, hasOpenQuestions: null });
  expect(first).not.toHaveProperty("incomplete");
  expect(first.checks.map((row) => row.claimId)).toEqual(ids.slice(0, 16));
  expect(Buffer.from(first.nextCursor!, "base64url").toString()).not.toMatch(
    /section-|programme|rehearsal|hall B/,
  );
  // A reply can arrive between requests without changing the wiki revision.
  lead("open_question", "time");
  const recorder = recordStatements(db);
  const second = await query
    .answerChecks("rehearsal", 31, [], first.nextCursor)
    .finally(recorder.stop);
  expect(ledgerScans(db, recorder.statements, ["knowledge_claims", "knowledge_cues"])).toEqual([]);
  expect(second.checks.map((row) => row.claimId)).toEqual(ids.slice(16));
  expect(second).toMatchObject({ revision: 1, truncated: true, hasOpenQuestions: null });
  const last = await query.answerChecks("rehearsal", 32, [], second.nextCursor);
  expect(last).toMatchObject({
    revision: 1,
    truncated: false,
    hasOpenQuestions: true,
    checks: [
      { claimId: "time", result: "open_question", reason: "open_question", sourceId: "response" },
    ],
  });
  expect(last).not.toHaveProperty("nextCursor");
});

it("binds each cursor to its page, anchor and revision, with fresh exclusion checks", async () => {
  const { markdown } = longPage(16);
  save({ markdown, claims: [open] });
  const query = new KnowledgeQueryService(db);
  const { nextCursor } = await query.answerChecks("rehearsal", 30, []);
  expect(nextCursor).toBeTruthy();
  await expect(query.answerChecks("other", 31, [], nextCursor)).rejects.toMatchObject({
    status: 400,
  });
  await expect(query.answerChecks("rehearsal", 31, [], "invalid")).rejects.toMatchObject({
    status: 400,
  });
  await expect(query.answerChecks("rehearsal", 31, ["notes"], nextCursor)).rejects.toMatchObject({
    status: 404,
  });
  // Reused row locators must never address a different claim in the same revision.
  db.exec(`
    UPDATE knowledge_claims SET rowid=rowid+100 WHERE node_id='rehearsal';
    UPDATE knowledge_claims SET rowid=(
      SELECT rowid-100 FROM knowledge_claims WHERE node_id='rehearsal' AND id='section-1'
    ) WHERE node_id='rehearsal' AND id='time';
  `);
  await expect(query.answerChecks("rehearsal", 32, [], nextCursor)).rejects.toMatchObject({
    code: "STALE_PAGE_CURSOR",
  });
  const restart = await query.answerChecks("rehearsal", 33, []);
  save({ markdown, claims: [open], expectedRevision: 1, title: "Revised programme" });
  await expect(query.answerChecks("rehearsal", 34, [], restart.nextCursor)).rejects.toMatchObject({
    status: 409,
    code: "STALE_PAGE_CURSOR",
  });
});

it("distinguishes a full last batch from evidence that exceeded the read budget", () => {
  const { markdown } = longPage(15);
  save({ markdown, claims: [open] });
  const full = inspect();
  expect(full?.checks).toHaveLength(16);
  expect(full?.truncated).toBe(false);
  expect(full).not.toHaveProperty("nextCursor");
  db.prepare("UPDATE documents SET content=? WHERE id='programme'").run("x".repeat(131_073));
  save({ expectedRevision: 1 });
  const limited = inspect();
  expect(limited).toMatchObject({
    checks: [{ claimId: "stage", result: "unknown" }],
    truncated: true,
    incomplete: true,
    hasOpenQuestions: null,
  });
  expect(limited).not.toHaveProperty("nextCursor");
});

it("distinguishes exactly 100 pending index entries from a larger rebuild", () => {
  function addPage(id: number) {
    saveKnowledgeNode(
      db,
      {
        id: `notes-${id}`,
        kind: "wiki",
        title: `Program ${id}`,
        markdown: "Stage plan",
        expectedRevision: 0,
        inputVersions: {},
      },
      id + 1,
    );
  }
  for (let id = 0; id < 100; id++) addPage(id);
  expect(readKnowledgeMaintenanceStatus(db).cueQueue).toEqual({ pending: 100, truncated: false });
  addPage(100);
  expect(readKnowledgeMaintenanceStatus(db).cueQueue).toEqual({ pending: 100, truncated: true });
});
