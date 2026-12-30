// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The observation tools (`observation_note`, `observation_withdraw`,
 * `observation_list`) over a real SQLite store and the direct write gate:
 * argument validation, the evidence firewall (readable, original, verbatim
 * quotes), self-authorship, scoring at note time, supersession and the
 * listing window.
 */

import { existsSync, unlinkSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildBuiltinTools } from "@omnesis/agent";
import { createLogger, type DecisionCapability, type ToolResult } from "@omnesis/core";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { createGatewayDocumentPort } from "../../agent/ports.js";
import { TemporalQueryService } from "../../enrichment/temporal/temporal-query-service.js";
import {
  insertTemporalAnnotation,
  invalidateTemporalAnnotation,
  updateTemporalAnnotation,
} from "../../enrichment/temporal-annotations/storage.js";
import { upsertDocuments } from "../../db.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { withKnowledgeSourceReadReceipts } from "../knowledge/source-read-receipts.js";
import { readKnowledgeSourceRevision } from "../knowledge/source-revision.js";
import { advanceKnowledgeCascade } from "../knowledge/storage-invalidation.js";
import { ledgerScans, recordStatements } from "../knowledge/test-utils.js";
import { recheckObservations } from "../observations/recheck.js";
import { DEFAULT_SALIENCE_THRESHOLDS } from "../observations/salience.js";
import { createTemporalReview } from "../reconcile/temporal-review.js";
import { createBrainSourceFence } from "../source-exclusion.js";
import { currentMorningObservationIds } from "../storage/morning-brief-items.js";
import { createOpenLoop, deleteOpenLoop } from "../storage/open-loops.js";
import {
  createObservation,
  getObservation,
  transitionObservation,
} from "../storage/observations.js";
import { renderMorningBriefItemLines } from "./digest-inputs.js";
import { createOpenLoopMirror } from "./mirror.js";
import {
  buildCognitionOwnTools,
  COGNITION_MUTATING_TOOL_NAMES,
  type CognitionToolDeps,
} from "./tools.js";
import type { ObservationScoringInput } from "../observations/noting.js";
import type { SearchPort, ToolHandle } from "@omnesis/agent";
import type Database from "better-sqlite3";

type Db = Database.Database;

const log = createLogger("test").child("observation-tools");
const CTX = { sessionId: "S", messageId: "M" };
const DAY = 86_400_000;

function doc(
  externalId: string,
  content: string,
  documentType = "email",
  sourceId = "gmail-test",
): DocumentInput {
  return {
    providerId: ProviderId("google"),
    sourceId: SourceId(sourceId),
    externalId,
    title: `Message ${externalId}`,
    content,
    contentHash: createHash("sha256").update(content).digest("hex"),
    sourceCreatedAt: "2026-07-01T09:00:00.000Z",
    sourceUpdatedAt: "2026-07-01T09:00:00.000Z",
    metadata: { documentType },
  };
}

const emptySearch: SearchPort = {
  // eslint-disable-next-line @typescript-eslint/require-await
  async search(input) {
    return { query: input.query, durationMs: 0, results: [] };
  },
};

function structured(result: ToolResult): { resultType: string; data: Record<string, unknown> } {
  if (result.kind !== "structured")
    throw new Error(`expected a structured result, got ${JSON.stringify(result)}`);
  return { resultType: result.resultType, data: result.data as Record<string, unknown> };
}

function errorCode(result: ToolResult): string {
  if (result.kind !== "error") throw new Error(`expected an error, got ${JSON.stringify(result)}`);
  return result.code;
}

