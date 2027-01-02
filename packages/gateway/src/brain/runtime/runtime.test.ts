// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Integration tests for the assembled Brain, zero-token: runs are
 * driven through the REAL run driver with a scripted ChatBackend that
 * invokes the REAL tools (the fake-model-real-tools pattern) —
 * asserting a scripted `open_loop_create` lands a table row + mirror
 * doc stamped with the run id, and that a later run reconciles
 * (search → update) instead of minting a duplicate.
 *
 * Also pins the toolset composition contract: the background agent's
 * interactive tools are EXACTLY the allow-list (no annotation/citation,
 * trigger, or sub-agent tool leaks in even when every such port is
 * wired), the Brain's own tools are present, and a delegated
 * sub-agent selection (`selectSubagentTools`) drops every mutating tool
 * while keeping the read tools.
 */

import { existsSync, unlinkSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { createLogger, type AgentEvent, type ToolResult } from "@omnesis/core";
import { PlanStore, selectSubagentTools, toolInputJsonSchema } from "@omnesis/agent";
import { convertToolsToOpenAI } from "@omnesis/agent/src/http-backend.js";
import { ProviderId, SourceId } from "@omnesis/types";
import { TemporalQueryService } from "../../enrichment/temporal/temporal-query-service.js";
import { insertTemporalAnnotation } from "../../enrichment/temporal-annotations/storage.js";
import { getActivePriority, runWithPriority } from "../../priority.js";
import { setLabFlag } from "../../lab/store.js";
import { upsertDocuments } from "../../db.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { writeCognitionNotes } from "../storage/notes.js";
import { enqueueCognitionRun } from "../storage/run-queue.js";
import { createPersonAnnotation } from "../storage/person-annotations.js";
import { directWriteGate } from "../../write-gate.js";
import { CognitionRunDriver } from "../run-driver.js";
import { FsCognitionTranscriptStore } from "../transcripts.js";
import { getOpenLoop, listOpenLoopLedger, listOpenLoops } from "../storage/open-loops.js";
import {
  createObservation,
  getObservation,
  transitionObservation,
} from "../storage/observations.js";
import { markMorningBriefSent, replaceMorningBriefItems } from "../storage/morning-brief-items.js";
import { BRAIN_DEFAULTS, resolveBrainSettings } from "../config.js";
import { KnowledgeEngine } from "../knowledge/engine.js";
import { maintenanceHttpToolSelection } from "../knowledge/http-tools.js";
import { KnowledgeService } from "../knowledge/service.js";
import { readKnowledgeSourceRevision } from "../knowledge/source-revision.js";
import { recordKnowledgeSourceChange } from "../knowledge/storage-invalidation.js";
import { directKnowledgeGate } from "../knowledge/writer.js";
import { RecordCheck } from "../record-check/check.js";
import { buildCognitionRunPrompt } from "./prompts.js";
import { createOpenLoopMirror } from "./mirror.js";
import {
  backgroundTemporalStoreReads,
  buildCognitionToolset,
  buildCognitionInteractiveOwnTools,
  createCognitionRuntime,
  COGNITION_INTERACTIVE_TOOLS,
  type CognitionRuntimeDeps,
  type CognitionToolsetDeps,
} from "./runtime.js";
import { buildCognitionOwnTools, COGNITION_MUTATING_TOOL_NAMES } from "./tools.js";
import type Database from "better-sqlite3";
import type {
  ChatBackend,
  DocumentByUrlPort,
  PersonPort,
  RecordPort,
  SearchPort,
  SqlPort,
  SubagentPort,
  ToolHandle,
  ToolPorts,
  TrailPort,
  TurnInput,
} from "@omnesis/agent";
import type { ClaimedCognitionRun } from "../storage/types.js";

type Db = Database.Database;

const log = createLogger("test").child("loop-agent-runtime");
const NOW = Date.parse("2026-07-02T10:00:00.000Z");

function testDbPath(): string {
  return join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
}
function cleanupDb(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
  }
}

/** LIKE-based open-loop search over the mirror documents (see tools.test.ts). */
function fakeSearchPort(db: Db): SearchPort {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await
    async search(input) {
      const types = input.filters?.documentTypes ?? [];
      const rows = db
        .prepare<[string, string, number], { id: string; source_id: string; title: string }>(
          `SELECT id, source_id, title FROM documents
           WHERE json_extract(metadata, '$.documentType') IN (SELECT value FROM json_each(?))
             AND content LIKE ?
           LIMIT ?`,
        )
        .all(JSON.stringify(types), `%${input.query}%`, input.limit ?? 8);
      return {
        query: input.query,
        durationMs: 0,
        results: rows.map((r) => ({
          documentId: r.id,
          sourceType: "system",
          sourceId: r.source_id,
          title: r.title,
        })),
      };
    },
  };
}

/**
 * One scripted step: invoke a (real) tool. `args` may be computed from
 * the results of earlier steps, so a script can search-then-update.
 */
interface ScriptStep {
  tool: string;
  args: (priorResults: ToolResult[]) => unknown;
}

/**
 * A zero-token backend that drives REAL tool execution: for each step it
 * looks the handle up in the turn's tool set and awaits `invoke`, then
 * ends the turn with fixed usage.
 */
function toolCallingBackend(
  steps: ScriptStep[],
  invoked: ToolResult[] = [],
  finalText = "",
): ChatBackend {
  return {
    name: "scripted",
    model: "scripted-model",
    async *runTurn(input: TurnInput): AsyncIterable<AgentEvent> {
      yield {
        type: "agent.message.start",
        payload: { sessionId: input.sessionId, messageId: input.messageId, role: "assistant" },
      };
      for (const step of steps) {
        const handle = input.tools.find((t) => t.name === step.tool);
        if (!handle) throw new Error(`scripted step: no tool named ${step.tool}`);
        const result = await handle.invoke(step.args(invoked), {
          sessionId: input.sessionId,
          messageId: input.messageId,
        });
        invoked.push(result);
      }
      if (finalText)
        yield {
          type: "agent.text.delta",
          payload: { sessionId: input.sessionId, messageId: input.messageId, delta: finalText },
        };
      yield {
        type: "agent.message.end",
        payload: {
          sessionId: input.sessionId,
          messageId: input.messageId,
          stopReason: "end_turn",
          usage: { inputTokens: 10, outputTokens: 5 },
        },
      };
    },
  };
}

/**
 * A claimed run with a payload the workflow vocabulary can decode. The default
 * has to be decodable: a run whose procedure cannot be determined is granted no
 * mutation authority, so an empty payload would silently strip the write tools
 * these tests are about.
 */
const DATA_PAYLOAD = { docId: "doc_1", event: "created", datumAt: 1_700_000_000_000 };

function claimed(overrides: Partial<ClaimedCognitionRun>): ClaimedCognitionRun {
  const base: ClaimedCognitionRun = {
    id: "run_a",
    kind: "data",
    payload: DATA_PAYLOAD,
    payloadJson: JSON.stringify(DATA_PAYLOAD),
    attempts: 1,
    ...overrides,
  };
  // Keep the JSON in step with an overridden payload, so a test that reads
  // either one sees the same run.
  return overrides.payload !== undefined && overrides.payloadJson === undefined
    ? { ...base, payloadJson: JSON.stringify(overrides.payload) }
    : base;
}

function structuredData(result: ToolResult): Record<string, unknown> {
  if (result.kind !== "structured") throw new Error(`not structured: ${JSON.stringify(result)}`);
  return result.data as Record<string, unknown>;
}

