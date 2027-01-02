// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  convertToolsToCodexDynamicTools,
  convertToolsToResponses,
  toolInputJsonSchema,
} from "@omnesis/agent";
import { convertToolsToMcp } from "@omnesis/agent/src/claude-code-backend.js";
import { convertToolsToOpenAI } from "@omnesis/agent/src/http-backend.js";
import { createLogger } from "@omnesis/core";
import { outcomeProposal, prepareOutcomeRecordContext } from "../record-check/outcome-context.js";
import { captureOutcomeWriteFence } from "../storage/outcome-write-fence.js";
import { RECORD_CHECK_RUBRIC_VERSION } from "../record-check/rubric.js";
import {
  createTemporalAnnotationTables,
  markTemporalAnnotationsRefilePresented,
} from "../../enrichment/temporal-annotations/storage.js";
import { createBriefsStorageTables } from "../storage/schema.js";
import { createOpenLoop, getOpenLoop } from "../storage/open-loops.js";
import { createDecisionPayloadTables } from "../decision-payload.js";
import { resolveBrainSettings } from "../config.js";
import { withGrantedMutationsOnly } from "../runtime/runtime.js";
import { createLabTable } from "../../lab/store.js";
import { makeOutcomeAssessment, persistOutcomeAssessment } from "./outcome-assessment.js";
import { checkKnowledgeOutcome } from "./outcome-check.js";
import { convertKnowledgeOwner } from "./owner-adapters.js";
import { buildKnowledgeTools } from "./tools.js";
import { KnowledgeDependencyReceipts } from "./dependency-receipts.js";
import { withKnowledgeSourceReadReceipts } from "./source-read-receipts.js";
import { WIKI_AUTHORING_GUIDANCE } from "./wiki-authoring.js";
import { directKnowledgeSelectionReads } from "./selection-reads.js";
import { KnowledgeEngine } from "./engine.js";
import { SOURCE_READ_PROGRESS_CHARS } from "./engine-frontier.js";
import { KnowledgeService } from "./service.js";
import { createKnowledgeTables, getKnowledgeNode } from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { proposeKnowledgeCandidate } from "./discovery.js";
import { directKnowledgeGate } from "./writer.js";
import type { RecordCheckInput } from "../record-check/check.js";
import type { ClaimedCognitionRun } from "../storage/types.js";