describe("observation tools", () => {
  let path: string;
  let db: Db;
  let nowMs: number;
  let seq: number;
  let tools: ToolHandle[];

  function build(overrides: Partial<CognitionToolDeps> = {}): ToolHandle[] {
    const writeGate = directWriteGate(db);
    return buildCognitionOwnTools({
      db,
      writeGate,
      searchPort: emptySearch,
      mirror: createOpenLoopMirror({ db, writeGate, log }),
      getNotesMaxBytes: () => 8192,
      clock: () => nowMs,
      runId: "run_obs_1",
      idGen: () => `id${++seq}`,
      log,
      ...overrides,
    });
  }

  function tool(name: string): ToolHandle {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`no tool ${name}`);
    return t;
  }

  function note(args: Record<string, unknown>): Promise<ToolResult> {
    return tool("observation_note").invoke({ annotationDependencies: [], ...args }, CTX);
  }

  async function readOriginals(ids: string[]) {
    const documents = ids.map((documentId) => ({ documentId }));
    const read = await tool("fetch_many").invoke({ documents }, CTX);
    expect(read).toMatchObject({ items: ids.map(() => ({ kind: "document" })) });
  }

  async function startNoticing(
    ids: string[],
    overrides: Partial<CognitionToolDeps> = {},
    beforeNote?: () => Promise<void>,
  ) {
    const write = build({ ...overrides, noticing: true }).find(
      (t) => t.name === "observation_note",
    )!;
    const readers = buildBuiltinTools({
      ports: { search: emptySearch, document: createGatewayDocumentPort(db) },
    });
    tools = withKnowledgeSourceReadReceipts(
      db,
      [
        ...readers,
        {
          ...write,
          async invoke(args, context) {
            await beforeNote?.();
            return write.invoke(args, context);
          },
        },
      ],
      { requireObservationReads: true },
    );
    await readOriginals(ids);
  }

  function docId(externalId: string): string {
    return db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
      .get(externalId)!.id;
  }

  function markAuthor(documentId: string, personId: string, role = "author"): void {
    db.prepare(
      "INSERT INTO document_people (document_id, person_id, role, source_id) VALUES (?, ?, ?, 'test')",
    ).run(documentId, personId, role);
  }

  function addPerson(id: string, isSelf: boolean): void {
    db.prepare(
      `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
       VALUES (?, ?, 'contacts', ?, '2020-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run(id, isSelf ? "Me" : "Maya Reeves", isSelf ? 1 : 0);
  }

  beforeEach(() => {
    path = fixtureJoin(fixtureTmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(path);
    nowMs = Date.parse("2026-07-02T10:00:00.000Z");
    seq = 0;
    upsertDocuments(db, [
      doc("lease", "The studio lease renewal form is due back by Friday 10 July."),
      doc("dentist", "Your dental check-up is confirmed for Tuesday at 9am."),
      doc("synth", "A generated synthesis about the lease.", "knowledge"),
    ]);
    tools = build();
  });
  afterEach(() => {
    db.close();
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      if (existsSync(path + suffix)) unlinkSync(path + suffix);
  });

  test("both writing observation tools are in the mutating set; listing is not", () => {
    expect(COGNITION_MUTATING_TOOL_NAMES.has("observation_note")).toBe(true);
    expect(COGNITION_MUTATING_TOOL_NAMES.has("observation_withdraw")).toBe(true);
    expect(COGNITION_MUTATING_TOOL_NAMES.has("observation_list")).toBe(false);
    expect(tool("observation_note").mutates).toBe(true);
    expect(tool("observation_withdraw").mutates).toBe(true);
  });

  describe("time overlap observations", () => {
    const originals = [
      doc("class", "The design class starts at noon."),
      doc("pickup", "Collect the prints at noon."),
    ];
    async function startOverlap(indirect: boolean, overrides: Partial<CognitionToolDeps> = {}) {
      upsertDocuments(db, originals);
      const [first, second] = [docId("class"), docId("pickup")];
      if (indirect) {
        createOpenLoop(
          db,
          {
            id: "loop_pickup",
            title: "Collect the prints",
            createdByRun: "seed",
            confidence: 0.8,
            importance: 0.5,
            docs: [second],
          },
          nowMs,
        );
        db.prepare(
          `INSERT INTO document_temporal_projections
          (id, source_id, document_id, document_external_id, slot, start_ms, end_exclusive_ms,
           start_canonical, end_canonical, precision, all_day, label, kind, modality, status, projected_at)
          VALUES ('tp_class', 'gmail-test', ?, 'class','scheduled',?,?, '2026-07-02T12:00:00Z',
            '2026-07-02T13:00:00Z','instant',0,'Class','event','scheduled','active','2026-07-01')`,
        ).run(first, nowMs + 7_200_000, nowMs + 10_800_000);
      }
      for (const item of originals) {
        const isClass = item.externalId === "class";
        insertTemporalAnnotation(
          db,
          {
            id: "ta_" + item.externalId,
            createdByRun: "seed",
            sentence: item.content,
            precision: "range",
            canonical: null,
            intervalStartMs: nowMs + 7_200_000,
            intervalEndMs: nowMs + (isClass ? 10_800_000 : 9_000_000),
            documentIds: indirect ? [] : [docId(item.externalId)],
            loopIds: indirect && !isClass ? ["loop_pickup"] : [],
            projectionIds: indirect && isClass ? ["tp_class"] : [],
          },
          nowMs,
        );
      }
      const sourceFence = createBrainSourceFence(db, () => []);
      const review = createTemporalReview(
        db,
        {
          focus: "collision",
          temporalAnnotationIds: ["ta_class", "ta_pickup"],
          temporalVersions: [1, 1],
        },
        sourceFence,
        overrides.tasksEnabled ?? (() => true),
        () => nowMs,
      )!;
      const temporal = new TemporalQueryService(db);
      const readers = buildBuiltinTools({
        experimental: true,
        ports: {
          search: emptySearch,
          document: createGatewayDocumentPort(db),
          temporal: { query: (input) => temporal.query(input) },
        },
      });
      tools = review.wrap(
        review.reads.wrap([
          ...readers,
          ...build({ sourceFence, ...overrides, temporalReview: review }),
        ]),
      );
      await tool("temporal_query").invoke(
        { from: "2026-07-02", timeZone: "UTC", origins: ["annotation"] },
        CTX,
      );
      await tool("open_loop_search").invoke({ query: "prints" }, CTX);
      await tool("observation_list").invoke({}, CTX);
      return {
        summary: "Move the pickup to attend class.",
        citations: [first, second],
        claims: originals.map((item) => ({ docId: docId(item.externalId), quote: item.content })),
      };
    }

    test.each(["move", "delete", "edit and revert", "expiry", "tasks disabled", "queued change"])(
      "rejects a pair that changes before commit (%s)",
      async (change) => {
        const gate = directWriteGate(db);
        let tasks = true;
        const scoreObservation = vi.fn(() => {
          if (change === "move")
            updateTemporalAnnotation(
              db,
              "ta_pickup",
              { intervalStartMs: nowMs + DAY, intervalEndMs: nowMs + DAY },
              nowMs,
            );
          if (change === "delete") invalidateTemporalAnnotation(db, "ta_class", nowMs);
          if (change === "edit and revert") {
            updateTemporalAnnotation(db, "ta_pickup", { sentence: "Collect next week." }, nowMs);
            updateTemporalAnnotation(db, "ta_pickup", { sentence: originals[1]!.content }, nowMs);
          }
          if (change === "expiry") nowMs += 9_000_001;
          if (change === "tasks disabled") tasks = false;
          return Promise.resolve({ scores: null, wouldPushAt: null });
        });
        const args = await startOverlap(false, {
          scoreObservation,
          tasksEnabled: () => tasks,
          writeGate: {
            ...gate,
            createObservation: (input, dependencies, at) => {
              // Change an interval after all reader checks, even without a version bump.
              if (change === "queued change")
                db.exec(
                  "UPDATE temporal_annotations SET interval_start_ms=interval_start_ms+1 WHERE id='ta_class'",
                );
              return gate.createObservation(input, dependencies, at);
            },
          },
        });
        expect(await note(args)).toMatchObject({ kind: "error", code: "source_read_required" });
        await readOriginals(args.citations);
        expect(await note(args)).toMatchObject({ kind: "error", code: "revision_conflict" });
        expect(scoreObservation).toHaveBeenCalledOnce();
        expect(db.prepare("SELECT id FROM observations").all()).toEqual([]);
      },
    );

    test.each(["loop", "projection"])(
      "requires an original through the %s, even with other quoted citations",
      async (missing) => {
        const args = await startOverlap(true);
        const unrelated = docId("lease");
        const keep = missing === "loop" ? 0 : 1;
        const other = {
          ...args,
          citations: [args.citations[keep]!, unrelated],
          claims: [args.claims[keep], { docId: unrelated, quote: "studio lease renewal form" }],
        };
        await readOriginals(other.citations);
        expect(errorCode(await note(other))).toBe("source_read_required");
        await readOriginals(args.citations);
        expect(errorCode(await note(other))).toBe("invalid_args");
        db.exec(
          missing === "loop"
            ? "DELETE FROM open_loop_docs"
            : "DELETE FROM document_temporal_projections",
        );
        expect(errorCode(await note(args))).toBe("invalid_args");
        expect(db.prepare("SELECT id FROM observations").all()).toEqual([]);
      },
    );

    test("a task-backed overlap follows Tasks visibility and deletion even without explicit links", async () => {
      const args = await startOverlap(true);
      await readOriginals(args.citations);
      const { id } = structured(await note(args)).data;
      if (typeof id !== "string") throw new Error("missing observation");
      const day = "2026-07-02";
      const decide = vi.fn<DecisionCapability["decide"]>().mockResolvedValue({
        model: "scripted-decision",
        answers: {
          consequence: { type: "score", score: 4 },
          timing: { type: "score", score: 3 },
          already_known: { type: "score", score: 0 },
        },
      });
      const morning = (tasks: boolean) =>
        recheckObservations(
          {
            db,
            writes: directWriteGate(db),
            tasksEnabled: () => tasks,
            getDecision: () => ({ modelId: "scripted-decision", decide, dispose() {} }),
            recordSpend: () => Promise.resolve(),
            thresholds: () => DEFAULT_SALIENCE_THRESHOLDS,
            clock: () => nowMs,
            log,
          },
          { runId: "run_morning", day },
        );

      expect(await morning(false)).toEqual({ shipped: [], held: [id], dropped: [] });
      expect(decide).not.toHaveBeenCalled();
      expect((await morning(true)).shipped).toMatchObject([
        { id, relatedLoopIds: ["loop_pickup"] },
      ]);
      expect(decide).toHaveBeenCalledOnce();
      expect(renderMorningBriefItemLines(db, day, [], true)).toHaveLength(1);
      expect(renderMorningBriefItemLines(db, day, [], false)).toEqual([]);

      expect(deleteOpenLoop(db, "loop_pickup").deletedObservationIds).toEqual([id]);
      expect(getObservation(db, id)).toBeNull();
      expect(renderMorningBriefItemLines(db, day, [], true)).toEqual([]);
    });

    test.each(["move", "delete", "loop", "projection", "resolved task", "cancelled slot"])(
      "rechecks the saved pair before the morning brief (%s)",
      async (change) => {
        const args = await startOverlap(change !== "move" && change !== "delete");
        await readOriginals(args.citations);
        const trace = recordStatements(db);
        const { id } = structured(
          await note({ ...args, relevantUntil: new Date(nowMs + DAY).toISOString() }),
        ).data;
        if (typeof id !== "string") throw new Error("missing observation");
        const current = (at: number) => currentMorningObservationIds(db, [id], at).has(id);
        expect(current(nowMs + 9_000_000)).toBe(true);
        expect(current(nowMs + 9_000_001)).toBe(false);
        trace.stop();
        expect(
          ledgerScans(db, trace.statements, [
            "temporal_annotations",
            "temporal_annotation_documents",
            "temporal_annotation_evidence",
            "temporal_annotation_loops",
            "temporal_annotation_projections",
            "document_temporal_projections",
            "open_loops",
            "open_loop_docs",
          ]),
        ).toEqual([]);
        if (change === "move")
          updateTemporalAnnotation(
            db,
            "ta_class",
            { intervalStartMs: nowMs + DAY, intervalEndMs: nowMs + DAY },
            nowMs,
          );
        if (change === "delete") invalidateTemporalAnnotation(db, "ta_pickup", nowMs);
        if (change === "loop") db.exec("DELETE FROM open_loop_docs");
        if (change === "projection") db.exec("DELETE FROM document_temporal_projections");
        if (change === "resolved task") db.exec("UPDATE open_loops SET state='done'");
        if (change === "cancelled slot")
          db.exec("UPDATE document_temporal_projections SET status='cancelled'");
        expect(current(nowMs)).toBe(false);
      },
    );
  });

  test("reflection refuses uncovered or generated evidence and cannot replace or post twice across retries", async () => {
    const id = docId("lease");
    const args = {
      summary: "A renewal is due.",
      citations: [id],
      claims: [{ docId: id, quote: "studio lease renewal form" }],
    };
    tools = build({ noticing: true });
    expect(errorCode(await note(args))).toBe("source_read_required");
    await startNoticing([id]);
    expect(errorCode(await note({ ...args, claims: [] }))).toBe("invalid_args");
    expect(errorCode(await note({ ...args, supersedes: ["old"] }))).toBe("invalid_args");
    upsertDocuments(db, [
      doc("agent", "The assistant invented this.", "conversation", "omnesis-chat"),
    ]);
    const agent = docId("agent");
    await readOriginals([agent]);
    expect(
      errorCode(
        await note({
          ...args,
          citations: [agent],
          claims: [{ docId: agent, quote: "assistant invented this" }],
        }),
      ),
    ).toBe("evidence_not_found");
    const results = await Promise.all([note(args), note(args)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["error", "structured"]);
    await startNoticing([id]);
    expect(errorCode(await note(args))).toBe("already_noted");
    expect(db.prepare("SELECT count(*) AS count FROM observations").get()).toEqual({ count: 1 });
  });

  test.each(["correction", "reverted edit", "competing fetch", "privacy reset"])(
    "requires a fresh read after a %s between the receipt check and observation validation",
    async (change) => {
      const first = docId("lease");
      const second = docId("dentist");
      const scoreObservation = vi.fn(() => Promise.resolve({ scores: null, wouldPushAt: null }));
      const changeOnce = vi.fn<() => Promise<void>>().mockImplementationOnce(async () => {
        if (change === "privacy reset") {
          db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
          return;
        }
        // Keep the quoted words intact. The complete document now reverses them.
        const original = "Your dental check-up is confirmed for Tuesday at 9am.";
        upsertDocuments(db, [doc("dentist", original + " Correction: Thursday at 9am.")]);
        if (change === "reverted edit") upsertDocuments(db, [doc("dentist", original)]);
        if (change === "competing fetch") await readOriginals([second]);
      });
      await startNoticing([first, second], { scoreObservation }, changeOnce);
      const args = {
        summary: "Two preparations in the same week.",
        citations: [first, second],
        claims: [
          { docId: first, quote: "studio lease renewal form" },
          { docId: second, quote: "Your dental check-up is confirmed" },
        ],
      };
      expect(await note(args)).toMatchObject({ kind: "error", code: "source_read_required" });
      expect(changeOnce).toHaveBeenCalledOnce();
      expect(scoreObservation).not.toHaveBeenCalled();
      expect(db.prepare("SELECT count(*) AS count FROM observations").get()).toEqual({ count: 0 });
      if (change !== "competing fetch")
        await readOriginals(change === "privacy reset" ? [first, second] : [second]);
      expect(await note(args)).toMatchObject({ kind: "structured" });
      expect(scoreObservation).toHaveBeenCalledOnce();
    },
  );

  test.each([
    ["source change", "revision_conflict"],
    ["privacy reset", "source_read_required"],
  ])("rejects a %s during scoring", async (change, code) => {
    const id = docId("lease");
    await startNoticing([id], {
      scoreObservation: () => {
        if (change === "privacy reset")
          db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
        else db.prepare("UPDATE documents SET content_hash='changed' WHERE id=?").run(id);
        return Promise.resolve({ scores: null, wouldPushAt: null });
      },
    });
    const result = await note({
      summary: "A renewal is due.",
      citations: [id],
      claims: [{ docId: id, quote: "studio lease renewal form" }],
    });
    expect(errorCode(result)).toBe(code);
    expect(db.prepare("SELECT count(*) AS count FROM observations").get()).toEqual({ count: 0 });
  });

  test.each([
    "replacement",
    "deletion",
    "delete and restore",
    "reverted edit",
    "source removal",
    "agent transcript",
    "generated document",
  ])(
    "rejects a queued reflection after %s of its second citation at the writer",
    async (mutation) => {
      const first = docId("lease");
      const second = docId("dentist");
      const gate = directWriteGate(db);
      await startNoticing([first, second], {
        writeGate: {
          ...gate,
          createObservation: (input, dependencies, at) => {
            // The reader already finished scoring and submitted the write.
            // Simulate another operation ahead of it in the writer queue.
            if (mutation === "deletion") {
              db.prepare("DELETE FROM documents WHERE id=?").run(second);
            } else if (mutation === "delete and restore") {
              // Restore the same id and bytes after the normal purge has settled.
              const prior = readKnowledgeSourceRevision(db, second);
              db.prepare("CREATE TEMP TABLE original AS SELECT * FROM documents WHERE id=?").run(
                second,
              );
              db.prepare("DELETE FROM documents WHERE id=?").run(second);
              advanceKnowledgeCascade(db, 100, at);
              db.exec("INSERT INTO documents SELECT * FROM original");
              const restored = readKnowledgeSourceRevision(db, second);
              expect(restored).not.toBeNull();
              expect(restored).not.toBe(prior);
            } else if (mutation === "replacement") {
              db.prepare(
                "UPDATE documents SET content='Moved', content_hash='changed' WHERE id=?",
              ).run(second);
            } else if (mutation === "agent transcript" || mutation === "generated document") {
              const prior = readKnowledgeSourceRevision(db, second);
              const [path, value] =
                mutation === "agent transcript"
                  ? ["$.extra.harness", "synthetic"]
                  : ["$.documentType", "knowledge"];
              db.prepare(
                "UPDATE documents SET metadata=json_set(coalesce(metadata,'{}'),?,?) WHERE id=?",
              ).run(path, value, second);
              expect(readKnowledgeSourceRevision(db, second)).toBe(prior);
            } else if (mutation === "source removal") {
              db.prepare(
                "INSERT INTO removed_sources(id,removed_at) SELECT source_id,? FROM documents WHERE id=?",
              ).run(at, second);
            } else {
              db.prepare("UPDATE documents SET title='Changed' WHERE id=?").run(second);
              db.prepare("UPDATE documents SET title='Message dentist' WHERE id=?").run(second);
            }
            return gate.createObservation(input, dependencies, at);
          },
        },
      });
      const result = await note({
        summary: "Two preparations in the same week.",
        citations: [first, second],
        claims: [
          { docId: first, quote: "studio lease renewal form" },
          { docId: second, quote: "Your dental check-up is confirmed" },
        ],
      });
      expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
      for (const table of ["observations", "observation_citations", "cognition_consumption_edges"])
        expect(db.prepare(`SELECT count(*) AS count FROM ${table}`).get()).toEqual({ count: 0 });
    },
  );

  describe("observation_note", () => {
    test.each([
      ["no citations", { summary: "Lease form due", citations: [] }],
      [
        "a claim quote shorter than 12 characters",
        { summary: "Lease form due", citations: ["X"], claims: [{ docId: "X", quote: "short" }] },
      ],
      ["an unknown key", { summary: "Lease form due", citations: ["X"], extra: true }],
      ["an empty summary", { summary: "", citations: ["X"] }],
      [
        "a non-ISO relevantUntil",
        { summary: "Lease form due", citations: ["X"], relevantUntil: "next friday" },
      ],
    ])("rejects %s as invalid_args", async (_label, args) => {
      expect(errorCode(await note(args))).toBe("invalid_args");
      expect(db.prepare("SELECT COUNT(*) AS n FROM observations").get()).toEqual({ n: 0 });
    });

    test("refuses a relevance window that has already ended", async () => {
      const result = await note({
        summary: "Lease form due",
        citations: [docId("lease")],
        relevantUntil: new Date(nowMs).toISOString(),
      });
      expect(errorCode(result)).toBe("invalid_args");
      expect(result.kind === "error" && result.message).toContain("already passed");
    });

    test.each([true, false])(
      "ordinary maintenance cannot cite an agent conversation (quoted=%s)",
      async (quoted) => {
        const quote = "The lamp was returned.";
        upsertDocuments(db, [
          doc("prose", "Just an example. " + quote, "conversation", "omnesis-chat"),
        ]);
        const id = docId("prose");
        expect(
          errorCode(
            await note({
              summary: quote,
              citations: [id],
              claims: quoted ? [{ docId: id, quote }] : [],
            }),
          ),
        ).toBe("evidence_not_found");
        expect(db.prepare("SELECT COUNT(*) AS n FROM observations").get()).toEqual({ n: 0 });
      },
    );
    test("keeps an ordinary conversation eligible", async () => {
      const quote = "The green plaque is ready.";
      upsertDocuments(db, [doc("external", quote, "conversation", "fixture-chat")]);
      const id = docId("external");
      expect(
        (await note({ summary: quote, citations: [id], claims: [{ docId: id, quote }] })).kind,
      ).toBe("structured");
    });
    test("requires enough quoted context to distinguish repeated passages", async () => {
      const quote = "The green plaque is ready.";
      upsertDocuments(db, [doc("docket", "Draft. " + quote + " Final. " + quote.toUpperCase())]);
      const id = docId("docket");
      const cited = (quote: string) =>
        note({
          summary: "The green plaque is ready.",
          citations: [id],
          claims: [{ docId: id, quote }],
        });
      expect(errorCode(await cited(quote))).toBe("evidence_not_found");
      expect((await cited("Final. " + quote)).kind).toBe("structured");
    });
    test.each(["removal", "change"])(
      "ordinary maintenance also fences unquoted citations through a queued %s",
      async (mutation) => {
        const gate = directWriteGate(db);
        const first = docId("lease"),
          second = docId("dentist");
        tools = build({
          writeGate: {
            ...gate,
            createObservation: (input, dependencies, at) => {
              if (mutation === "removal") {
                db.prepare(
                  `INSERT INTO removed_documents(provider_id,source_id,external_id,stream_id,removed_at)
                SELECT provider_id,source_id,external_id,stream_id,? FROM documents WHERE id=?`,
                ).run(at, second);
              } else
                db.prepare(
                  "UPDATE documents SET metadata=json_set(metadata,'$.extra.harness','fixture') WHERE id=?",
                ).run(second);
              return gate.createObservation(input, dependencies, at);
            },
          },
        });
        const result = await note({
          summary: "Both need attention",
          citations: [first, second],
          claims: [{ docId: first, quote: "studio lease renewal form" }],
        });
        expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
        expect(db.prepare("SELECT count(*) AS n FROM observations").get()).toEqual({ n: 0 });
      },
    );
    test("refuses an unknown citation", async () => {
      expect(errorCode(await note({ summary: "Lease form due", citations: ["doc_missing"] }))).toBe(
        "not_found",
      );
    });

    test("refuses a generated synthesis record as evidence", async () => {
      // The evidence fence treats generated records as unreadable, so they are
      // refused before the generated-record check and read as missing.
      expect(
        errorCode(await note({ summary: "Lease form due", citations: [docId("synth")] })),
      ).toBe("not_found");
      expect(db.prepare("SELECT COUNT(*) AS n FROM observations").get()).toEqual({ n: 0 });
    });

    test("refuses a claim quoting a document it does not cite", async () => {
      const result = await note({
        summary: "Lease form due",
        citations: [docId("lease")],
        claims: [{ docId: docId("dentist"), quote: "dental check-up is confirmed" }],
      });
      expect(errorCode(result)).toBe("invalid_args");
      expect(result.kind === "error" && result.message).toContain("not among citations");
    });

    test("refuses a quote that is not in the cited document", async () => {
      expect(
        errorCode(
          await note({
            summary: "Lease form due",
            citations: [docId("lease")],
            claims: [{ docId: docId("lease"), quote: "the lease was cancelled entirely" }],
          }),
        ),
      ).toBe("evidence_not_found");
    });

    test("stores a grounded observation live, unscored, with unverified claims and deduplicated citations", async () => {
      const lease = docId("lease");
      const relevantUntil = "2026-07-10T17:00:00.000Z";
      const windowStart = "2026-07-08T09:00:00.000Z";
      const result = structured(
        await note({
          summary: "The lease renewal form is due Friday.",
          why: "Missing it may end the tenancy.",
          citations: [lease, lease],
          claims: [{ docId: lease, quote: "renewal form is due back by Friday" }],
          windowStart,
          relevantUntil,
        }),
      );
      expect(result.resultType).toBe("observation.noted");
      expect(result.data).toMatchObject({ id: "obs_id1", userAuthored: false, superseded: [] });
      expect(result.data).not.toHaveProperty("scores");
      const stored = getObservation(db, "obs_id1")!;
      expect(stored).toMatchObject({
        state: "live",
        createdByRun: "run_obs_1",
        summary: "The lease renewal form is due Friday.",
        why: "Missing it may end the tenancy.",
        citations: [lease],
        claims: [
          { docId: lease, quote: "renewal form is due back by Friday", verification: "unverified" },
        ],
        windowStart: Date.parse(windowStart),
        relevantUntil: Date.parse(relevantUntil),
        notedScores: null,
        wouldPushAt: null,
        createdAt: nowMs,
      });
    });

    test("why defaults to empty and windows default to null", async () => {
      structured(await note({ summary: "Dentist on Tuesday", citations: [docId("dentist")] }));
      expect(getObservation(db, "obs_id1")).toMatchObject({
        why: "",
        windowStart: null,
        relevantUntil: null,
      });
    });

    test("is user-authored only when every citation was written by the self person", async () => {
      addPerson("p_self", true);
      addPerson("p_other", false);
      markAuthor(docId("lease"), "p_self");
      markAuthor(docId("dentist"), "p_other", "sender");

      const mine = structured(
        await note({ summary: "Own lease note", citations: [docId("lease")] }),
      );
      expect(mine.data.userAuthored).toBe(true);
      expect(getObservation(db, mine.data.id as string)!.userAuthored).toBe(true);

      const mixed = structured(
        await note({ summary: "Mixed sources", citations: [docId("lease"), docId("dentist")] }),
      );
      expect(mixed.data.userAuthored).toBe(false);

      markAuthor(docId("dentist"), "p_self", "sender");
      const both = structured(
        await note({ summary: "Both mine now", citations: [docId("lease"), docId("dentist")] }),
      );
      expect(both.data.userAuthored).toBe(true);
    });

    test("scores at note time and persists the noted scores and would-push time", async () => {
      const scores = { consequence: 4, timing: 3, alreadyKnown: 0, modelId: "scripted", at: nowMs };
      const scoreObservation = vi.fn(async (_input: ObservationScoringInput) => ({
        scores,
        wouldPushAt: nowMs,
      }));
      tools = build({ scoreObservation });
      const lease = docId("lease");
      const result = structured(
        await note({
          summary: "Lease form due",
          why: "Tenancy at stake",
          citations: [lease],
          relevantUntil: "2026-07-02T18:00:00.000Z",
        }),
      );
      expect(scoreObservation).toHaveBeenCalledExactlyOnceWith({
        id: "obs_id1",
        summary: "Lease form due",
        why: "Tenancy at stake",
        userAuthored: false,
        citations: [lease],
        windowStart: null,
        relevantUntil: Date.parse("2026-07-02T18:00:00.000Z"),
        notedAt: nowMs,
      });
      expect(result.data.scores).toEqual(scores);
      expect(getObservation(db, "obs_id1")).toMatchObject({
        notedScores: scores,
        scores: null,
        wouldPushAt: nowMs,
      });
    });

    test("attaches known loops and reports unknown ones", async () => {
      createOpenLoop(
        db,
        {
          id: "loop_lease",
          createdByRun: "r0",
          title: "Return lease form",
          confidence: 0.9,
          importance: 0.8,
        },
        nowMs,
      );
      const result = structured(
        await note({
          summary: "Lease form due",
          citations: [docId("lease")],
          relatedLoopIds: ["loop_lease", "loop_ghost"],
        }),
      );
      expect(result.data.unknownLoopIds).toEqual(["loop_ghost"]);
      expect(getObservation(db, "obs_id1")!.relatedLoopIds).toEqual(["loop_lease"]);
    });

    test("supersedes open observations and ignores ids that are not open", async () => {
      const base = { createdByRun: "r0", summary: "Older lease note", citations: [docId("lease")] };
      createObservation(db, { ...base, id: "obs_old" }, nowMs - DAY);
      createObservation(db, { ...base, id: "obs_held" }, nowMs - DAY);
      transitionObservation(db, "obs_held", { state: "held", reason: "below_bar" }, nowMs - 1);
      createObservation(db, { ...base, id: "obs_shipped" }, nowMs - DAY);
      transitionObservation(
        db,
        "obs_shipped",
        { state: "shipped", shipped: { conversationId: "c", messageId: "m" } },
        nowMs - 1,
      );
      const result = structured(
        await note({
          summary: "Lease form due Friday",
          citations: [docId("lease")],
          supersedes: ["obs_old", "obs_held", "obs_shipped", "obs_missing"],
        }),
      );
      expect(result.data.superseded).toEqual(["obs_old", "obs_held"]);
      expect(getObservation(db, "obs_old")).toMatchObject({
        state: "dropped",
        closeReason: "superseded",
        closedAt: nowMs,
      });
      expect(getObservation(db, "obs_held")).toMatchObject({
        state: "dropped",
        closeReason: "superseded",
      });
      expect(getObservation(db, "obs_shipped")!.state).toBe("shipped");
      expect(getObservation(db, "obs_id1")!.state).toBe("live");
    });
  });

  describe("observation_withdraw", () => {
    const withdraw = (id: string) => tool("observation_withdraw").invoke({ id }, CTX);

    test("drops an open observation as withdrawn", async () => {
      createObservation(db, { id: "obs_a", createdByRun: "r0", summary: "A" }, nowMs - DAY);
      const result = structured(await withdraw("obs_a"));
      expect(result).toEqual({ resultType: "observation.withdrawn", data: { id: "obs_a" } });
      expect(getObservation(db, "obs_a")).toMatchObject({
        state: "dropped",
        closeReason: "withdrawn",
        closedAt: nowMs,
      });
    });

    test("withdraws a held observation too", async () => {
      createObservation(db, { id: "obs_h", createdByRun: "r0", summary: "H" }, nowMs - DAY);
      transitionObservation(db, "obs_h", { state: "held", reason: "below_bar" }, nowMs - 1);
      structured(await withdraw("obs_h"));
      expect(getObservation(db, "obs_h")!.closeReason).toBe("withdrawn");
    });

    test("refuses a missing or already-terminal observation", async () => {
      expect(errorCode(await withdraw("obs_missing"))).toBe("not_found");
      createObservation(db, { id: "obs_s", createdByRun: "r0", summary: "S" }, nowMs - DAY);
      transitionObservation(
        db,
        "obs_s",
        { state: "shipped", shipped: { conversationId: "c", messageId: "m" } },
        nowMs - 1,
      );
      expect(errorCode(await withdraw("obs_s"))).toBe("not_found");
      expect(getObservation(db, "obs_s")).toMatchObject({ state: "shipped", closeReason: null });
    });

    test("rejects malformed arguments", async () => {
      expect(errorCode(await tool("observation_withdraw").invoke({}, CTX))).toBe("invalid_args");
      expect(
        errorCode(await tool("observation_withdraw").invoke({ id: "obs_a", why: "x" }, CTX)),
      ).toBe("invalid_args");
    });
  });

  describe("observation_list", () => {
    test("only Noticing omits stale coverage while a correction awaits its morning recheck", async () => {
      for (const id of ["lens", "stand", "ribbon"]) {
        createObservation(db, { id, createdByRun: "review", summary: id }, nowMs - DAY);
        if (id !== "lens")
          transitionObservation(
            db,
            id,
            { state: "shipped", shipped: { conversationId: "c", messageId: id } },
            nowMs - 1,
          );
        if (id !== "stand")
          db.prepare(
            `INSERT INTO knowledge_nodes
          (id,kind,owner_id,title,markdown,plain_text,revision,meaning_revision,meaning_hash,
           validity,metadata_json,fields_json,created_at,updated_at)
          VALUES (?,'observation',?,'Studio','','',1,1,'initial','stale','{}','{}',?,?)`,
          ).run("owner-" + id, id, nowMs, nowMs);
      }
      const read = async (noticing: boolean) => {
        tools = build({ noticing });
        return structured(await tool("observation_list").invoke({}, CTX)).data;
      };
      expect(await read(true)).toMatchObject({
        observations: [],
        recentlyShipped: [{ id: "stand" }],
      });
      const review = await read(false);
      expect(review.observations).toMatchObject([{ id: "lens" }]);
      expect(review.recentlyShipped).toHaveLength(2);
    });
    test("changing an original before the next owner sync frees the subject immediately", async () => {
      const id = docId("lease");
      createObservation(
        db,
        { id: "drawing", summary: "Draft ready", createdByRun: "r0", citations: [id] },
        nowMs - 1000,
      );
      tools = build({ noticing: true });
      const open = async () =>
        structured(await tool("observation_list").invoke({}, CTX)).data.observations;
      expect(await open()).toHaveLength(1);
      db.prepare("UPDATE documents SET content=?,content_hash=? WHERE id=?").run(
        "Draft withdrawn",
        "second",
        id,
      );
      expect(await open()).toEqual([]);
      tools = build();
      expect(await open()).toHaveLength(1);
    });

    test("lists open observations and only those shipped in the last three days", async () => {
      const lease = docId("lease");
      createObservation(
        db,
        {
          id: "obs_live",
          createdByRun: "r0",
          summary: "Live one",
          why: "w",
          citations: [lease],
          relevantUntil: nowMs + DAY,
        },
        nowMs - 5 * DAY,
      );
      createObservation(
        db,
        { id: "obs_held", createdByRun: "r0", summary: "Held one" },
        nowMs - 4 * DAY,
      );
      transitionObservation(db, "obs_held", { state: "held", reason: "below_bar" }, nowMs - DAY);
      createObservation(
        db,
        { id: "obs_recent", createdByRun: "r0", summary: "Recent" },
        nowMs - 4 * DAY,
      );
      transitionObservation(
        db,
        "obs_recent",
        { state: "shipped", shipped: { conversationId: "c", messageId: "m1" } },
        nowMs - 2 * DAY,
      );
      createObservation(db, { id: "obs_old", createdByRun: "r0", summary: "Old" }, nowMs - 9 * DAY);
      transitionObservation(
        db,
        "obs_old",
        { state: "shipped", shipped: { conversationId: "c", messageId: "m0" } },
        nowMs - 3 * DAY - 1,
      );
      createObservation(
        db,
        { id: "obs_drop", createdByRun: "r0", summary: "Dropped" },
        nowMs - DAY,
      );
      transitionObservation(db, "obs_drop", { state: "dropped", reason: "withdrawn" }, nowMs - 1);

      const result = structured(await tool("observation_list").invoke({}, CTX));
      expect(result.resultType).toBe("observation.list");
      const open = result.data.observations as Array<Record<string, unknown>>;
      expect(open.map((o) => o.id)).toEqual(["obs_live", "obs_held"]);
      expect(open[0]).toEqual({
        id: "obs_live",
        summary: "Live one",
        why: "w",
        state: "live",
        relatedLoopIds: [],
        citations: [lease],
        windowStart: null,
        relevantUntil: new Date(nowMs + DAY).toISOString(),
        notedAt: new Date(nowMs - 5 * DAY).toISOString(),
      });
      expect((result.data.recentlyShipped as Array<{ id: string }>).map((o) => o.id)).toEqual([
        "obs_recent",
      ]);
    });

    test("accepts no arguments and rejects unknown keys", async () => {
      expect(structured(await tool("observation_list").invoke(undefined, CTX)).data).toEqual({
        observations: [],
        recentlyShipped: [],
      });
      expect(errorCode(await tool("observation_list").invoke({ limit: 3 }, CTX))).toBe(
        "invalid_args",
      );
    });
  });
});