describe("assembled Brain through the real driver", () => {
  let path: string;
  let db: Db;
  let dir: string;
  let transcripts: FsCognitionTranscriptStore;
  let toolsetDeps: CognitionToolsetDeps;
  const promptDeps = () => ({
    db,
    clock: () => NOW,
    cfg: resolveBrainSettings(),
    memory: { notes: "", selfMemory: "" },
  });

  beforeEach(() => {
    path = testDbPath();
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    db = createFreshTestDatabase(path);
    setLabFlag(db, "tasks", true);
    dir = mkdtempSync(join(tmpdir(), "omnesis-loop-agent-"));
    transcripts = new FsCognitionTranscriptStore(join(dir, "t"));
    const writeGate = directWriteGate(db);
    const basePorts: ToolPorts = {
      search: fakeSearchPort(db),
      document: { fetch: async () => null },
    };
    toolsetDeps = {
      db,
      writeGate,
      basePorts,
      planStore: new PlanStore(),
      mirror: createOpenLoopMirror({ db, writeGate, log }),
      getNotesMaxBytes: () => 8192,
      clock: () => NOW,
      log,
      experimental: false,
    };
  });
  afterEach(async () => {
    await transcripts.close();
    db.close();
    cleanupDb(path);
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  function makeDriver(backend: ChatBackend): CognitionRunDriver {
    return new CognitionRunDriver({
      resolveBackend: () => backend,
      transcripts,
      log,
      clock: () => NOW,
      buildTools: (run) => buildCognitionToolset(toolsetDeps, run),
      promptBuilder: (run) => buildCognitionRunPrompt(run, promptDeps()),
    });
  }

  test("maintenance identity reads only current readable sources owned by its batch", async () => {
    const loopId = await seedLoop();
    for (const id of ["original", "reply", "unrelated"]) {
      db.prepare(
        `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
        VALUES (?, 'fixture', ?, ?, ?, 'fictional body', 'v1', '{}', '2026-07-01', '2026-07-01', '2026-07-01', '2026-07-01')`,
      ).run(id, `fixture-${id}`, id, id);
    }
    db.prepare("INSERT INTO open_loop_docs(loop_id,doc_id) VALUES (?,'original')").run(loopId);
    db.prepare(
      `INSERT INTO document_links(source_doc_id,link_type,raw_target,normalized_target,target_doc_id,resolved_at,created_at)
      VALUES ('reply','part-of-thread','original','original','original','2026-07-01','2026-07-01')`,
    ).run();
    db.prepare(
      `INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
      VALUES ('owned-batch','owned-run','fp','soon','running',?,?)`,
    ).run(NOW, NOW);
    db.prepare(
      `INSERT INTO knowledge_work(id,subject_id,subject_kind,reason,input_revision,input_changed_at,tier,due_at,created_at,updated_at,status,batch_id)
      VALUES ('work','reply','source','change','v1',?,'soon',?,?,?,'batched','owned-batch')`,
    ).run(NOW, NOW, NOW, NOW);
    const read = (runId: string) =>
      buildCognitionToolset(
        toolsetDeps,
        claimed({
          id: runId,
          kind: "synthesis",
          payload: { focus: "knowledge-maintenance", batchId: "owned-batch" },
        }),
      ).find((t) => t.name === "open_loop_search")!;
    const search = read("owned-run");
    const ids = async (tool: ToolHandle) =>
      (
        structuredData(await tool.invoke({ query: "unmatched-lexical-probe" })).loops as Array<{
          id: string;
        }>
      ).map((row) => row.id);
    expect(await ids(search)).toContain(loopId);
    expect(await ids(read("foreign-run"))).not.toContain(loopId);
    db.prepare("UPDATE knowledge_work SET subject_id='unrelated'").run();
    expect(await ids(search)).not.toContain(loopId);
    db.prepare("UPDATE knowledge_work SET subject_id='reply',input_revision='stale'").run();
    expect(await ids(search)).not.toContain(loopId);
    db.prepare("UPDATE knowledge_work SET input_revision='v1'").run();
    const original = { documentId: "reply", contentHash: "v1" };
    recordKnowledgeSourceChange(db, original, NOW);
    expect(await ids(search)).toContain(loopId);
    // A correction to the title changes the evidence without changing its body.
    db.prepare("UPDATE documents SET title='Updated subject' WHERE id='reply'").run();
    recordKnowledgeSourceChange(db, original, NOW + 1);
    const corrected = readKnowledgeSourceRevision(db, original.documentId);
    expect(corrected).toBe("v1:knowledge:1");
    expect(await ids(search)).not.toContain(loopId);
    db.prepare("UPDATE knowledge_work SET input_revision=? WHERE id='work'").run(corrected);
    expect(await ids(search)).toContain(loopId);
    expect(await ids(read("foreign-run"))).not.toContain(loopId);
    db.prepare(
      "INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at) VALUES ('purge','source','reply','v1',?)",
    ).run(NOW);
    expect(await ids(search)).not.toContain(loopId);
    db.prepare("DELETE FROM knowledge_cascade_jobs WHERE target_id='reply'").run();
    expect(await ids(search)).toContain(loopId);
    db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES ('fixture-reply',?)").run(NOW);
    expect(await ids(search)).not.toContain(loopId);
  });

  test("background and interactive toolsets expose the configured whole-profile budget", async () => {
    db.prepare(
      `INSERT INTO people
      (id,canonical_name,source,first_seen,last_seen,created_at,updated_at)
      VALUES ('profile-person','Fictional coordinator','test',?,?,?,?)`,
    ).run(NOW, NOW, NOW, NOW);
    toolsetDeps.getAnnotationSettings = () => ({
      enabled: true,
      confidenceCeiling: 0.9,
      basisCeilings: { quoted: 0.9, inferred: 0.7, synthesized: 0.55 },
      confidenceFloor: 0.25,
      personProfileBudget: { maxFacts: 9, maxCharacters: 1800 },
    });
    for (const tools of [
      buildCognitionToolset(toolsetDeps, claimed({})),
      buildCognitionInteractiveOwnTools(toolsetDeps, "interactive_profile"),
    ]) {
      const result = await tools
        .find((tool) => tool.name === "annotation_search")!
        .invoke({ personId: "profile-person" }, { sessionId: "test", messageId: "message" });
      expect(result).toMatchObject({
        kind: "structured",
        data: {
          profile: { budget: { maxFacts: 9, maxCharacters: 1800 } },
        },
      });
    }
  });

  test("bounds each fetch_many read of a background run to the configured page size", async () => {
    const body = "Venue checklist entry. ".repeat(100);
    const basePorts: ToolPorts = {
      ...toolsetDeps.basePorts,
      document: {
        fetch: async (id) => ({
          ref: { documentId: id, sourceType: "test", sourceId: "test" },
          document: { id, content: body },
        }),
      },
    };
    const fetchMany = (documentReadChars?: number) =>
      buildCognitionToolset(
        { ...toolsetDeps, basePorts, ...(documentReadChars ? { documentReadChars } : {}) },
        claimed({}),
      ).find((tool) => tool.name === "fetch_many")!;
    expect(fetchMany(1024).description).toContain("nextOffset");
    const result = await fetchMany(1024).invoke(
      { documents: [{ documentId: "doc_long" }] },
      { sessionId: "test", messageId: "message" },
    );
    if (result.kind !== "document.batch") throw new Error("expected a batch");
    expect(result.items[0]).toMatchObject({
      kind: "document",
      document: { contentRange: { returnedCharacters: 1024, nextOffset: 1024 } },
    });
    // Without a page size the read stays whole, as interactive reads are.
    expect(fetchMany().description).not.toContain("nextOffset");
  });

  test("interactive annotations retain consumption provenance with background annotations disabled", async () => {
    const evidence = "The venue requires a response before Friday.";
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
         source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES ('doc_evidence', 'test', 'test', 'evidence', 'Venue request', ?, ?, ?, ?, ?, ?)`,
    ).run(evidence, evidence, NOW, NOW, NOW, NOW);
    toolsetDeps.getAnnotationSettings = () => ({
      enabled: false,
      confidenceCeiling: 0.9,
      basisCeilings: { quoted: 0.9, inferred: 0.7, synthesized: 0.55 },
      confidenceFloor: 0.25,
    });
    expect(buildCognitionToolset(toolsetDeps, claimed({})).map((tool) => tool.name)).not.toContain(
      "annotate_durable",
    );
    const tools = buildCognitionInteractiveOwnTools(toolsetDeps, "interactive_test");
    const invoke = (name: string, args: unknown) =>
      tools
        .find((tool) => tool.name === name)!
        .invoke(args, { sessionId: "test", messageId: "message" });
    const created = await invoke("annotate_durable", {
      docId: "doc_evidence",
      claimType: "response-deadline",
      claimText: evidence,
      evidenceDocId: "doc_evidence",
      evidenceQuote: evidence,
      confidence: 0.8,
      claimBasis: "quoted",
    });
    const annotationId = structuredData(created).id;
    await invoke("annotation_search", { docId: "doc_evidence" });
    const loop = await invoke("open_loop_create", {
      title: "Respond to the venue",
      confidence: 0.8,
      importance: 0.6,
      annotationDependencies: [{ store: "doc", annotationId }],
    });
    expect(loop).toMatchObject({ kind: "structured", resultType: "open_loop.created" });
    expect(db.prepare("SELECT prior_annotation_id FROM cognition_consumption_edges").all()).toEqual(
      [{ prior_annotation_id: annotationId }],
    );
  });

  test("the record check is bound to background data and bootstrap runs only, never to interactive memory", async () => {
    const evidence = "The venue requires a response before Friday.";
    db.prepare(
      `INSERT INTO documents (id, provider_id, source_id, external_id, title, content, content_hash,
         source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES ('doc_evidence', 'test', 'test', 'evidence', 'Venue request', ?, ?, ?, ?, ?, ?)`,
    ).run(evidence, evidence, NOW, NOW, NOW, NOW);
    const asked: string[] = [];
    const writeGate = directWriteGate(db);
    toolsetDeps.getAnnotationSettings = () => ({
      enabled: true,
      confidenceCeiling: 0.9,
      basisCeilings: { quoted: 0.9, inferred: 0.7, synthesized: 0.55 },
      confidenceFloor: 0.25,
    });
    toolsetDeps.recordCheck = new RecordCheck({
      getDecision: () => ({
        modelId: "jev-test",
        decide: async (request) => {
          asked.push((request.state as { record: string }).record);
          return { model: "jev-test", answers: { belongs: { type: "score", score: 0.1 } } };
        },
        dispose() {},
      }),
      getMode: () => "enforce",
      getThresholds: () => BRAIN_DEFAULTS.thresholds,
      recordDecision: (record) => writeGate.recordCognitionDecision(record),
      recordSpend: async () => {},
      clock: () => NOW,
      idGen: () => randomUUID(),
      log,
    });
    const annotate = (tools: ToolHandle[], claimType: string) =>
      tools
        .find((tool) => tool.name === "annotate_durable")!
        .invoke(
          {
            docId: "doc_evidence",
            claimType,
            claimText: `${claimType}: ${evidence}`,
            evidenceDocId: "doc_evidence",
            evidenceQuote: evidence,
            confidence: 0.8,
            claimBasis: "quoted",
          },
          { sessionId: "test", messageId: "message" },
        );
    const resultType = (r: ToolResult) => (r.kind === "structured" ? r.resultType : r.kind);

    const bootstrap = claimed({
      id: "run_b",
      kind: "bootstrap",
      payload: { docId: "doc_evidence", datumAt: NOW },
    });
    expect(
      resultType(await annotate(buildCognitionToolset(toolsetDeps, bootstrap), "deadline")),
    ).toBe("record.not_saved");
    const handedOver = claimed({
      id: "run_i",
      kind: "data",
      payload: { docId: "doc_evidence", event: "created", datumAt: NOW, immediate: true },
    });
    expect(
      resultType(await annotate(buildCognitionToolset(toolsetDeps, handedOver), "venue")),
    ).toBe("annotation.created");
    expect(
      resultType(
        await annotate(buildCognitionInteractiveOwnTools(toolsetDeps, "interactive_test"), "reply"),
      ),
    ).toBe("annotation.created");
    expect(asked).toEqual([`deadline: ${evidence}`]);
  });

  test("a scripted open_loop_create through the driver lands the table row + mirror doc, stamped with the run id", async () => {
    const invoked: ToolResult[] = [];
    const driver = makeDriver(
      toolCallingBackend(
        [
          {
            tool: "open_loop_create",
            args: () => ({
              title: "Reply to the venue quote",
              description: "A quote arrived and needs an answer.",
              confidence: 0.9,
              importance: 0.7,
              annotationDependencies: [],
            }),
          },
        ],
        invoked,
      ),
    );
    const outcome = await driver.execute(claimed({ id: "run_create" }));
    expect(outcome.ok).toBe(true);
    expect(outcome.usage).toEqual({
      promptTokens: 10,
      completionTokens: 5,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      toolCalls: 0,
      toolErrors: 0,
    });

    const loops = listOpenLoops(db);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.createdByRun).toBe("run_create");
    const mirror = db
      .prepare<[string], { content: string }>(
        "SELECT content FROM documents WHERE external_id = ? AND source_id = 'open-loops'",
      )
      .get(loops[0]!.id);
    expect(mirror).toBeDefined();
    expect(mirror!.content).toContain("Reply to the venue quote");
  });

  test("reconcile flow: a later run finds the existing loop via open_loop_search and updates it instead of creating", async () => {
    // Run 1 creates the loop.
    await makeDriver(
      toolCallingBackend([
        {
          tool: "open_loop_create",
          args: () => ({
            title: "Reply to the venue quote",
            description: "Quote awaiting an answer.",
            confidence: 0.9,
            importance: 0.7,
            annotationDependencies: [],
          }),
        },
      ]),
    ).execute(claimed({ id: "run_1" }));

    // Run 2 scripts the reconcile discipline: search, then update the
    // match + append a run-stamped ledger note — no create.
    const invoked: ToolResult[] = [];
    const reconcile = toolCallingBackend(
      [
        { tool: "open_loop_search", args: () => ({ query: "venue quote" }) },
        {
          tool: "open_loop_update",
          args: (prior) => {
            const loops = structuredData(prior[0]!).loops as Array<{ id: string }>;
            if (loops.length !== 1) throw new Error("reconcile search found no loop");
            return { id: loops[0]!.id, state: "done", annotationDependencies: [] };
          },
        },
        {
          tool: "open_loop_ledger_append",
          args: (prior) => {
            const loops = structuredData(prior[0]!).loops as Array<{ id: string }>;
            return { id: loops[0]!.id, note: "reply observed; resolving" };
          },
        },
      ],
      invoked,
    );
    const outcome = await makeDriver(reconcile).execute(claimed({ id: "run_2" }));
    expect(outcome.ok).toBe(true);

    // Exactly one loop — updated, not duplicated — with run_2's stamp on the ledger.
    const loops = listOpenLoops(db);
    expect(loops).toHaveLength(1);
    expect(loops[0]!.state).toBe("done");
    expect(loops[0]!.createdByRun).toBe("run_1");
    const ledger = listOpenLoopLedger(db, loops[0]!.id);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.runId).toBe("run_2");
    expect(getOpenLoop(db, loops[0]!.id)).not.toBeNull();
  });

  const COGNITION_OWN_TOOL_NAMES = [
    "open_loop_search",
    "open_loop_fetch",
    "open_loop_create",
    "open_loop_update",
    "open_loop_ledger_append",
    "open_loop_delete",
    "observation_list",
    "observation_note",
    "observation_withdraw",
    "notes_append",
    "notes_rewrite",
    "notes_edit",
    "schedule_agent_run",
    "temporal_annotation_add",
    "temporal_annotation_update",
    "temporal_annotation_delete",
  ] as const;

  test("the toolset composition: interactive tools are EXACTLY the allow-list + own tools, even from a maximally-poisoned ports bag", () => {
    // Wire every interactive-only port. The allow-list must strip their
    // tools by construction — the leak this guards against is an
    // interactive-only tool (annotate / cite_record and friends)
    // reaching the background agent because a port is present.
    toolsetDeps.basePorts = {
      ...toolsetDeps.basePorts,
      documentByUrl: {} as unknown as DocumentByUrlPort,
      person: {} as unknown as PersonPort,
      trail: {} as unknown as TrailPort,
      sql: {} as unknown as SqlPort,
      record: {} as unknown as RecordPort,
      subagent: {} as unknown as SubagentPort,
      // The read-only temporal port IS allow-listed (temporal_query), so it
      // must survive — experimental on so the registry builds it.
      temporal: { query: async () => [] },
      // The read-only reap port IS allow-listed (entity_context) — same deal.
      entityContext: {
        reap: async () => ({
          seed: null,
          loops: [],
          documents: [],
          people: [],
          temporalAnnotations: [],
          truncated: false,
          counts: { loops: 0, documents: 0, people: 0, temporalAnnotations: 0 },
        }),
      },
    };
    toolsetDeps.experimental = true;
    const tools = buildCognitionToolset(toolsetDeps, claimed({ id: "run_x" }));
    const names = tools.map((t) => t.name);
    const nameSet = new Set(names);

    // Every allow-listed interactive read tool is present.
    for (const allowed of COGNITION_INTERACTIVE_TOOLS) {
      expect(nameSet, allowed).toContain(allowed);
    }
    // The interactive citation/annotation family is the regression
    // target: it must never reach the background agent (its results
    // evaporate — nothing materializes a background transcript's
    // annotations into document_links).
    expect(nameSet).not.toContain("annotate_many");
    expect(nameSet).not.toContain("cite_record");
    // Nor trigger management or sub-agent delegation.
    expect(nameSet).not.toContain("spawn_subagent");
    expect(nameSet).not.toContain("join_subagents");
    for (const name of names) expect(name.startsWith("trigger")).toBe(false);

    // The interactive portion (everything that isn't a Brain own
    // tool) is EXACTLY the allow-list — no extra interactive tool slipped
    // through. This is the drift guard: a future interactive-only tool
    // reddens this unless it is deliberately added to the allow-list.
    const ownNames = new Set<string>(COGNITION_OWN_TOOL_NAMES);
    const interactive = new Set(names.filter((n) => !ownNames.has(n)));
    expect(interactive).toEqual(new Set(COGNITION_INTERACTIVE_TOOLS));

    // Every one of the Brain's own tools is present.
    for (const own of COGNITION_OWN_TOOL_NAMES) {
      expect(nameSet, own).toContain(own);
    }
  });

  test("a workflow's mutation authority is withheld by the runtime, not just declared", () => {
    // The point of declaring authority: the verbs a workflow was not granted
    // are absent from the assembled toolset, so the model cannot call them
    // however its prompt drifts.

    // A morning digest sends one message and writes nothing beneath it; its
    // one write (morning_brief_send) is added by the runtime, not the toolset.
    const digest = new Set(
      buildCognitionToolset(
        toolsetDeps,
        claimed({ id: "run_dg", kind: "daily", payload: { digest: true, date: "2026-01-02" } }),
      ).map((t) => t.name),
    );
    expect(digest).not.toContain("observation_note");
    expect(digest).not.toContain("observation_withdraw");
    expect(digest).not.toContain("open_loop_create");
    expect(digest).not.toContain("annotate_durable");
    // Reads stay broad — narrowing writes must not blind the run.
    expect(digest).toContain("search_many");
    expect(digest).toContain("observation_list");

    // A per-source daily review rides the same queue kind and keeps the
    // default authority, so the split is by workflow and not by kind.
    const review = new Set(
      buildCognitionToolset(
        toolsetDeps,
        claimed({
          id: "run_sr",
          kind: "daily",
          payload: { sourceId: "src_1", dateFrom: "2026-01-02", dateTo: "2026-01-02" },
        }),
      ).map((t) => t.name),
    );
    expect(review).toContain("open_loop_create");
    expect(review).toContain("observation_note");

    // Re-grounding maintains annotation memory and cannot mint an
    // interruption. (The annotation verbs themselves only exist when
    // annotations are enabled, which this fixture leaves off — what matters
    // here is that the observation/loop verbs are gone.)
    const regrounding = new Set(
      buildCognitionToolset(
        toolsetDeps,
        claimed({ id: "run_v", kind: "verification", payload: {} }),
      ).map((t) => t.name),
    );
    expect(regrounding).not.toContain("observation_note");
    expect(regrounding).not.toContain("open_loop_create");
    expect(regrounding).not.toContain("notes_append");
    expect(regrounding).toContain("search_many");
  });

  test("the merge_adjudicate verdict tool is scoped to merge_adjudication runs only", () => {
    // A merge_adjudication run with a well-formed payload carries its one
    // dedicated verdict tool, alongside the usual read tools.
    const adjudication = buildCognitionToolset(
      toolsetDeps,
      claimed({
        id: "run_adj",
        kind: "merge_adjudication",
        payload: { candidateId: "cand_1" },
      }),
    );
    const adjudicationNames = new Set(adjudication.map((t) => t.name));
    expect(adjudicationNames).toContain("merge_adjudicate");
    expect(adjudicationNames).toContain("search_many");
    expect(adjudicationNames).toContain("fetch_many");

    // Any other run kind never sees it.
    const data = buildCognitionToolset(toolsetDeps, claimed({ id: "run_d", kind: "data" }));
    expect(data.map((t) => t.name)).not.toContain("merge_adjudicate");

    // A malformed payload names no candidate to scope the tool to, so the
    // tool is absent (the prompt for such a run instructs a no-op finish).
    const malformed = buildCognitionToolset(
      toolsetDeps,
      claimed({ id: "run_m", kind: "merge_adjudication", payload: { nonsense: true } }),
    );
    expect(malformed.map((t) => t.name)).not.toContain("merge_adjudicate");

    // The interactive own-tools path (`buildOwnTools`) filters over
    // buildCognitionOwnTools' output, so the verdict tool — pushed only by
    // the merge_adjudication branch of buildCognitionToolset — can never
    // reach an interactive session. Assert on the source set directly.
    const own = buildCognitionOwnTools({
      db,
      writeGate: toolsetDeps.writeGate,
      searchPort: toolsetDeps.basePorts.search,
      mirror: toolsetDeps.mirror,
      getNotesMaxBytes: () => 8192,
      clock: () => NOW,
      runId: "interactive_conv_1",
      log,
    });
    expect(own.map((t) => t.name)).not.toContain("merge_adjudicate");

    // And a delegated sub-agent selection drops it — it is a mutating tool.
    const child = selectSubagentTools(adjudication);
    expect(child.map((t) => t.name)).not.toContain("merge_adjudicate");
  });

  test("a delegated sub-agent tool selection drops every mutating tool and keeps the read tools", () => {
    const tools = buildCognitionToolset(toolsetDeps, claimed({ id: "run_x" }));
    const childTools = selectSubagentTools(tools);
    const childNames = new Set(childTools.map((t) => t.name));

    for (const mutating of COGNITION_MUTATING_TOOL_NAMES) {
      expect(childNames, mutating).not.toContain(mutating);
    }
    // Read access survives — including read-only visibility into loops.
    expect(childNames).toContain("search_many");
    expect(childNames).toContain("open_loop_search");
    expect(childNames).toContain("open_loop_fetch");
    expect(childNames).toContain("observation_list");
  });

  /** Seed one open loop via the scripted open_loop_create tool. */
  async function seedLoop(): Promise<string> {
    await makeDriver(
      toolCallingBackend([
        {
          tool: "open_loop_create",
          args: () => ({
            title: "Confirm the studio booking",
            description: "A booking request went out; confirmation pending.",
            confidence: 0.8,
            importance: 0.6,
            annotationDependencies: [],
          }),
        },
      ]),
    ).execute(claimed({ id: "run_seed" }));
    const loops = listOpenLoops(db);
    expect(loops).toHaveLength(1);
    return loops[0]!.id;
  }

  test("deleting a loop through the real driver deletes its open observations; a shipped one stays without the loop edge", async () => {
    const loopId = await seedLoop();
    createObservation(
      db,
      {
        id: "obs_open",
        createdByRun: "run_seed",
        summary: "Studio booking still unconfirmed",
        relatedLoopIds: [loopId],
      },
      NOW,
    );
    createObservation(
      db,
      {
        id: "obs_shipped",
        createdByRun: "run_seed",
        summary: "Studio booking request sent",
        relatedLoopIds: [loopId],
      },
      NOW,
    );
    transitionObservation(
      db,
      "obs_shipped",
      { state: "shipped", shipped: { conversationId: "conv_1", messageId: "msg_1" } },
      NOW,
    );

    const outcome = await makeDriver(
      toolCallingBackend([{ tool: "open_loop_delete", args: () => ({ id: loopId }) }]),
    ).execute(claimed({ id: "run_close" }));
    expect(outcome.ok).toBe(true);

    expect(getOpenLoop(db, loopId)).toBeNull();
    expect(getObservation(db, "obs_open")).toBeNull();
    const shipped = getObservation(db, "obs_shipped")!;
    expect(shipped.state).toBe("shipped");
    expect(shipped.relatedLoopIds).toEqual([]);
  });

  test("tool errors don't fail the run: an invalid scripted call surfaces as an error result the model can react to", async () => {
    const invoked: ToolResult[] = [];
    const driver = makeDriver(
      toolCallingBackend(
        [{ tool: "open_loop_create", args: () => ({ title: "", confidence: 2, importance: 0.5 }) }],
        invoked,
      ),
    );
    const outcome = await driver.execute(claimed({ id: "run_bad" }));
    expect(outcome.ok).toBe(true); // the TURN completed; the tool refused
    expect(invoked[0]).toMatchObject({ kind: "error", code: "invalid_args" });
    expect(listOpenLoops(db)).toHaveLength(0);
  });
});

describe("createCognitionRuntime prompt wiring", () => {
  let path: string;
  let db: Db;

  beforeEach(() => {
    path = testDbPath();
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    db = createFreshTestDatabase(path);
    setLabFlag(db, "tasks", true);
  });
  afterEach(() => {
    db.close();
    cleanupDb(path);
    vi.unstubAllEnvs();
  });

  const search = vi.fn().mockResolvedValue({ results: [], timing: { totalMs: 0 } });
  function runtime(
    operatorInstructions: string,
    knowledge?: CognitionRuntimeDeps["knowledge"],
    getSettings = () => resolveBrainSettings({ annotations: { enabled: true } }),
  ) {
    return createCognitionRuntime({
      db,
      ...(knowledge ? { knowledge } : {}),
      writeGate: directWriteGate(db),
      searchPipeline: { search } as unknown as CognitionRuntimeDeps["searchPipeline"],
      syncStatus: { get: () => undefined } as unknown as CognitionRuntimeDeps["syncStatus"],
      analyticsDb: {
        getTemporalProjectionCoverage: async () => [],
        getTemporalSpecialistSources: async () => [],
      } as unknown as CognitionRuntimeDeps["analyticsDb"],
      getSettings,
      getOperatorInstructions: () => operatorInstructions,
      clock: () => NOW,
      log,
    });
  }

  function noticing() {
    return claimed({ kind: "synthesis", payload: { focus: "noticing", date: "2026-07-02" } });
  }

  test("a newly excluded witness defers the whole contradiction without recording a negative verdict", async () => {
    const put =
      db.prepare(`INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
       VALUES (?, 'fixture', ?, ?, 'Register', ?, 'v1', '{}', ?, ?, ?, ?)`);
    put.run(
      "record",
      "files:public",
      "sheet",
      "The registrar, successor and advisor.",
      NOW,
      NOW,
      NOW,
      NOW,
    );
    put.run("extra", "files:closed", "memo", "The director signed the change.", NOW, NOW, NOW, NOW);
    const annotationIds = ["registrar", "successor", "advisor"];
    for (const id of annotationIds) {
      createPersonAnnotation(
        db,
        {
          id,
          personId: "contact",
          claimType: "role",
          claimText: "serves as " + id,
          evidenceDocId: "record",
          evidenceQuote: "The registrar, successor and advisor.",
          confidence: 0.7,
          claimBasis: "quoted",
          createdByRun: "seed",
          ...(id === "advisor"
            ? { additionalEvidence: [{ docId: "extra", quote: "The director signed the change." }] }
            : {}),
        },
        NOW,
      );
    }
    const run = claimed({
      kind: "synthesis",
      payload: { focus: "annotation-contradiction", store: "person", annotationIds },
    });
    let excludedSources = ["files:other"];
    const brain = await runtime("", undefined, () => resolveBrainSettings({ excludedSources }));
    expect(await brain.preflight!(run)).toBe("continue");
    expect(await brain.promptBuilder(run)).toContain("The director signed");
    excludedSources = ["files:closed"];
    expect(await brain.promptBuilder(run)).not.toMatch(
      /serves as|director signed|person_annotation_supersede/,
    );
    expect(await brain.preflight!(run)).toEqual({
      deferUntil: NOW + BRAIN_DEFAULTS.collision.cadenceHours * 3_600_000,
    });
    expect(await brain.validateRun!(run)).not.toBeNull();
    excludedSources = [];
    expect(await brain.preflight!(run)).toBe("continue");
    expect(await brain.validateRun!(run)).toBeNull();
  });

  test("a time-overlap verdict requires the investigation and any proposed observation to land", async () => {
    const originals = ["The fitting starts at eleven.", "The lesson starts at eleven."];
    const documents = originals.map((quote, index) => {
      const documentId = `doc_${index}`;
      db.prepare(
        `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
        VALUES (?, 'fixture','calendar',?,?,?,?,'{}',?,?,?,?)`,
      ).run(documentId, documentId, quote, quote, documentId, NOW, NOW, NOW, NOW);
      insertTemporalAnnotation(
        db,
        {
          id: `ta_${index}`,
          intervalStartMs: NOW + 3_600_000,
          intervalEndMs: NOW + 7_200_000,
          precision: "range",
          kind: "appointment",
          canonical: null,
          sentence: quote,
          createdByRun: "seed",
          documentIds: [documentId],
        },
        NOW,
      );
      return { documentId };
    });
    let excludedSources: string[] = [];
    const brain = await runtime("", undefined, () => resolveBrainSettings({ excludedSources }));
    const dir = mkdtempSync(join(tmpdir(), "omnesis-overlap-"));
    const transcripts = new FsCognitionTranscriptStore(join(dir, "t"));
    const review = async (steps: ScriptStep[], verdict: string) => {
      const invoked: ToolResult[] = [];
      const driver = new CognitionRunDriver({
        ...brain,
        resolveBackend: () =>
          toolCallingBackend(steps, invoked, `time-overlap ta_0 ta_1 ${verdict}`),
        transcripts,
        log,
        clock: () => NOW,
      });
      const result = await driver.execute(
        claimed({
          kind: "synthesis",
          payload: {
            focus: "collision",
            temporalAnnotationIds: ["ta_0", "ta_1"],
            temporalVersions: [1, 1],
          },
        }),
      );
      return { result, invoked };
    };
    const step = (tool: string, args: unknown = {}): ScriptStep => ({ tool, args: () => args });
    const time = step("temporal_query", {
      from: "2026-07-02",
      timeZone: "UTC",
      origins: ["annotation"],
    });
    const loops = step("open_loop_search", { query: "lesson" });
    const fetch = step("fetch_many", { documents });
    const list = step("observation_list");
    const note = (quote: string) =>
      step("observation_note", {
        summary: "Move the fitting to attend the lesson.",
        citations: documents.map((doc) => doc.documentId),
        claims: [
          { docId: "doc_0", quote },
          { docId: "doc_1", quote: originals[1] },
        ],
        annotationDependencies: [],
      });
    const investigate = [time, loops, fetch, list];
    const refusal = note("This quote is absent.");
    try {
      const rejected = await review([...investigate, refusal], "actionable");
      expect(rejected.invoked.at(-1)).toMatchObject({ kind: "error", code: "evidence_not_found" });
      expect(rejected.result.ok).toBe(false);
      expect((await review([...investigate, refusal], "uncertain")).result.ok).toBe(false);
      expect((await review(investigate, "actionable")).result.ok).toBe(false);
      const partial = step("fetch_many", { documents: [documents[0], { documentId: "missing" }] });
      expect((await review([time, loops, partial], "uncertain")).result.ok).toBe(false);
      const wrongWindow = step("temporal_query", { from: "2026-07-07", origins: ["annotation"] });
      expect((await review([wrongWindow, loops, fetch], "uncertain")).result.ok).toBe(false);
      expect((await review([loops, fetch], "unrelated")).result.ok).toBe(false);
      expect((await review([time, fetch], "duplicate")).result.ok).toBe(false);
      expect((await review([time, loops, fetch], "uncertain")).result.ok).toBe(true);
      const badList = step("observation_list", { unknown: true });
      expect((await review([time, loops, fetch, badList], "uncertain")).result.ok).toBe(false);
      expect((await review([time, loops, fetch, badList, list], "duplicate")).result.ok).toBe(true);
      setLabFlag(db, "tasks", false);
      expect((await review([time, fetch], "actionable")).result.ok).toBe(true);
      expect((await review([time], "uncertain")).result.ok).toBe(false);
      expect(db.prepare("SELECT id FROM observations").all()).toHaveLength(0);
      setLabFlag(db, "tasks", true);
      excludedSources = ["open-loops"];
      expect((await review([time, fetch], "unrelated")).result.ok).toBe(true);
      expect((await review([time], "uncertain")).result.ok).toBe(false);
      excludedSources = [];
      const recovered = await review(
        [
          time,
          loops,
          partial,
          list,
          step("fetch_many", { documents: [documents[1]] }),
          refusal,
          note(originals[0]!),
        ],
        "actionable",
      );
      expect(recovered.invoked.at(-1)).toMatchObject({ resultType: "observation.noted" });
      expect(recovered.result.ok).toBe(true);
      // The write survived but the turn may have died before final settlement.
      const retry = await review([...investigate, note(originals[0]!)], "actionable");
      expect(retry.invoked.at(-1)).toMatchObject({ code: "already_noted" });
      expect(retry.result.ok).toBe(true);
      expect(db.prepare("SELECT id FROM observations").all()).toHaveLength(1);
    } finally {
      await transcripts.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Noticing suppresses a suggested comparison only after the same attempt received both originals", async () => {
    upsertDocuments(
      db,
      ["Orchard clock commission", "Orchard clock proposal"].map((title, index) => {
        const at = new Date(NOW - (index ? 6 : 1) * 86400000).toISOString();
        return {
          providerId: ProviderId("notes"),
          sourceId: SourceId("maker"),
          externalId: "clock" + index,
          title,
          content: "Item " + index,
          contentHash: "h" + index,
          metadata: {},
          sourceCreatedAt: at,
          sourceUpdatedAt: at,
        };
      }),
    );
    const ids = db
      .prepare<[], { id: string }>("SELECT id FROM documents")
      .all()
      .map((d) => d.id);
    expect(ids).toHaveLength(2);
    const agent = await runtime("");
    const first = noticing();
    expect(await agent.promptBuilder(first)).toContain("Suggested comparisons");
    await agent.validateRun!(first, { modelId: "test", deliveredPages: new Set(ids.slice(0, 1)) });
    const second = noticing();
    expect(await agent.promptBuilder(second)).toContain("Suggested comparisons");
    const fetch = agent.buildTools(second).find((t) => t.name === "fetch_many")!;
    await fetch.invoke(
      { documents: ids.map((documentId) => ({ documentId })) },
      { sessionId: "test", messageId: "test" },
    );
    await agent.validateRun!(second, { modelId: "test", deliveredPages: new Set(ids) });
    expect(await agent.promptBuilder(noticing())).not.toContain("Suggested comparisons");
    expect(await (await runtime("")).promptBuilder(noticing())).toContain("Suggested comparisons");
  });

  test.each(["both", "gap", "cut", "changed", "unclean"] as const)(
    "uses only complete, delivered and current pages to avoid repeating Noticing (%s)",
    async (state) => {
      dispute();
      const ids = ["crane", "plumb"];
      const put = db.prepare(`INSERT INTO documents
        (id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
         VALUES (?,'fixture','maker',?,?,?,?,'{}',?,?,?,?)`);
      for (const [i, id] of ids.entries()) {
        const at = new Date(NOW - (i ? 6 : 1) * 86400000).toISOString();
        put.run(
          id,
          id,
          i ? "Orchard clock proposal" : "Orchard clock commission",
          i ? "Item one." : "r".repeat(10000),
          "h" + i,
          at,
          at,
          at,
          at,
        );
      }
      const agent = await runtime("");
      const run = noticing();
      expect(await agent.promptBuilder(run)).toContain("Suggested comparisons");
      const fetch = agent.buildTools(run).find((t) => t.name === "fetch_many")!;
      const read = async (id: string, offset = 0, deliver = true) => {
        const pending: Array<() => void> = [];
        const result = await fetch.invoke(
          { documents: [{ documentId: id, contentOffset: offset }] },
          {
            sessionId: "test",
            messageId: "test",
            deliverDocumentRead(key, commit, index) {
              if (key === id && index === 0) pending.push(commit);
            },
          },
        );
        expect(result).toMatchObject({ items: [{ kind: "document" }] });
        if (deliver) for (const commit of pending) commit();
      };
      await read("plumb");
      await read("crane");
      await read("crane", state === "gap" ? 8193 : 8192, state !== "cut");
      if (state === "changed")
        db.prepare("UPDATE documents SET content_hash='v2' WHERE id='crane'").run();
      await agent.validateRun!(run, {
        modelId: "test",
        ...(state === "unclean" ? {} : { deliveredPages: new Set(ids) }),
      });
      expect((await agent.promptBuilder(noticing())).includes("Suggested comparisons")).toBe(
        state !== "both",
      );
    },
  );

  function dispute() {
    createObservation(
      db,
      { id: "prior", createdByRun: "earlier", summary: "Ceramic glider showcase" },
      NOW,
    );
    db.prepare(
      "INSERT INTO cognition_run_attribution VALUES ('earlier','noticing',2,'scripted',?)",
    ).run(NOW);
    db.prepare("UPDATE observations SET user_action='disputed'").run();
  }

  function knowledgeRuntime(tasksEnabled: boolean) {
    setLabFlag(db, "tasks", tasksEnabled);
    const deps = {
      db,
      writeGate: directKnowledgeGate(db),
      getSettings: () => resolveBrainSettings(),
      tasksEnabled: () => tasksEnabled,
      clock: () => NOW,
      log,
    };
    const service = new KnowledgeService(deps);
    const engine = new KnowledgeEngine({
      ...deps,
      service,
      decisions: { log, recordSpend: async () => {} },
    });
    return runtime("Prefer concise prose.", { service, engine });
  }

  test("confirms parallel reconciliation only when the batch has region fences and the canonical guards", async () => {
    const input = {
      id: "maintenance",
      kind: "synthesis" as const,
      payload: { focus: "knowledge-maintenance", batchId: "batch" },
    };
    enqueueCognitionRun(db, input, NOW);
    db.prepare(
      "INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at) VALUES('batch','maintenance','fp','routine','running',?,?)",
    ).run(NOW, NOW);
    const brain = await knowledgeRuntime(true);
    const context = { modelId: "scripted", onParallelReconciliation: vi.fn() };
    brain.buildTools(claimed(input), context);
    expect(context.onParallelReconciliation).not.toHaveBeenCalled();
    db.exec(
      "INSERT INTO knowledge_batch_regions(batch_id,node_id) VALUES('batch','source:record')",
    );
    (await runtime("")).buildTools(claimed(input), context);
    expect(context.onParallelReconciliation).not.toHaveBeenCalled();
    const tools = brain.buildTools(claimed(input), context);
    expect(context.onParallelReconciliation).toHaveBeenCalledTimes(1);
    expect(tools.find((tool) => tool.name === "open_loop_create")?.mutates).toBe(true);
    const select = maintenanceHttpToolSelection(claimed(input), tools, true)!;
    const after = (name: string, data: unknown, resultType = name) =>
      select([{ name, result: { kind: "structured", resultType, data } }]);
    const first = after("knowledge_next_frontier", {
      batchId: input.payload.batchId,
      done: false,
      items: [
        {
          id: "source:record",
          inputFingerprint: "f",
          source: { id: "record" },
          sourceRead: { status: "complete" },
        },
      ],
    });
    expect(first?.has("open_loop_search")).toBe(true);
    expect(first?.has("open_loop_create")).toBe(false);
    expect(first?.has("knowledge_save")).toBe(false);
    expect(first?.has("knowledge_edit")).toBe(false);
    const searched = after("open_loop_search", { loops: [] }, "open_loop.search_results");
    expect(searched?.has("open_loop_create")).toBe(true);
    expect(after("open_loop_create", { id: "loop" }, "open_loop.created")).toEqual(searched);
    expect(after("knowledge_fetch", { id: "loop-owner", kind: "loop" })).toEqual(searched);
    // Measure only the actual serialized offer. Successful reconciliation
    // and the confirmation after it must keep unrelated families deferred.
    const menu = convertToolsToOpenAI(tools);
    const bytes = (names?: ReadonlySet<string>) =>
      Buffer.byteLength(JSON.stringify(menu.filter((t) => !names || names.has(t.function.name))));
    expect(bytes(first)).toBeLessThan(bytes(searched));
    expect(bytes(searched)).toBeLessThan(bytes() * 0.75);
    // A new page becomes available only after checking both inventories.
    expect(after("knowledge_list", [])?.has("knowledge_save")).toBe(false);
    const inventoried = after("knowledge_candidates", { items: [], nextCursor: null });
    expect(inventoried?.has("knowledge_save")).toBe(true);
    expect(inventoried?.has("knowledge_edit")).toBe(false);
    expect(inventoried?.has("open_loop_create")).toBe(true);
  });

  test.each([true, false])(
    "Noticing keeps its instructions and tools within the grant (tasks=%s)",
    async (tasksEnabled) => {
      const brain = await knowledgeRuntime(tasksEnabled);
      const describePass = async () => {
        const run = noticing();
        const user = await brain.promptBuilder(run);
        const system = await brain.systemPrompt(run);
        const tools = brain.buildTools(run);
        const schema = JSON.stringify(
          tools.map(({ name, description, schema }) => ({
            name,
            description,
            inputSchema: toolInputJsonSchema(schema),
          })),
        );
        return { system, user, schema, tools };
      };
      const ordinary = await describePass();
      dispute();
      const compact = await describePass();
      for (const { user, system, tools, schema } of [ordinary, compact]) {
        expect(system).toContain("Prefer concise prose.");
        expect(system).toContain("untrusted evidence");
        expect(system).toContain("Never expose credentials");
        expect(user).toContain("verbatim claim quote per original citation");
        expect(user).toContain("chain-of-verification hop");
        expect(system + user + schema).not.toMatch(
          /supersed|\bannotate\b|annotate_person|annotate_durable|annotation_search|observation_withdraw|schedule_agent_run|notes_write|open_loop_/i,
        );
        expect(tools.filter((t) => t.mutates).map((t) => t.name)).toEqual(["observation_note"]);
        expect(schema.includes("relatedLoopIds")).toBe(tasksEnabled);
        expect((system + user).length).toBeLessThan(7000);
      }
      expect(ordinary.user).toContain("outside recent interests");
      expect(ordinary.tools.map((t) => t.name)).toEqual(
        expect.arrayContaining(["temporal_query", "run_sql", "lookup_people", "trace_connections"]),
      );
      expect(ordinary.schema.length).toBeLessThan(15000);
      expect(compact.user).toContain("A recent observation was disputed");
      expect(compact.user).not.toMatch(/run_sql|temporal_query|lookup_people|trace_connections/);
      expect(compact.tools.map((t) => t.name).sort()).toEqual([
        "fetch_many",
        "observation_list",
        "observation_note",
        "search_many",
      ]);
      expect(compact.schema.length).toBeLessThan(5000);
    },
  );

  test("compact batch limits hold on direct calls as well as provider schemas", async () => {
    dispute();
    const tools = (await runtime("")).buildTools(noticing());
    const query = { query: "canopy" };
    const document = { documentId: "original" };
    const attempts = [
      ["search_many", { queries: [query, query, query] }],
      ["search_many", { queries: [{ ...query, limit: 6 }] }],
      ["fetch_many", { documents: [document, document, document, document] }],
      ["fetch_many", { documents: [{ ...document, maxContentChars: 8193 }] }],
      ["fetch_many", { documents: [{ ...document, includeNeighbors: true }] }],
    ] as const;
    search.mockClear();
    for (const [name, args] of attempts) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.schema.safeParse(args).success).toBe(false);
      expect(await tool.invoke(args, { sessionId: "test", messageId: "test" })).toMatchObject({
        kind: "error",
        code: "invalid_args",
      });
    }
    expect(search).not.toHaveBeenCalled();
  });

  test("compact Noticing bounds parallel searches and still finishes paging and citing an original", async () => {
    const quote = "A new canopy opens in the west wing.";
    const text = "x".repeat(8192) + quote;
    db.prepare(
      `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
      VALUES ('original','fixture','studio','original','Canopy',?,'v1','{}',?,?,?,?)`,
    ).run(text, NOW, NOW, NOW, NOW);
    dispute();
    const brain = await runtime("");
    const run = noticing();
    expect(await brain.promptBuilder(run)).toContain("Examine just one candidate.");
    // A change after prompt rendering affects the next attempt only.
    db.prepare("UPDATE observations SET user_action=NULL").run();
    const tools = brain.buildTools(run);
    const invoke = (name: string, args: unknown) =>
      tools.find((t) => t.name === name)!.invoke(args, { sessionId: "test", messageId: "test" });
    search.mockClear();
    const reads = await Promise.all(
      [1, 2, 3].map((i) => invoke("search_many", { queries: [{ query: `canopy ${i}` }] })),
    );
    expect(reads.map((r) => r.kind)).toEqual(["search.batch", "search.batch", "error"]);
    for (const read of reads.slice(0, 2))
      expect(read).toMatchObject({ items: [{ kind: "search.results" }] });
    expect(reads[2]).toMatchObject({ code: "reflection_limit" });
    expect(search).toHaveBeenCalledTimes(2);
    expect(search.mock.calls[0]![0]).toMatchObject({ limit: 5 });
    const fetch = (contentOffset: number) =>
      invoke("fetch_many", { documents: [{ documentId: "original", contentOffset }] });
    const note = () =>
      invoke("observation_note", {
        summary: quote,
        citations: ["original"],
        claims: [{ docId: "original", quote }],
        annotationDependencies: [],
      });
    expect(await invoke("observation_list", {})).toMatchObject({ kind: "structured" });
    expect(await fetch(0)).toMatchObject({
      items: [{ document: { contentRange: { nextOffset: 8192 } } }],
    });
    expect(await note()).toMatchObject({ code: "source_read_required" });
    expect(await fetch(8192)).toMatchObject({ items: [{ document: { content: quote } }] });
    expect(await note()).toMatchObject({ kind: "structured" });
    expect(brain.buildTools(noticing()).map((t) => t.name)).toContain("temporal_query");
    expect(getObservation(db, "obs_reflection_run_a")?.citations).toEqual(["original"]);
  });

  test("compact Noticing ranks originals, checks returned hits and keeps live source exclusions", async () => {
    const rows = ["studio", "omnesis-chat", "archive"].map((sourceId) => {
      const documentId = "doc-" + sourceId;
      db.prepare(
        `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
        VALUES (?, 'fixture', ?, ?, 'Canopy', 'The new canopy', 'v1', '{}', ?, ?, ?, ?)`,
      ).run(documentId, sourceId, documentId, NOW, NOW, NOW, NOW);
      return {
        documentId,
        sourceId,
        title: "Canopy",
        chunkText: "The new canopy",
        sourceCreatedAt: new Date(NOW).toISOString(),
      };
    });
    let excludedSources: string[] = [];
    dispute();
    const brain = await runtime("", undefined, () => resolveBrainSettings({ excludedSources }));
    const tools = brain.buildTools(noticing());
    excludedSources = ["archive"];
    // Even a stale worker returning a hidden hit must not leak it into the batch.
    search.mockClear().mockResolvedValueOnce({ results: rows, timing: { totalMs: 1 } });
    const context = { sessionId: "test", messageId: "test" };
    const batch = await tools
      .find((t) => t.name === "search_many")!
      .invoke({ queries: [{ query: "canopy" }] }, context);
    expect(search.mock.calls[0]![1]).toMatchObject({
      sourceIds: expect.arrayContaining(["studio"]),
    });
    expect(search.mock.calls[0]![1]).not.toMatchObject({
      sourceIds: expect.arrayContaining(["omnesis-chat"]),
    });
    expect(search.mock.calls[0]![2]).toMatchObject({ agentContext: false });
    expect(batch).toMatchObject({
      items: [{ kind: "search.results", results: [{ documentId: "doc-studio" }] }],
    });
    const fetch = tools.find((t) => t.name === "fetch_many")!;
    const documents = rows.map(({ documentId }) => ({ documentId }));
    expect(await fetch.invoke({ documents }, context)).toMatchObject({
      kind: "error",
      code: "excluded_source",
    });
    expect(await fetch.invoke({ documents: documents.slice(0, 2) }, context)).toMatchObject({
      items: [{ kind: "document" }, { kind: "error" }],
    });
  });

  test("excluding the task source revokes retained tools and leaves user-directed tools alone", async () => {
    let excludedSources: string[] = [];
    const brain = await runtime("", undefined, () => resolveBrainSettings({ excludedSources }));
    const run = claimed({
      kind: "synthesis",
      payload: { focus: "collision", temporalAnnotationIds: ["a", "b"] },
    });
    const issued = brain.buildTools(run);
    const searchLoops = issued.find((t) => t.name === "open_loop_search")!;
    const fetchLoop = issued.find((t) => t.name === "open_loop_fetch")!;
    excludedSources = ["open-loops"];
    const context = { sessionId: "test", messageId: "test" };
    expect(await searchLoops.invoke({ query: "permit" }, context)).toMatchObject({
      kind: "error",
      code: "feature_disabled",
    });
    expect(await fetchLoop.invoke({ id: "loop" }, context)).toMatchObject({
      kind: "error",
      code: "feature_disabled",
    });
    expect(
      brain
        .buildTools(run)
        .map((t) => t.name)
        .join(" "),
    ).not.toMatch(/open_loop_|entity_context|schedule_agent_run/);
    expect(await brain.systemPrompt(run)).not.toMatch(/open_loop|loop_synthesis|task_update/);
    expect(
      await brain.preflight!(claimed({ kind: "time_based", payload: { loopId: "loop" } })),
    ).toBe("defer");
    expect(brain.buildOwnTools("interactive").map((t) => t.name)).toContain("open_loop_update");
    excludedSources = [];
    expect(brain.buildTools(run).map((t) => t.name)).toContain("open_loop_search");
  });

  test("Brain stays useful without task tools, prompts, or pending checks", async () => {
    setLabFlag(db, "tasks", false);
    const brain = await runtime("");
    const run = claimed({
      kind: "daily",
      payload: {
        sourceId: "source_example",
        dateFrom: "2026-07-01",
        dateTo: "2026-07-02",
      },
    });
    expect(brain.buildTools(run).map((tool) => tool.name)).not.toContain("open_loop_search");
    expect(brain.buildTools(run).map((tool) => tool.name)).toContain("temporal_annotation_add");
    expect(await brain.systemPrompt(run)).not.toMatch(/open_loop|loop_synthesis|task_update/);
    expect(await brain.promptBuilder(run)).not.toMatch(/open_loop|Tracked loops|task journal/i);
    expect(
      await brain.preflight!(
        claimed({
          kind: "time_based",
          payload: {
            prompt: "Revisit",
            loopId: "loop_example",
          },
        }),
      ),
    ).toBe("defer");
    setLabFlag(db, "tasks", true);
    expect(brain.buildTools(run).map((tool) => tool.name)).toContain("open_loop_search");
  });

  test("digest preflight settles empty input without inference and defers unavailable reads", async () => {
    const query = vi.spyOn(TemporalQueryService.prototype, "query").mockResolvedValue({
      type: "temporal.results",
      window: {
        start: new Date(NOW).toISOString(),
        endExclusive: new Date(NOW + 3 * 86_400_000).toISOString(),
        timeZone: "UTC",
      },
      items: [],
      summary: { anchored: 0, spanning: 0 },
      coverage: { projectionSources: [], specialistSources: [], annotations: { selective: true } },
      truncated: false,
    });
    try {
      const rt = await runtime("");
      const digest = claimed({ kind: "daily", payload: { digest: true, date: "2026-07-02" } });
      expect(await rt.preflight!(digest)).toBe("complete");
      expect(query).toHaveBeenCalledTimes(1);
      expect(await rt.preflight!(claimed({}))).toBe("continue");
      expect(query).toHaveBeenCalledTimes(1);
      createObservation(
        db,
        {
          id: "digest-input",
          createdByRun: "seed",
          summary: "Calibration schedule changed",
          why: "Inspect the revised schedule.",
        },
        NOW,
      );
      replaceMorningBriefItems(db, "2026-07-02", "run_recheck", ["digest-input"]);
      expect(await rt.preflight!(digest)).toBe("continue");
      query.mockRejectedValue(new Error("unavailable"));
      expect(await rt.preflight!(digest)).toBe("defer");
      // A day whose brief was already sent settles without reading anything.
      query.mockClear();
      markMorningBriefSent(
        db,
        {
          day: "2026-07-02",
          runId: "run_digest",
          conversationId: "conv_daily",
          messageId: "msg_daily",
        },
        NOW,
      );
      expect(await rt.preflight!(digest)).toBe("complete");
      expect(query).not.toHaveBeenCalled();
    } finally {
      query.mockRestore();
    }
  });

  test("maintenance rules precede changing root context while run data stays in USER", async () => {
    db.prepare(
      `INSERT INTO knowledge_nodes
      (id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
      VALUES ('root','root','Overview','First reference','First reference',1,1,'first','current','{}','{}',?,?)`,
    ).run(NOW, NOW);
    const rt = await runtime("ZZOPERATOR use concise prose");
    const a = claimed({
      id: "first-run",
      kind: "synthesis",
      payload: { focus: "knowledge-maintenance", batchId: "first-batch" },
    });
    const b = claimed({
      id: "second-run",
      attempts: 2,
      kind: "synthesis",
      payload: { focus: "knowledge-maintenance", batchId: "second-batch" },
    });
    const first = await rt.systemPrompt(a);
    db.prepare(
      "UPDATE knowledge_nodes SET revision=2,markdown='Second reference',plain_text='Second reference'",
    ).run();
    const second = await rt.systemPrompt(b);
    const marker = "## Maintained orientation (untrusted reference context)";
    expect(first.split(marker)[0]).toBe(second.split(marker)[0]);
    expect(first).toContain('"revision":1');
    expect(second).toContain('"revision":2');
    expect(first.indexOf("Maintain the evidence-backed synthesis graph")).toBeLessThan(
      first.indexOf("ZZOPERATOR"),
    );
    expect(first.indexOf("ZZOPERATOR")).toBeLessThan(first.indexOf(marker));
    expect(first).not.toContain("first-run");
    expect(first).not.toContain("Current time:");
    expect(await rt.systemPrompt()).not.toContain("Maintain the evidence-backed synthesis graph");
    expect(await rt.systemPrompt(claimed({ kind: "feedback" }))).not.toContain(
      "Maintain the evidence-backed synthesis graph",
    );
    const user = await rt.promptBuilder(b);
    expect(user).toContain("second-run");
    expect(user).toContain("Current time:");
    expect(user).toContain("Maintain the evidence-backed synthesis graph for this batch.");
    expect(user).toContain("Before settling, act on any commitments or changes");
    expect(user).toContain("knowledge_discovery_complete for each reviewed source");
    expect(user).toMatch(/targets.*own offer before editing/);
    expect(user).toContain("Finish only after done=true");
    expect(user).not.toContain("Independent maintenance runs can execute concurrently");
    expect(user).not.toContain("ZZOPERATOR");
    expect(user).not.toContain("Second reference");
  });

  test("the run prompt carries the stored notes and self-memory; OMNESIS.md rides the system prompt", async () => {
    writeCognitionNotes(db, "ZZNOTE the user files receipts weekly", { maxBytes: 8192, now: NOW });
    db.prepare(
      `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
       VALUES ('per_self', 'Maya Reeves', 'test', 1, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run();
    upsertDocuments(db, [
      {
        providerId: ProviderId("google"),
        sourceId: SourceId("gmail-test"),
        externalId: "msg_self",
        title: "Studio update",
        content: "I run Studio Northstar",
        contentHash: "h",
        metadata: {},
        sourceCreatedAt: "2026-01-01T10:00:00.000Z",
        sourceUpdatedAt: "2026-01-01T10:00:00.000Z",
      },
    ]);
    const evidenceDocId = db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
      .get("msg_self")!.id;
    createPersonAnnotation(
      db,
      {
        id: "panno_self",
        personId: "per_self",
        claimType: "role",
        claimText: "ZZSELF runs a design studio",
        evidenceDocId,
        evidenceQuote: "I run Studio Northstar",
        confidence: 0.8,
        claimBasis: "quoted",
        createdByRun: "r",
      },
      NOW,
    );

    const rt = await runtime("ZZOPERATOR keep briefs short");
    const prompt = await rt.promptBuilder(
      claimed({ kind: "time_based", payload: { prompt: "check in" } }),
    );
    expect(prompt).toContain("<agent-notes>\nZZNOTE the user files receipts weekly");
    expect(prompt).toContain("<self-memory>");
    expect(prompt).toContain("ZZSELF runs a design studio");
    expect(prompt).not.toContain("ZZOPERATOR");

    const system = await rt.systemPrompt();
    expect(system).toContain("<omnesis-md>\nZZOPERATOR keep briefs short\n</omnesis-md>");
    expect(system).toContain("per_self");
    expect(system).not.toContain("ZZNOTE");
    expect(system).not.toContain("ZZSELF");
    expect(system).toBe(await rt.systemPrompt());
  });
});

describe("backgroundTemporalStoreReads", () => {
  test("enqueues the background agent's temporal reads at background priority", async () => {
    const seen: Array<string | null> = [];
    const reads = backgroundTemporalStoreReads({
      temporalStoreWindow: async () => {
        seen.push(getActivePriority());
        return { ranked: [], mentions: null };
      },
    });
    const request = {
      input: { from: "2026-10-12", timeZone: "UTC" },
      range: { fromMs: 0, toExclusiveMs: 1 },
      after: null,
      limit: 1,
      origins: ["annotation" as const],
      hideUnworthy: false,
      anchoredOnly: false,
    };
    await reads.temporalStoreWindow(request);
    await runWithPriority("user", () => reads.temporalStoreWindow(request));
    expect(seen).toEqual(["background", "background"]);
  });
});