let db: Database.Database;
let service: KnowledgeService;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec(
    "CREATE TABLE documents(id TEXT PRIMARY KEY,content TEXT,content_hash TEXT); INSERT INTO documents VALUES('evidence','Workshop Friday.','v1')",
  );
  createBriefsStorageTables(db);
  createKnowledgeTables(db);
  service = new KnowledgeService({
    tasksEnabled: () => true,
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log: createLogger("knowledge-tools-test"),
  });
});
afterEach(() => db.close());
function run(kind: ClaimedCognitionRun["kind"], payload: unknown): ClaimedCognitionRun {
  return { id: "run", kind, payload, payloadJson: JSON.stringify(payload), attempts: 1 };
}
const context = { sessionId: "session", messageId: "message" };
it("accepts the null owner identity returned when reading a root page", async () => {
  await service.save({
    id: "root",
    kind: "root",
    title: "Current context",
    markdown: '<claim id="date" refs="source:evidence">Workshop Friday.</claim>',
    expectedRevision: 0,
    inputVersions: { "source:evidence": "v1" },
  });
  const node = service.fetch("root", true)!;
  expect(node.ownerId).toBeNull();
  const save = buildKnowledgeTools(service, { runId: "run" }).find(
    (entry) => entry.name === "knowledge_save",
  )!;
  expect(
    await save.invoke(
      {
        node: {
          id: node.id,
          kind: node.kind,
          ownerId: node.ownerId,
          title: node.title,
          markdown: node.markdown,
          expectedRevision: node.revision,
          inputVersions: { "source:evidence": "v1" },
        },
      },
      context,
    ),
  ).toMatchObject({ kind: "structured" });
  expect(getKnowledgeNode(db, "root")?.revision).toBe(2);
});
it("bounds maintenance-input paging and binds it to the tool's run and batch", async () => {
  createKnowledgeWorkTables(db);
  const log = createLogger("knowledge-tools-test");
  const engine = new KnowledgeEngine({
    db,
    service,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  const inputs = buildKnowledgeTools(service, {
    runId: "run",
    batchId: "missing-batch",
    engine,
  }).find((entry) => entry.name === "knowledge_maintenance_inputs")!;
  expect(inputs.mutates).toBe(false);
  expect(await inputs.invoke({ id: "page", limit: 33 }, context)).toMatchObject({
    kind: "error",
    code: "invalid_arguments",
  });
  expect(await inputs.invoke({ id: "page", batchId: "another-batch" }, context)).toMatchObject({
    kind: "error",
    code: "invalid_arguments",
  });
  expect(await inputs.invoke({ id: "page" }, context)).toMatchObject({ kind: "error" });
  expect(
    buildKnowledgeTools(service, { runId: "run" }).some(
      (entry) => entry.name === "knowledge_maintenance_inputs",
    ),
  ).toBe(false);
});
it("describes canonical operations and fresh reads before a terminal maintenance save", () => {
  const save = buildKnowledgeTools(service, { runId: "run" }).find(
    (entry) => entry.name === "knowledge_save",
  )!;
  expect(save.description).toContain(
    "operational mutations must succeed BEFORE this terminal save",
  );
  expect(save.description).toContain("state, deadline, retirement, and ledger changes");
  expect(save.description).toContain("knowledge_next_frontier and knowledge_fetch(editing=true)");
  expect(save.description).toContain("required canonical action is refused or incomplete");
  expect(save.description).not.toContain(WIKI_AUTHORING_GUIDANCE);
  expect(save.description).toContain("Create a synthesis page or replace a full one");
  expect(save.description).toContain("node.claimRemovals");
  expect(save.description).toContain(
    "reviewedClaimIds reports review and does not authorize removal",
  );
  expect(save.description).toContain("Every nonblank synthesis text span must be covered by tags");
});

it.each(["knowledge_save", "knowledge_edit"])(
  "keeps %s compact and explains its own revisions even when offered alone",
  (name) => {
    const handle = buildKnowledgeTools(service, { runId: "run" }).find((t) => t.name === name)!;
    const schema = toolInputJsonSchema(handle.schema);
    const definition = convertToolsToOpenAI([handle])[0]!;
    // A default definition is sent on every turn that offers the operation.
    expect(Buffer.byteLength(JSON.stringify(definition))).toBeLessThanOrEqual(12 * 1024);
    expect(definition.function.parameters).toEqual(schema);
    expect(convertToolsToCodexDynamicTools([handle])[0]!.inputSchema).toEqual(schema);
    expect(convertToolsToMcp([handle])[0]!.inputSchema).toEqual(schema);
    expect(convertToolsToResponses([handle])[0]!.parameters).toEqual(schema);
    const node = schema.properties!.node!;
    const fields = node.properties!;
    expect(node.additionalProperties).toBe(false);
    expect(fields.inputVersions?.description).toContain("knowledge_reference({ref:[");
    expect(fields.inputVersions?.description).toContain("fetch_many grants no dependency receipt");
    expect(schema.properties!.inputFingerprint?.description).toContain("editing:true");
    expect(fields.expectedRevision).toMatchObject({ type: "integer", minimum: 0 });
    if (name === "knowledge_save") {
      expect(node.required).toEqual(["id", "kind", "title", "markdown", "expectedRevision"]);
      expect(fields.expectedRevision?.description).toContain("0 for creation");
      return;
    }
    expect(node.required).toEqual(["id", "edits"]);
    expect(fields.expectedRevision?.description).toContain("latest complete editing read");
    expect(fields.expectedRevision?.description).not.toContain("creation");
    const edits = fields.edits!;
    expect(edits.description).toContain("heading, after and before");
    expect(edits.maxItems).toBe(64);
    expect(edits.items!.anyOf!.map((op) => [op.properties!.op!.enum![0], op.required])).toEqual([
      ["replace_claim", ["op", "claimId", "markdown"]],
      ["replace_section", ["op", "heading", "markdown"]],
      ["insert_section", ["op", "markdown"]],
      ["delete_section", ["op", "heading"]],
      ["replace_text", ["op", "old", "new"]],
    ]);
  },
);

it("exposes only owner-specific saves within narrowed artifact grants, without wiki/root mutation", () => {
  const scoped = buildKnowledgeTools(service, { runId: "run", scopedOwnersOnly: true });
  const digest = withGrantedMutationsOnly(
    scoped,
    run("daily", { digest: true, date: "2026-01-02" }),
  );
  expect(digest.filter((entry) => entry.mutates).map((entry) => entry.name)).toEqual([]);
  const memory = withGrantedMutationsOnly(scoped, run("verification", {}));
  expect(
    memory
      .filter((entry) => entry.mutates)
      .map((entry) => entry.name)
      .sort(),
  ).toEqual(["doc_annotation_synthesis_save", "person_annotation_synthesis_save"]);
  expect(digest.some((entry) => entry.name === "knowledge_reference")).toBe(true);
  expect(scoped.some((entry) => entry.name === "knowledge_save")).toBe(false);
  const broad = buildKnowledgeTools(service, { runId: "run" });
  expect(broad.some((entry) => entry.name === "knowledge_save")).toBe(true);
  expect(broad.some((entry) => entry.name.endsWith("_synthesis_save"))).toBe(false);
});
it("binds scoped saves to an existing canonical owner and rejects kind or field escalation", async () => {
  createOpenLoop(
    db,
    {
      id: "notice",
      createdByRun: "run",
      title: "Workshop",
      description: "Workshop Friday.",
      state: "open",
      importance: 0.5,
      confidence: 0.7,
      docs: ["evidence"],
    },
    1,
  );
  const tool = buildKnowledgeTools(service, { runId: "run", scopedOwnersOnly: true }).find(
    (entry) => entry.name === "loop_synthesis_save",
  )!;
  const input = {
    id: "notice",
    title: "Workshop",
    markdown: '<claim id="date" refs="source:evidence">Workshop Friday.</claim>',
    expectedRevision: 0,
    inputVersions: { "source:evidence": "v1" },
  };
  expect(await tool.invoke({ ...input, kind: "wiki" }, context)).toMatchObject({
    kind: "error",
    code: "invalid_arguments",
  });
  expect(
    await tool.invoke({ ...input, canonicalFields: { state: "dismissed" } }, context),
  ).toMatchObject({ kind: "error", code: "invalid_arguments" });
  expect(await tool.invoke({ ...input, id: "missing" }, context)).toMatchObject({
    kind: "error",
    code: "reference_invalid",
  });
  expect(await tool.invoke(input, context)).toMatchObject({ kind: "structured" });
  expect(getKnowledgeNode(db, "notice")).toMatchObject({ kind: "loop", ownerId: "notice" });
  expect(getKnowledgeNode(db, "notice")?.markdown).toContain("<claim");
  expect(getOpenLoop(db, "notice")).toMatchObject({
    description: "Workshop Friday.",
    state: "open",
  });
});
it("offers no scoped synthesis save for observations", () => {
  const names = buildKnowledgeTools(service, { runId: "run", scopedOwnersOnly: true }).map(
    (entry) => entry.name,
  );
  expect(names.filter((name) => name.endsWith("_synthesis_save")).sort()).toEqual([
    "doc_annotation_synthesis_save",
    "loop_synthesis_save",
    "person_annotation_synthesis_save",
  ]);
});

it("rejects missing and blank maintenance fingerprints before consulting the engine", async () => {
  createKnowledgeWorkTables(db);
  db.exec(
    "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','run','fingerprint','routine','running',1,1)",
  );
  const log = createLogger("knowledge-tools-test");
  const engine = new KnowledgeEngine({
    db,
    service,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  const saveNode = vi.spyOn(engine, "saveNode");
  const preflight = vi.spyOn(engine, "preflightSaveNode");
  const save = buildKnowledgeTools(service, { runId: "run", batchId: "batch", engine }).find(
    (entry) => entry.name === "knowledge_save",
  )!;
  const node = {
    id: "workshop",
    kind: "wiki",
    title: "Workshop",
    markdown: '<claim id="date" refs="source:evidence">Workshop Friday.</claim>',
    expectedRevision: 1,
    inputVersions: { "source:evidence": "v1" },
  };
  for (const inputFingerprint of [undefined, "", " \t\n"]) {
    expect(await save.invoke({ node, inputFingerprint }, context)).toMatchObject({
      kind: "error",
      code: "claim_invalid",
      message: expect.stringContaining("inputFingerprint at the top level beside node"),
    });
  }
  expect(saveNode).not.toHaveBeenCalled();
  expect(preflight).not.toHaveBeenCalled();
  const recovery = /knowledge_discovery_complete.*targets/;
  expect(await save.invoke({ node }, context)).toMatchObject({
    kind: "error",
    code: "claim_invalid",
    message: expect.stringMatching(recovery),
  });
  expect(await save.invoke({ node, inputFingerprint: "stale-fingerprint" }, context)).toMatchObject(
    {
      kind: "error",
      code: "revision_conflict",
      message: expect.stringMatching(recovery),
    },
  );
  expect(preflight).toHaveBeenCalledExactlyOnceWith(
    "batch",
    "run",
    "workshop",
    "stale-fingerprint",
  );
  expect(saveNode).not.toHaveBeenCalled();
});

it.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])(
  "requires observed creation context and permits independent repairs (parallel=%s, inventory=%s)",
  async (parallel, inventory) => {
    createKnowledgeWorkTables(db);
    db.exec(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','run','fingerprint','routine','running',1,1)",
    );
    proposeKnowledgeCandidate(
      db,
      {
        id: "candidate",
        identityKey: "workshop",
        title: "Workshop",
        scope: "Planning",
        evidenceVersions: { evidence: "v1" },
      },
      1,
    );
    const log = createLogger("knowledge-tools-test");
    const engine = new KnowledgeEngine({
      db,
      service,
      writeGate: directKnowledgeGate(db),
      getSettings: () => resolveBrainSettings(),
      clock: () => 10,
      log,
      decisions: { getDecision: () => null, log, recordSpend: async () => {} },
    });
    db.exec("INSERT INTO documents VALUES('materials','Workshop materials allocated.','v2')");
    const node = {
      id: "workshop",
      kind: "wiki",
      title: "Workshop",
      markdown:
        '<claim id="date" refs="source:evidence">Workshop Friday.</claim><claim id="materials" refs="source:materials">Workshop materials allocated.</claim>',
      expectedRevision: 0,
      inputVersions: { "source:evidence": "v1", "source:materials": "v2" },
    };
    const maintenanceTools = buildKnowledgeTools(service, {
      runId: "run",
      batchId: "batch",
      engine,
      parallel,
    });
    const maintenanceSave = maintenanceTools.find((entry) => entry.name === "knowledge_save")!;
    const args = {
      node,
      candidateId: "candidate",
      creationAssessment: {
        reason: "Distinct workshop planning scope after inspecting related pages.",
        relatedPageIds: [],
      },
    };
    expect(await maintenanceSave.invoke(args, context)).toMatchObject({
      kind: "error",
      code: "revision_conflict",
    });
    await maintenanceTools
      .find((t) => t.name === "knowledge_list")!
      .invoke({ kind: "wiki", mode: inventory ? "inventory" : "directory" }, context);
    if (!inventory)
      await maintenanceTools.find((t) => t.name === "knowledge_candidates")!.invoke({}, context);
    expect(await maintenanceSave.invoke(args, context)).toMatchObject({
      kind: "structured",
    });
    expect(getKnowledgeNode(db, node.id)?.revision).toBe(1);
    const save = buildKnowledgeTools(service, { runId: "run" }).find(
      (entry) => entry.name === "knowledge_save",
    )!;
    expect(await save.invoke({ node: { ...node, expectedRevision: 1 } }, context)).toMatchObject({
      kind: "structured",
    });
    expect(getKnowledgeNode(db, node.id)?.revision).toBe(2);
  },
);

it("rejects mutations from abandoned maintenance tools and at the queued writer boundary", async () => {
  createKnowledgeWorkTables(db);
  db.exec(
    "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','run','fingerprint','routine','running',1,1)",
  );
  const tools = buildKnowledgeTools(service, { runId: "run", batchId: "batch" });
  db.exec("UPDATE knowledge_batches SET status='abandoned'");
  for (const tool of tools.filter((entry) => entry.mutates)) {
    expect(await tool.invoke({}, context)).toMatchObject({
      kind: "error",
      code: "revision_conflict",
    });
  }
  const fence = { batchId: "batch", runId: "run" };
  expect(() =>
    proposeKnowledgeCandidate(
      db,
      {
        id: "candidate",
        identityKey: "workshop",
        title: "Workshop",
        scope: "Planning",
        evidenceVersions: { evidence: "v1" },
      },
      2,
      fence,
    ),
  ).toThrow("no longer active");
  await expect(
    service.evidence(
      { documentId: "evidence", contentHash: "v1", quote: "Workshop Friday." },
      fence,
    ),
  ).rejects.toThrow("no longer active");
  expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_candidates").get()).toEqual({ n: 0 });
});

it("returns terminal frontier for abandoned maintenance while refusing page mutations", async () => {
  createKnowledgeWorkTables(db);
  db.exec(
    "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','run','fingerprint','routine','abandoned',1,1)",
  );
  const log = createLogger("knowledge-frontier-test");
  const engine = new KnowledgeEngine({
    db,
    service,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  const tools = buildKnowledgeTools(service, { runId: "run", batchId: "batch", engine });
  const frontier = tools.find((entry) => entry.name === "knowledge_next_frontier")!;
  expect(await frontier.invoke({}, context)).toMatchObject({
    kind: "structured",
    data: { done: true, interrupted: true, items: [] },
  });
  expect(
    await tools.find((entry) => entry.name === "knowledge_save")!.invoke({}, context),
  ).toMatchObject({ kind: "error", code: "revision_conflict" });
  const stolen = buildKnowledgeTools(service, {
    runId: "other-run",
    batchId: "batch",
    engine,
  }).find((entry) => entry.name === "knowledge_next_frontier")!;
  expect(await stolen.invoke({}, context)).toMatchObject({
    kind: "error",
    code: "reference_invalid",
  });
});

it("logs only a source judgement and count without changing discovery authority", async () => {
  createKnowledgeWorkTables(db);
  db.exec(
    "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','run','fingerprint','routine','running',1,1)",
  );
  const log = createLogger("knowledge-source-review-test");
  const engine = new KnowledgeEngine({
    db,
    service,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  const info = vi.spyOn(log, "info").mockImplementation(() => {});
  vi.spyOn(service.deps.log, "child").mockReturnValue(log);
  const complete = buildKnowledgeTools(service, { runId: "run", batchId: "batch", engine }).find(
    (tool) => tool.name === "knowledge_discovery_complete",
  )!;
  const args = {
    id: "source:evidence",
    inputFingerprint: "private-token",
    targets: ["private-page"],
  };
  expect(await complete.invoke({ ...args, review: "private-note" }, context)).toMatchObject({
    kind: "error",
    code: "invalid_arguments",
  });
  // A label cannot complete a source the engine never offered.
  expect(await complete.invoke({ ...args, review: "use" }, context)).toMatchObject({
    kind: "error",
    code: "revision_conflict",
  });
  expect(info).not.toHaveBeenCalled();
  const settle = vi.spyOn(engine, "completeSource").mockResolvedValue(undefined);
  for (const review of ["use", "unchanged", "wait", "unrelated", undefined]) {
    const response = await complete.invoke(review ? { ...args, review } : args, context);
    expect(response).toEqual({
      kind: "structured",
      resultType: "knowledge_discovery_complete",
      data: {
        id: args.id,
        settled: true,
        reviewedPhases: ["interpretation", "organization"],
        targetsRequested: 1,
      },
    });
    expect(settle).toHaveBeenLastCalledWith(
      "batch",
      "run",
      args.id,
      args.inputFingerprint,
      false,
      undefined,
      args.targets,
      undefined,
    );
    expect(info).toHaveBeenLastCalledWith(`Source review label=${review ?? "omitted"} targets=1`);
  }
  expect(settle).toHaveBeenCalledTimes(5);
  expect(info).toHaveBeenCalledTimes(5);
  settle.mockResolvedValueOnce("reroute");
  expect(await complete.invoke(args, context)).toMatchObject({
    kind: "error",
    code: "revision_conflict",
  });
  expect(info).toHaveBeenCalledTimes(5);
  expect(await complete.invoke({ ...args, phases: [] }, context)).toMatchObject({
    data: { settled: true, reviewedPhases: [] },
  });
});

it("bounds decorated frontier responses without acknowledging omitted temporal casualties", async () => {
  createKnowledgeWorkTables(db);
  createTemporalAnnotationTables(db);
  db.exec(
    "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','run','fingerprint','routine','running',1,1)",
  );
  db.prepare(
    "INSERT INTO temporal_annotations(id,interval_start_ms,interval_end_ms,precision,sentence,created_by_run,created_at,updated_at,invalidated_at,invalidation_cause) VALUES('casualty',1,2,'day',?,'previous',1,1,2,'content_change')",
  ).run("Fictional workshop context. ".repeat(400));
  db.exec(
    "INSERT INTO temporal_annotation_documents(annotation_id,document_id) VALUES('casualty','evidence')",
  );
  db.exec(
    "INSERT INTO documents VALUES('followup','Friday remains confirmed. Reference BK-074.','v1')",
  );
  const settings = resolveBrainSettings();
  settings.knowledge.maxFrontierChars = 3000;
  service.deps.getSettings = () => settings;
  const log = createLogger("knowledge-frontier-test");
  const engine = new KnowledgeEngine({
    db,
    service,
    writeGate: directKnowledgeGate(db),
    getSettings: () => settings,
    clock: () => 10,
    log,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  vi.spyOn(engine, "next").mockResolvedValue({
    batchId: "batch",
    done: false,
    items: ["evidence", "followup"].map((id) => ({
      review: id === "followup",
      id: "source:" + id,
      pendingClaimIds: [],
      depth: 0,
      inputFingerprint: "fingerprint",
      inputVersions: { ["source:" + id]: "v1" },
      source: {
        id,
        title: "Workshop",
        content: "Workshop Friday. Reference BK-074.",
        contentHash: "v1",
        sourceRevision: "v1",
        sourceCreatedAt: null,
        sourceUpdatedAt: null,
      },
    })),
  });
  const mark = vi.fn(async (ids: readonly string[], runId: string) =>
    markTemporalAnnotationsRefilePresented(db, ids, runId),
  );
  const tools = buildKnowledgeTools(service, {
    runId: "run",
    batchId: "batch",
    engine,
    markTemporalPresented: mark,
  });
  const response = await tools
    .find((entry) => entry.name === "knowledge_next_frontier")!
    .invoke({}, context);
  expect(response.kind, JSON.stringify(response)).toBe("structured");
  expect(JSON.stringify(response).length).toBeLessThanOrEqual(settings.knowledge.maxFrontierChars);
  expect(response).toMatchObject({
    kind: "structured",
    data: {
      compareSources: [["evidence", "followup"]],
      items: [
        { temporal: { contextOmitted: true, hasMoreInvalidated: true } },
        { source: { id: "followup" } },
      ],
    },
  });
  const next = tools.find((entry) => entry.name === "knowledge_next_frontier")!;
  expect(response).toHaveProperty("data.nextAction");
  expect(JSON.stringify(response)).not.toContain('"review":false');
  expect(response).toHaveProperty("data.items.1.review", true);
  const reserve = 2 * SOURCE_READ_PROGRESS_CHARS;
  settings.knowledge.maxFrontierChars = JSON.stringify(response).length + reserve - 1;
  const justEvidence = await next.invoke({}, context);
  expect(justEvidence).not.toHaveProperty("data.nextAction");
  expect(justEvidence).toHaveProperty("data.compareSources");
  settings.knowledge.maxFrontierChars = JSON.stringify(justEvidence).length + reserve - 1;
  const noRoom = await next.invoke({}, context);
  expect(noRoom).toMatchObject({
    data: { items: [{ source: { id: "evidence" } }, { source: { id: "followup" } }] },
  });
  expect(noRoom).not.toHaveProperty("data.compareSources");
  settings.knowledge.maxFrontierChars = JSON.stringify(noRoom).length + reserve - 50;
  const dropped = await next.invoke({}, context);
  expect(dropped).toMatchObject({ data: { items: [{ source: { id: "evidence" } }] } });
  expect(JSON.stringify(dropped)).not.toContain("followup");
  settings.knowledge.maxFrontierChars = 3000;
  expect(mark).not.toHaveBeenCalled();
  expect(
    db
      .prepare("SELECT refile_presented_run AS run FROM temporal_annotations WHERE id='casualty'")
      .get(),
  ).toEqual({ run: null });
  await tools
    .find((entry) => entry.name === "knowledge_temporal_context")!
    .invoke({ documentId: "evidence" }, context);
  expect(mark).toHaveBeenCalledWith(["casualty"], "run");
});

it("fits long frontier sources to the host envelope and preserves a usable paged retry", async () => {
  createKnowledgeWorkTables(db);
  createTemporalAnnotationTables(db);
  // Escaping doubles the serialized size, even within the 24k excerpt cap.
  const content = '"'.repeat(24_000);
  db.prepare("UPDATE documents SET content=? WHERE id='evidence'").run(content);
  const log = createLogger("knowledge-frontier-test");
  const engine = new KnowledgeEngine({
    db,
    service,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  vi.spyOn(engine, "next").mockResolvedValue({
    batchId: "batch",
    done: false,
    items: [
      {
        id: "source:evidence",
        pendingClaimIds: [],
        depth: 0,
        inputFingerprint: "fingerprint",
        inputVersions: { "source:evidence": "v1" },
        source: {
          id: "evidence",
          title: "Workshop",
          content,
          contentHash: "v1",
          sourceRevision: "v1",
          sourceCreatedAt: null,
          sourceUpdatedAt: null,
        },
      },
    ],
  });
  const next = withKnowledgeSourceReadReceipts(
    db,
    buildKnowledgeTools(service, { runId: "run", batchId: "batch", engine }),
  ).find((entry) => entry.name === "knowledge_next_frontier")!;
  const response = await next.invoke(
    {},
    {
      ...context,
      structuredReadDelivery: { maxCharacters: 45_000, stage: () => {} },
    },
  );
  expect(JSON.stringify(response).length).toBeLessThanOrEqual(45_000);
  expect(response).toMatchObject({
    data: {
      items: [
        {
          id: "source:evidence",
          inputFingerprint: "fingerprint",
          source: { contentTruncated: true },
          fetchRequired: { id: "evidence", kind: "source" },
          sourceRead: { status: "required", nextOffset: 0 },
        },
      ],
    },
  });
  createLabTable(db);
  db.exec(
    "ALTER TABLE documents ADD COLUMN source_id TEXT; ALTER TABLE documents ADD COLUMN external_id TEXT",
  );
  const enabled = vi.spyOn(service, "tasksEnabled").mockReturnValue(false);
  const withoutTasks = buildKnowledgeTools(service, {
    runId: "run",
    batchId: "batch",
    engine,
  }).find((entry) => entry.name === "knowledge_next_frontier")!;
  expect(JSON.stringify(await next.invoke({}, context))).not.toContain("open_loop_create");
  enabled.mockReturnValue(true);
  expect(JSON.stringify(await withoutTasks.invoke({}, context))).not.toContain("open_loop_create");
  const uncut = await next.invoke({}, context);
  expect(JSON.stringify(uncut)).toContain("open_loop_create");
  expect(JSON.stringify(uncut).length).toBeGreaterThan(45_000);
  expect(uncut).toMatchObject({ data: { items: [{ sourceRead: { status: "complete" } }] } });
  const settings = resolveBrainSettings();
  settings.knowledge.maxFrontierChars = JSON.stringify(uncut).length - 1;
  service.deps.getSettings = () => settings;
  for (const delivery of [undefined, { maxCharacters: 80_000, stage: () => {} }]) {
    const fitted = await next.invoke({}, { ...context, structuredReadDelivery: delivery });
    expect(fitted).toMatchObject({ data: { items: [{ sourceRead: { status: "complete" } }] } });
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(settings.knowledge.maxFrontierChars);
  }
});

it.each([{ ref: "source:evidence" }, { ref: ["source:evidence"] }, { refs: ["source:evidence"] }])(
  "stages exact reference versions through final delivery (%j)",
  async (input) => {
    const dependencyReceipts = new KnowledgeDependencyReceipts();
    const ref = "source:evidence";
    const reference = withKnowledgeSourceReadReceipts(
      db,
      buildKnowledgeTools(service, { runId: "run", dependencyReceipts }),
    ).find((entry) => entry.name === "knowledge_reference")!;
    const staged: Array<{ data: object; commit: () => void }> = [];
    const response = await reference.invoke(input, {
      ...context,
      structuredReadDelivery: {
        maxCharacters: 45_000,
        stage: (data, commit) => staged.push({ data, commit }),
      },
    });
    if (response.kind !== "structured") throw new Error("Expected a structured reference");
    expect(dependencyReceipts.hasRead(ref)).toBe(false);
    expect(staged).toHaveLength(2);
    for (const { data, commit } of staged) {
      expect(data).toBe(response.data);
      commit();
    }
    expect(dependencyReceipts.readRevision(ref)).toBe("v1");
  },
);

it("withholds a frontier if a source is excluded while the reader is preparing it", async () => {
  createKnowledgeWorkTables(db);
  const settings = resolveBrainSettings();
  service.deps.getSettings = () => settings;
  const log = createLogger("knowledge-frontier-test");
  const engine = new KnowledgeEngine({
    db,
    service,
    writeGate: directKnowledgeGate(db),
    getSettings: () => settings,
    clock: () => 10,
    log,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  vi.spyOn(engine, "next").mockImplementationOnce(async () => {
    settings.excludedSources = ["records:restricted"];
    return {
      batchId: "batch",
      done: false,
      items: [],
      candidateDecisions: [{ id: "hidden-candidate", revision: 2 }],
    };
  });
  const tool = buildKnowledgeTools(service, { runId: "run", batchId: "batch", engine }).find(
    (entry) => entry.name === "knowledge_next_frontier",
  )!;
  const result = await tool.invoke({}, context);
  expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
  expect(JSON.stringify(result)).not.toContain("hidden-candidate");
});

it("returns actionable reference syntax errors without leaking existence and accepts a corrected source ref", async () => {
  const reference = buildKnowledgeTools(service, { runId: "run" }).find(
    (tool) => tool.name === "knowledge_reference",
  )!;
  const malformed = await Promise.all(
    ["doc:evidence", "doc:absent", "document:evidence", "document:absent"].map((ref) =>
      reference.invoke({ ref }, context),
    ),
  );
  for (const result of malformed) expect(result).toEqual(malformed[0]);
  expect(malformed[0]).toMatchObject({
    kind: "error",
    code: "reference_invalid",
    message: expect.stringContaining("Use source:<documentId> for a whole fetched document"),
  });
  const selector = await reference.invoke({ ref: "source:evidence#claim:date" }, context);
  expect(selector).toMatchObject({
    kind: "error",
    code: "reference_invalid",
    message: expect.stringContaining("source:<documentId>#evidence:<evidenceId>"),
  });
  expect(await reference.invoke({ ref: "source:evidence" }, context)).toMatchObject({
    kind: "structured",
    data: { ref: "source:evidence", revision: "v1", text: "Workshop Friday." },
  });
});

it("requires an actual bounded library read before a maintenance root save reaches the engine", async () => {
  createKnowledgeWorkTables(db);
  db.exec(
    "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','run','fingerprint','routine','running',1,1)",
  );
  const saved = await service.save({
    id: "root",
    kind: "root",
    title: "Current context",
    markdown: "",
    expectedRevision: 0,
    inputVersions: {},
  });
  const log = createLogger("root-inspection-test");
  const engine = new KnowledgeEngine({
    db,
    service,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  // This test isolates the library-read prerequisite from frontier freshness;
  // the stale-frontier tests below exercise the real preflight independently.
  const preflight = vi.spyOn(engine, "preflightSaveNode").mockReturnValue({
    batchId: "batch",
    nodeId: "root",
    inputFingerprint: "fingerprint",
    inputVersions: {},
    depth: 0,
    status: "offered",
    resultRevision: null,
    attempts: 0,
  });
  const writer = vi.spyOn(engine, "saveNode").mockResolvedValue(saved);
  const entries = buildKnowledgeTools(service, { runId: "run", batchId: "batch", engine });
  const input = {
    node: {
      id: "root",
      kind: "root",
      title: "Current context",
      markdown: "",
      expectedRevision: saved.node.revision,
      inputVersions: {},
    },
    inputFingerprint: "fingerprint",
  };
  const save = entries.find((t) => t.name === "knowledge_save")!;
  expect(await save.invoke(input, context)).toMatchObject({
    kind: "error",
    code: "revision_conflict",
    message: expect.stringContaining("knowledge_list"),
  });
  expect(writer).not.toHaveBeenCalled();
  expect(preflight).not.toHaveBeenCalled();
  // A mixed first page may contain only loops or annotations, not the wiki inventory.
  await entries.find((t) => t.name === "knowledge_list")!.invoke({ limit: 1 }, context);
  expect(await save.invoke(input, context)).toMatchObject({ kind: "error" });
  expect(writer).not.toHaveBeenCalled();
  expect(
    await entries
      .find((t) => t.name === "knowledge_list")!
      .invoke({ kind: "wiki", limit: 1 }, context),
  ).toMatchObject({ kind: "structured" });
  expect(await save.invoke(input, context)).toMatchObject({ kind: "structured" });
  expect(preflight).toHaveBeenCalledExactlyOnceWith("batch", "run", "root", "fingerprint");
  expect(writer).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "gates canonical loop prose through synthesis saves (scoped=%s) without rejudging proof-only saves",
  async (scopedOwnersOnly) => {
    createOpenLoop(
      db,
      {
        id: "outcome",
        createdByRun: "run",
        title: "Workshop plan",
        description: "Workshop Friday.",
        state: "open",
        importance: 0.5,
        confidence: 0.8,
        docs: ["evidence"],
      },
      1,
    );
    convertKnowledgeOwner(db, "loop", "outcome", 1);
    const approved = captureOutcomeWriteFence(db, "outcome", ["evidence"]);
    db.transaction(() =>
      persistOutcomeAssessment(
        db,
        "outcome",
        makeOutcomeAssessment(
          RECORD_CHECK_RUBRIC_VERSION,
          outcomeProposal(getOpenLoop(db, "outcome")!),
          approved.sources,
          "approved",
          null,
        ),
        approved.sources,
        1,
      ),
    )();
    const checkRecord = vi.fn(async () => ({
      save: false as const,
      score: 0.1,
      threshold: 0.8,
      decisionId: "decision",
    }));
    const entries = buildKnowledgeTools(service, { runId: "run", scopedOwnersOnly, checkRecord });
    const save = entries.find(
      (entry) => entry.name === (scopedOwnersOnly ? "loop_synthesis_save" : "knowledge_save"),
    )!;
    const before = service.fetch("outcome", true)!;
    const base = {
      id: "outcome",
      title: "Workshop plan",
      expectedRevision: before.revision,
      inputVersions: { "source:evidence": "v1" },
    };
    const argumentsFor = (markdown: string) =>
      scopedOwnersOnly
        ? { ...base, markdown }
        : { node: { ...base, kind: "loop", ownerId: "outcome", markdown } };
    expect(
      await save.invoke(
        argumentsFor('<claim id="changed" refs="source:evidence">Workshop completed.</claim>'),
        context,
      ),
    ).toMatchObject({ kind: "structured", resultType: "record.not_saved" });
    expect(checkRecord).toHaveBeenCalledTimes(1);
    expect(getOpenLoop(db, "outcome")?.description).toBe("Workshop Friday.");
    expect(service.fetch("outcome", true)?.revision).toBe(before.revision);
    await save.invoke(argumentsFor(before.markdown), context);
    expect(checkRecord).toHaveBeenCalledTimes(1);
  },
);

it("includes source ancestry and self-role hints for synthesis-supported outcome checks", () => {
  createDecisionPayloadTables(db);
  db.exec(
    "CREATE TABLE people(id TEXT PRIMARY KEY,is_self INTEGER); INSERT INTO people VALUES('actor',1)",
  );
  createOpenLoop(
    db,
    {
      id: "support",
      createdByRun: "run",
      title: "Workshop plan",
      description: "Workshop Friday.",
      state: "open",
      importance: 0.5,
      confidence: 0.8,
      docs: ["evidence"],
      actors: ["actor"],
    },
    1,
  );
  convertKnowledgeOwner(db, "loop", "support", 1);
  const prepared = prepareOutcomeRecordContext(db, {
    documentIds: [],
    supportingNodeIds: ["support"],
    previous: null,
    proposed: {
      title: "Workshop plan",
      description: "Workshop Friday.",
      state: "open",
      deadline: null,
      actors: ["actor"],
    },
    now: 10,
  });
  expect(prepared?.context).toMatchObject({
    proposed_actor_roles: [{ id: "actor", is_self: true }],
    sources: [{ id: "evidence", text: "Workshop Friday.", truncated: false }],
  });
  expect(prepared?.payloadCapture.subjects).toEqual(
    expect.arrayContaining([
      { kind: "node", id: "support" },
      { kind: "source", id: "evidence" },
    ]),
  );
});

it.each(["source", "owner"])(
  "refuses synthesis outcome writes when judged %s context changes before commit",
  async (change) => {
    db.prepare("INSERT INTO documents VALUES(?,?,?)").run(
      "context",
      "Additional workshop context.",
      "context-v1",
    );
    createOpenLoop(
      db,
      {
        id: "outcome",
        createdByRun: "run",
        title: "Workshop plan",
        description: "Workshop Friday.",
        state: "open",
        importance: 0.5,
        confidence: 0.8,
        docs: ["evidence", "context"],
      },
      1,
    );
    convertKnowledgeOwner(db, "loop", "outcome", 1);
    const before = service.fetch("outcome", true)!;
    const checkRecord = vi.fn(async () => {
      if (change === "source")
        db.prepare(
          "UPDATE documents SET content='Updated context.',content_hash='context-v2' WHERE id='context'",
        ).run();
      else db.prepare("UPDATE open_loops SET state='done' WHERE id='outcome'").run();
      return { save: true as const };
    });
    const save = buildKnowledgeTools(service, { runId: "run", checkRecord }).find(
      (entry) => entry.name === "knowledge_save",
    )!;
    const result = await save.invoke(
      {
        node: {
          id: "outcome",
          ownerId: "outcome",
          kind: "loop",
          title: "Revised workshop plan",
          markdown: '<claim id="revised" refs="source:evidence">Workshop Friday.</claim>',
          expectedRevision: before.revision,
          inputVersions: { "source:evidence": "v1" },
        },
      },
      context,
    );
    expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
    expect(checkRecord).toHaveBeenCalledOnce();
    expect(getOpenLoop(db, "outcome")?.title).toBe("Workshop plan");
    expect(service.fetch("outcome", true)?.revision).toBe(before.revision);
  },
);

it("prioritizes a newly appended synthesis source beyond nine retained claim refs", async () => {
  createDecisionPayloadTables(db);
  const oldIds = Array.from({ length: 9 }, (_, i) => `prior-${i}`);
  for (const id of [...oldIds, "new-support"])
    db.prepare("INSERT INTO documents VALUES(?,?,?)").run(
      id,
      `Observation context ${id}.`,
      `${id}-v1`,
    );
  createOpenLoop(
    db,
    {
      id: "priority-loop",
      createdByRun: "run",
      title: "Observation plan",
      description: "Arrange the briefing.",
      confidence: 0.8,
      importance: 0.6,
      docs: oldIds,
    },
    1,
  );
  convertKnowledgeOwner(db, "loop", "priority-loop", 1);
  // Existing converted claims cite all nine documents. The new source is last
  // in the proposed ref list, as happens when an agent appends fresh evidence.
  const refs = [...oldIds, "new-support"].map((id) => `source:${id}`).join(" ");
  const check = vi.fn(async (_input: RecordCheckInput) => ({ save: true as const }));
  await checkKnowledgeOutcome(service, check, {
    id: "priority-loop",
    kind: "loop",
    title: "Observation plan",
    markdown: `<claim id="legacy" refs="${refs}">Arrange the briefing after approval.</claim>`,
  });
  expect(check).toHaveBeenCalledOnce();
  const input = check.mock.calls[0]![0];
  expect(input.outcomeContext?.sources[0]?.id).toBe("new-support");
  expect(input.outcomeContext?.sources).toHaveLength(8);
  expect(input.outcomeContext?.sources_omitted).toBe(2);
  expect(input.payloadCapture?.subjects.filter((s) => s.kind === "source")).toHaveLength(10);
});

it.each(["revision", "source", "frontier"] as const)(
  "rejects stale %s before any outcome check or verifier",
  async (stale) => {
    createDecisionPayloadTables(db);
    createOpenLoop(
      db,
      {
        id: "preflight-loop",
        createdByRun: "run",
        title: "Observation plan",
        description: "Workshop Friday.",
        confidence: 0.8,
        importance: 0.6,
        docs: ["evidence"],
      },
      1,
    );
    convertKnowledgeOwner(db, "loop", "preflight-loop", 1);
    const before = service.fetch("preflight-loop", true)!;
    const verifier = vi.fn(async () => null);
    service.deps.getEntailmentVerifier = verifier;
    const checkRecord = vi.fn(async () => ({ save: true as const }));
    let engine: KnowledgeEngine | undefined;
    if (stale === "frontier") {
      createKnowledgeWorkTables(db);
      db.exec(
        "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('preflight-batch','run','seed','routine','running',1,1)",
      );
      db.exec(
        "INSERT INTO knowledge_frontier(batch_id,node_id,input_fingerprint,input_versions_json,depth,status) VALUES('preflight-batch','preflight-loop','offered','{}',0,'offered')",
      );
      const log = createLogger("preflight-test");
      engine = new KnowledgeEngine({
        db,
        service,
        writeGate: directKnowledgeGate(db),
        getSettings: () => resolveBrainSettings(),
        clock: () => 10,
        log,
        decisions: { getDecision: () => null, log, recordSpend: async () => {} },
      });
    }
    const save = buildKnowledgeTools(service, {
      runId: "run",
      checkRecord,
      ...(engine ? { batchId: "preflight-batch", engine } : {}),
    }).find((t) => t.name === "knowledge_save")!;
    const result = await save.invoke(
      {
        node: {
          id: before.id,
          ownerId: before.ownerId,
          kind: before.kind,
          title: "Observation briefing",
          markdown: '<claim id="legacy" refs="source:evidence">Workshop Friday.</claim>',
          expectedRevision: before.revision + (stale === "revision" ? 1 : 0),
          inputVersions: { "source:evidence": stale === "source" ? "old" : "v1" },
        },
        ...(engine ? { inputFingerprint: "stale-fingerprint" } : {}),
      },
      context,
    );
    expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
    expect(checkRecord).not.toHaveBeenCalled();
    expect(verifier).not.toHaveBeenCalled();
    expect(service.fetch(before.id, true)?.revision).toBe(before.revision);
  },
);

it("direct service saves reject stale dependency evidence before loading a verifier", async () => {
  const verifier = vi.fn(async () => null);
  service.deps.getEntailmentVerifier = verifier;
  await expect(
    service.save({
      id: "new-page",
      kind: "wiki",
      title: "Observation session",
      markdown: '<claim id="plan" refs="source:evidence">Workshop Friday.</claim>',
      expectedRevision: 0,
      inputVersions: { "source:evidence": "old" },
    }),
  ).rejects.toMatchObject({ code: "revision_conflict" });
  expect(verifier).not.toHaveBeenCalled();
});

it("fits the Codex reference budget before granting versions to a batch", async () => {
  db.prepare("UPDATE documents SET content=? WHERE id='evidence'").run("a".repeat(7_000));
  db.prepare("INSERT INTO documents VALUES ('second',?,'v2')").run("b".repeat(7_000));
  const dependencyReceipts = new KnowledgeDependencyReceipts();
  const tool = buildKnowledgeTools(service, { runId: "run", dependencyReceipts }).find(
    (entry) => entry.name === "knowledge_reference",
  )!;
  const refs = ["source:evidence", "source:second"];
  const staged: Array<() => void> = [];
  const ctx = {
    ...context,
    structuredReadDelivery: {
      maxCharacters: 12_000,
      stage: (_: object, commit: () => void) => staged.push(commit),
    },
  };
  const result = await tool.invoke({ ref: refs }, ctx);
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(12_000);
  expect(result).toMatchObject({
    data: {
      items: [{ ok: true, value: { ref: refs[0], text: "a".repeat(7_000) } }],
      deferredRefs: [refs[1]],
    },
  });
  expect(dependencyReceipts.hasRead(refs[0]!)).toBe(false);
  staged.shift()!();
  expect(dependencyReceipts.readRevision(refs[0]!)).toBe("v1");
  expect(dependencyReceipts.hasRead(refs[1]!)).toBe(false);
  await tool.invoke({ ref: [refs[1]] }, ctx);
  staged.shift()!();
  expect(dependencyReceipts.readRevision(refs[1]!)).toBe("v2");
});

it("advertises one required reference field for both single and batch reads on every backend", () => {
  const reference = buildKnowledgeTools(service, { runId: "run" }).find(
    (entry) => entry.name === "knowledge_reference",
  )!;
  const value = { type: "string", minLength: 1, maxLength: 1024 };
  for (const schema of [
    convertToolsToMcp([reference])[0]!.inputSchema,
    convertToolsToCodexDynamicTools([reference])[0]!.inputSchema,
    convertToolsToOpenAI([reference])[0]!.function.parameters,
    convertToolsToResponses([reference])[0]!.parameters,
  ]) {
    expect(schema).toEqual({
      type: "object",
      required: ["ref"],
      additionalProperties: false,
      properties: {
        ref: { anyOf: [value, { type: "array", items: value, minItems: 1, maxItems: 16 }] },
        cursor: expect.objectContaining({ type: "string" }),
      },
    });
  }
  expect(reference.description).toContain('{"ref":[');
  expect(reference.description).not.toMatch(/\brefs\b/);
  // Claude and Codex parse before invoking the handle, which parses again.
  const batch = { ref: ["source:evidence"] };
  expect(reference.schema.parse({ refs: batch.ref })).toEqual(batch);
  expect(reference.schema.parse(batch)).toEqual(batch);
  // Include the array's brackets, quotes and commas in the byte limit.
  const full = Array.from({ length: 16 }, () => "x".repeat(1021));
  full[0] = "x".repeat(1020);
  expect(Buffer.byteLength(JSON.stringify(full))).toBe(16 * 1024);
  expect(reference.schema.safeParse({ ref: full }).success).toBe(true);
  full[0] += "x";
  expect(reference.schema.safeParse({ ref: full }).success).toBe(false);
  expect(reference.schema.safeParse({ refs: full }).success).toBe(false);
});

it("batch reference reads preserve singular compatibility and reject mixed or oversized argument lists", async () => {
  const tool = buildKnowledgeTools(service, { runId: "run" }).find(
    (item) => item.name === "knowledge_reference",
  )!;
  expect(await tool.invoke({ ref: "source:evidence" }, context)).toMatchObject({
    kind: "structured",
    data: { ref: "source:evidence", revision: "v1" },
  });
  const refs = ["source:evidence", "source:missing", "source:evidence"];
  const batch = await tool.invoke({ ref: refs }, context);
  expect(await tool.invoke({ refs }, context)).toEqual(batch);
  expect(batch).toMatchObject({
    kind: "structured",
    data: {
      items: [
        { ok: true, value: { ref: "source:evidence" } },
        { ok: false, ref: "source:missing" },
      ],
      deferredRefs: [],
    },
  });
  const read = vi.spyOn(service, "reference");
  for (const input of [
    {},
    { refs: "source:evidence" },
    { ref: "" },
    { ref: "x".repeat(1025) },
    { ref: "source:evidence", refs },
    { ref: refs, cursor: "38dcf28f-058b-40a2-82b1-54c262b933b3" },
    { ref: refs, refs: [] },
    { ref: null, refs },
    { ref: refs, extra: "unexpected" },
    { refs, extra: "unexpected" },
    ...[
      [],
      [""],
      ["x".repeat(1025)],
      Array(17).fill("source:evidence"),
      Array.from({ length: 16 }, (_, i) => `source:${i}${"界".repeat(1000)}`),
      Array.from({ length: 16 }, (_, i) => `source:${i}${"\u0001".repeat(1000)}`),
    ].flatMap((values) => [{ ref: values }, { refs: values }]),
  ]) {
    expect(tool.schema.safeParse(input).success).toBe(false);
    expect(await tool.invoke(input, context)).toMatchObject({
      kind: "error",
      code: "invalid_arguments",
      message: expect.stringContaining('Use "ref"'),
    });
  }
  expect(read).not.toHaveBeenCalled();
});

it("repairs a mixed-source root with direct claim relations and each reference's own receipt", async () => {
  db.exec("INSERT INTO documents VALUES ('materials','Bring greyboard.','v2')");
  const tools = buildKnowledgeTools(service, { runId: "run" });
  const read = tools.find((t) => t.name === "knowledge_reference")!;
  const save = tools.find((t) => t.name === "knowledge_save")!;
  expect(
    await read.invoke({ refs: ["source:evidence", "source:materials"] }, context),
  ).toMatchObject({
    data: {
      items: [
        { ok: true, value: { revision: "v1" } },
        { ok: true, value: { revision: "v2" } },
      ],
    },
  });
  const child = '<claim id="supplies" refs="source:materials">Bring greyboard.</claim>';
  const base = { id: "root-workshop", kind: "root", title: "Workshop", expectedRevision: 0 };
  const parent = {
    id: "schedule",
    relations: { "source:evidence": "supports", "source:materials": "supports" },
  };
  const nested = {
    ...base,
    markdown: '<claim id="schedule" refs="source:evidence">Workshop Friday. ' + child + "</claim>",
    claims: [parent],
  };
  expect(await save.invoke({ node: nested }, context)).toMatchObject({
    kind: "error",
    code: "claim_invalid",
    message: expect.stringContaining("sibling claims"),
  });
  const split = {
    ...base,
    markdown: '<claim id="schedule" refs="source:evidence">Workshop Friday.</claim> ' + child,
  };
  const inputVersions = { "source:evidence": "v1", "source:materials": "v1" };
  expect(await save.invoke({ node: { ...split, inputVersions } }, context)).toMatchObject({
    kind: "error",
    code: "revision_conflict",
    message: expect.stringContaining("source:materials"),
  });
  expect(getKnowledgeNode(db, base.id)).toBeNull();
  expect(await save.invoke({ node: split }, context)).toMatchObject({ kind: "structured" });
  expect(getKnowledgeNode(db, base.id)?.revision).toBe(1);
});

it("uses only the exact registered quote receipt and preserves explicit stale overrides", async () => {
  const tools = buildKnowledgeTools(service, { runId: "run" });
  const register = tools.find((tool) => tool.name === "knowledge_evidence")!;
  const save = tools.find((tool) => tool.name === "knowledge_save")!;
  const evidence = await register.invoke(
    { documentId: "evidence", contentHash: "v1", quote: "Workshop Friday." },
    context,
  );
  if (evidence.kind !== "structured") throw new Error("Expected evidence registration");
  const registered = evidence.data as { ref: string; revision: string };
  expect(registered.revision).toBe("v1");
  const node = {
    id: "root-registered",
    kind: "root",
    title: "Workshop",
    markdown: `<claim id="date" refs="${registered.ref}">Workshop Friday.</claim>`,
    expectedRevision: 0,
  };
  expect(await save.invoke({ node }, context)).toMatchObject({ kind: "structured" });
  expect(
    await save.invoke(
      { node: { ...node, expectedRevision: 1, inputVersions: { [registered.ref]: "old" } } },
      context,
    ),
  ).toMatchObject({ kind: "error", code: "revision_conflict" });
  expect(
    await save.invoke(
      {
        node: {
          ...node,
          expectedRevision: 1,
          markdown: '<claim id="date" refs="source:evidence">Workshop Friday.</claim>',
        },
      },
      context,
    ),
  ).toMatchObject({ kind: "error", code: "revision_conflict" });
  expect(getKnowledgeNode(db, node.id)?.revision).toBe(1);
});

it.each([false, true])(
  "returns bounded placement feedback only while its evidence remains readable (removed=%s)",
  async (removed) => {
    const input = {
      id: "orientation",
      kind: "root" as const,
      title: "Current orientation",
      markdown: '<claim id="date" refs="source:evidence">Workshop Friday.</claim>',
      expectedRevision: 0,
      inputVersions: { "source:evidence": "v1" },
    };
    await service.save(input);
    const reason = "The source does not link this workshop to the named observatory project.";
    const raw = JSON.stringify({
      contentInContext: {
        verdict: "supported",
        reason: "The date is stated.",
        evidenceQuotes: ["Workshop Friday."],
      },
      placementSupport: { verdict: "unsupported", reason, evidenceQuotes: [] },
      omittedDebug: "not returned",
    });
    const judged = new KnowledgeService({
      tasksEnabled: () => true,
      ...service.deps,
      getEntailmentVerifier: async () => ({
        dispose: async () => {},
        verify: async () => {
          if (removed) db.prepare("DELETE FROM documents WHERE id='evidence'").run();
          return { label: "neutral" as const, raw };
        },
      }),
    });
    const save = buildKnowledgeTools(judged, { runId: "background-review" }).find(
      (tool) => tool.name === "knowledge_save",
    )!;
    const result = await save.invoke(
      { node: { ...input, title: "Observatory project", expectedRevision: 1 } },
      context,
    );
    expect(result.kind).toBe("error");
    if (result.kind !== "error") throw new Error("Expected a refused write");
    expect(result.message).not.toContain("omittedDebug");
    if (removed) {
      expect(result.message).not.toContain(reason);
      expect(result.code).toBe("reference_invalid");
    } else {
      expect(result.code).toBe("claim_invalid");
      expect(result.message).toContain("placement_support");
      expect(result.message).toContain(reason);
      expect(result.message).toContain("do not repeat the unchanged proposal");
    }
    expect(
      db.prepare("SELECT revision,title FROM knowledge_nodes WHERE id='orientation'").get(),
    ).toEqual({ revision: 1, title: "Current orientation" });
  },
);

it.each([true, false])(
  "keeps the frontier and spends one optional read across simultaneous calls (outage %s)",
  async (outage) => {
    createKnowledgeWorkTables(db);
    createTemporalAnnotationTables(db);
    db.exec(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES ('batch','run','x','routine' ,'running',1,1)",
    );
    const settings = resolveBrainSettings();
    service.deps.getSettings = () => settings;
    const log = createLogger("knowledge-frontier-test");
    const selectionReads = directKnowledgeSelectionReads(db);
    const find = vi.spyOn(selectionReads, "knowledgeFrontierComparison").mockResolvedValue(null);
    if (outage) find.mockRejectedValue(new Error("Reader not available"));
    const engine = new KnowledgeEngine({
      db,
      service,
      selectionReads,
      log,
      getSettings: () => settings,
      writeGate: directKnowledgeGate(db),
      clock: () => 10,
      decisions: { getDecision: () => null, log, recordSpend: async () => {} },
    });
    vi.spyOn(engine, "next").mockResolvedValue({
      batchId: "batch",
      done: false,
      items: [
        {
          id: "source:evidence",
          pendingClaimIds: [],
          depth: 0,
          inputFingerprint: "fingerprint",
          inputVersions: { "source:evidence": "v1" },
          source: {
            id: "evidence",
            title: "Candle making BK-0741",
            content: "Workshop Friday",
            contentHash: "v1",
            sourceRevision: "v1",
            sourceCreatedAt: new Date(0).toISOString(),
            sourceUpdatedAt: null,
          },
        },
      ],
    });
    const next = buildKnowledgeTools(service, {
      runId: "run",
      batchId: "batch",
      engine,
      markTemporalPresented: async () => {},
    }).find((t) => t.name === "knowledge_next_frontier")!;
    const replies = await Promise.all([next.invoke({}, context), next.invoke({}, context)]);
    for (const result of [...replies, await next.invoke({}, context)])
      expect(result.kind).toBe("structured");
    expect(find).toHaveBeenCalledTimes(1);
    const offered = [{ id: "evidence", revision: "v1" }];
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({ originals: offered, parents: offered }),
    );
  },
);
