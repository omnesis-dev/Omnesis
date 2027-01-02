// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger, type DecisionCapability } from "@omnesis/core";
import { CodexReadDeliveries } from "@omnesis/agent/src/codex-app-server-reads.js";
import { DecisionHttpError } from "../../inference/decision/transport.js";
import { createLabTable, setLabFlag } from "../../lab/store.js";
import { CognitionRunDriver } from "../run-driver.js";
import { FsCognitionTranscriptStore } from "../transcripts.js";
import { ANNOTATION_CONTEXT_VERIFIER } from "../annotation-verification.js";
import { outcomeProposal } from "../record-check/outcome-context.js";
import { outcomeRecordPolicyKey } from "../record-check/rubric.js";
import { captureOutcomeWriteFence } from "../storage/outcome-write-fence.js";
import {
  createSourceInventoryTables,
  recordSourceInventoryPage,
  recordSourceInventoryDocument,
} from "../../data/repositories/SourceInventoryRepository.js";
import { DERIVATION_STAGES } from "../../domain/DocumentDerivation.js";
import { createTemporalAnnotationTables } from "../../enrichment/temporal-annotations/storage.js";
import {
  createObservation,
  getObservation,
  transitionObservation,
} from "../storage/observations.js";
import { createAnnotationStorageTables } from "../storage/annotations.js";
import { createPersonAnnotationStorageTables } from "../storage/person-annotations.js";
import { retireLoop } from "../storage/retired-loops.js";
import { createOpenLoop, updateOpenLoop, getOpenLoop } from "../storage/open-loops.js";
import { BRAIN_DEFAULTS, resolveBrainSettings } from "../config.js";
import { createBriefsStorageTables } from "../storage/schema.js";
import { claimDueCognitionRuns } from "../storage/run-queue.js";
import { OMNESIS_CHAT_SOURCE_ID } from "../../sources/omnesis-chat/ids.js";
import { writerHandlers } from "../../scheduler/writer-handlers.js";
import { createRootChangeIndex } from "./root-changes.js";
import { rootHintScope, rootInputs } from "./root-inputs.js";
import { recoverRootNavigation } from "./navigation-recovery.js";
import { makeOutcomeAssessment, recordOutcomeAssessmentAttempt } from "./outcome-assessment.js";
import { convertKnowledgeOwner } from "./owner-adapters.js";
import { installKnowledgeOwnerTriggers } from "./owner-triggers.js";
import { createKnowledgeSourceTriggers } from "./source-triggers.js";
import { readKnowledgeSourceRevision } from "./source-revision.js";
import { readQualifiedKnowledgeSupport } from "./qualified-support.js";
import { pendingQuestionRepair, queryPlan, recordStatements } from "./test-utils.js";
import { prepareReplyPromotion } from "./reply-links.js";
import { createKnowledgeDecisionTable, recordKnowledgeDecision } from "./decision-storage.js";
import { readKnowledgeDecisionAudit } from "./decision-query.js";
import { createKnowledgeTables } from "./schema.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { directKnowledgeGate } from "./writer.js";
import { captureKnowledgeCanonicalFence } from "./canonical-fence.js";
import { setKnowledgeLink } from "./links.js";
import { CONTEXTUAL_VERIFIER } from "./claim-context.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "./cue-index.js";
import { KnowledgeService } from "./service.js";
import { buildKnowledgeTools } from "./tools.js";
import { KnowledgeDependencyReceipts } from "./dependency-receipts.js";
import { KnowledgeEngine, type KnowledgeEngineDeps } from "./engine.js";
import { listDueKnowledgeReviews } from "./review-selection.js";
import { recordKnowledgeDiscoveryTargets } from "./work-lifecycle.js";
import { directKnowledgeSelectionReads, type KnowledgeSelectionReads } from "./selection-reads.js";
import { EXHAUSTED_SOURCE_REST_MS } from "./engine-intake.js";
import { fitKnowledgeFrontierItem, knowledgeFrontierPreflight } from "./engine-frontier.js";
import {
  KNOWLEDGE_DISCOVERY_POLICY,
  recordKnowledgeCoverage,
  proposeKnowledgeCandidate,
} from "./discovery.js";
import { listKnowledgeFrontier, createKnowledgeBatch, enqueueKnowledgeWork } from "./work.js";
import {
  advanceKnowledgeCascade,
  getKnowledgeNode,
  recordKnowledgeSourceChange,
  purgeKnowledgeNode,
  saveKnowledgeNode,
} from "./storage.js";

let db: Database.Database, engine: KnowledgeEngine, service: KnowledgeService;
let writeGate: ReturnType<typeof directKnowledgeGate>;
let now: number, serial: number, score: number, decisions: number;
let settings: ReturnType<typeof resolveBrainSettings>;
let decisionStates: unknown[];
let publishedRetrievalBoundary: string | null;
const log = createLogger("test:knowledge-engine");

beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  db = new Database(":memory:");
  db.pragma("foreign_keys=ON");
  createLabTable(db);
  setLabFlag(db, "tasks", true);
  db.exec(
    `CREATE TABLE documents(id TEXT PRIMARY KEY,source_id TEXT NOT NULL,content_hash TEXT NOT NULL,content TEXT NOT NULL,title TEXT NOT NULL,source_created_at TEXT,source_updated_at TEXT)`,
  );
  createBriefsStorageTables(db);
  createTemporalAnnotationTables(db);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  createKnowledgeDecisionTable(db);
  now = Date.parse("2027-01-11T08:00:00Z");
  serial = 0;
  score = 0.9;
  decisions = 0;
  decisionStates = [];
  publishedRetrievalBoundary = null;
  settings = resolveBrainSettings({ bootstrap: { enabled: false } });
  writeGate = directKnowledgeGate(db);
  service = new KnowledgeService({
    db,
    writeGate,
    getSettings: () => settings,
    clock: () => now,
    log,
  });
  const decision: DecisionCapability = {
    modelId: "scripted",
    dispose() {},
    async decide(request) {
      decisions++;
      decisionStates.push(request.state);
      return {
        model: "scripted",
        answers: Object.fromEntries(
          Object.keys(request.questions).map((key) => [
            key,
            { type: "score" as const, score: score * 2 },
          ]),
        ),
      };
    },
  };
  const deps = {
    db,
    writeGate,
    service,
    getSettings: () => settings,
    clock: () => now,
    log,
    idGen: () => String(++serial),
    publishedRetrievalBoundary: () => publishedRetrievalBoundary,
    decisions: { getDecision: () => decision, log, recordSpend: async () => {} },
  } satisfies KnowledgeEngineDeps;
  engine = new KnowledgeEngine(deps);
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
});

function source(id = "input", hash = "v1", content = "The workshop begins Friday.", at = now) {
  db.prepare(
    `INSERT INTO documents VALUES(?,'fictional',?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET content_hash=excluded.content_hash,content=excluded.content,source_updated_at=excluded.source_updated_at`,
  ).run(id, hash, content, id, new Date(at).toISOString(), new Date(at).toISOString());
  recordKnowledgeSourceChange(db, { documentId: id, contentHash: hash }, now);
  advanceKnowledgeCascade(db, 100, now);
}
function batchFor(subjectId: string): { id: string; runId: string } {
  return db
    .prepare<[string], { id: string; runId: string }>(
      `SELECT b.id,b.run_id AS runId FROM knowledge_batches b JOIN knowledge_work w ON w.batch_id=b.id WHERE w.subject_id=? AND b.status IN ('pending','running') ORDER BY b.created_at DESC,b.id DESC LIMIT 1`,
    )
    .get(subjectId)!;
}
async function wiki(id = "project", ref = "source:input", text = "The workshop begins Friday.") {
  const version = service.reference(ref).revision;
  return service.save({
    id,
    kind: "wiki",
    title: id,
    markdown: `<claim id="fact" refs="${ref}">${text}</claim>`,
    expectedRevision: 0,
    inputVersions: { [ref]: version },
  });
}

function withdrawInput(action: "source removed" | "record removed" | "other stream") {
  if (action === "source removed") {
    db.exec(
      "CREATE TABLE removed_sources(id TEXT PRIMARY KEY); INSERT INTO removed_sources VALUES('fictional')",
    );
    return;
  }
  db.exec(`ALTER TABLE documents ADD COLUMN provider_id TEXT DEFAULT 'sample';
    ALTER TABLE documents ADD COLUMN external_id TEXT DEFAULT 'ref';
    ALTER TABLE documents ADD COLUMN stream_id TEXT DEFAULT 'blue';
    CREATE TABLE removed_documents(provider_id TEXT,source_id TEXT,external_id TEXT,stream_id TEXT)`);
  db.prepare("INSERT INTO removed_documents VALUES('sample','fictional','ref',?)").run(
    action === "other stream" ? "red" : "blue",
  );
}

describe("knowledge coordinator", () => {
  it.each(["source removed", "record removed", "other stream"] as const)(
    "rechecks a queued original before a decision or offer (%s)",
    async (action) => {
      source();
      await engine.tick();
      const batch = batchFor("input");
      const before = decisions;
      withdrawInput(action);
      const view = await engine.next(batch.id, batch.runId);
      if (action === "other stream") {
        expect(view.items.some((item) => item.source?.id === "input")).toBe(true);
      } else {
        expect(view.items.some((item) => item.source?.id === "input")).toBe(false);
        expect(decisions).toBe(before);
        expect(JSON.stringify(view)).not.toContain("workshop begins Friday");
      }
    },
  );
  it.each(["verdict", "commit"])(
    "offers a correction to a task enabled during discovery (%s)",
    async (phase) => {
      const proposal = "The Halcyon workshop booking HAL482 is pending.";
      source("proposal", "p1", proposal);
      const loop = createOpenLoop(
        db,
        {
          id: "halcyon-workshop",
          createdByRun: "fixture",
          title: "Halcyon workshop",
          description: proposal,
          docs: ["proposal"],
          confidence: 0.9,
          importance: 0.5,
        },
        now,
      );
      convertKnowledgeOwner(db, "loop", loop.id, now);
      await service.save({
        id: loop.id,
        ownerId: loop.id,
        kind: "loop",
        title: loop.title,
        markdown: `<claim id="fact" refs="source:proposal">${proposal}</claim>`,
        expectedRevision: 1,
        inputVersions: { "source:proposal": "p1" },
      });
      db.exec("DELETE FROM knowledge_changes");
      now += 1000;
      source("HAL482-workshop", "reply", "Confirmed.");
      db.exec("ALTER TABLE documents ADD COLUMN external_id TEXT");
      setLabFlag(db, "tasks", false);
      await engine.tick();
      const batch = batchFor("HAL482-workshop");
      score = 0;
      if (phase === "verdict") {
        engine.deps.decisions.record = async (entry) => {
          if (entry.purpose === "discovery") setLabFlag(db, "tasks", true);
        };
      } else {
        const settle = writeGate["knowledge.settleFrontier"];
        vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementation(async (input, at) => {
          if (input.gate) setLabFlag(db, "tasks", true);
          return settle(input, at);
        });
      }
      const before = decisions;
      const view = await engine.next(batch.id, batch.runId, { preflight: true });
      expect(decisions - before).toBe(1);
      const offered = view.items.find((item) => item.source?.id === "HAL482-workshop")!;
      expect(offered).toBeDefined();
      await engine.completeSource(batch.id, batch.runId, offered.id, offered.inputFingerprint);
      const repair = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === loop.id,
      );
      expect(repair?.reconciliation).toMatchObject([
        { sourceId: "HAL482-workshop", claimId: "fact" },
      ]);
    },
  );

  it.each(["question version", "reply link", "unrelated links"])(
    "reuses a low verdict and rematches only relevant changes before settlement (%s)",
    async (change) => {
      source("request", "v1", "May we start?");
      source("reply", "response", "Yes.");
      db.exec("ALTER TABLE documents ADD COLUMN metadata TEXT DEFAULT '{}'");
      const repair = pendingQuestionRepair(db, now);
      if (change !== "question version") {
        expect(repair().meaningChanged).toBe(false);
        db.exec("UPDATE document_links SET target_doc_id=NULL");
      }
      await engine.tick();
      const batch = batchFor("reply");
      const settle = writeGate["knowledge.settleFrontier"];
      let repairs = 0;
      vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementation(async (input, at) => {
        if (input.gate && ++repairs === 1) {
          if (change === "question version") expect(repair().meaningChanged).toBe(false);
          else if (change === "reply link")
            db.exec("UPDATE document_links SET target_doc_id='request'");
          else
            db.exec(`INSERT INTO document_links VALUES(2,'other','request','replies-to'),
              (3,'reply','other','contains')`);
        }
        return settle(input, at);
      });
      score = 0;
      const before = decisions;
      const view = await engine.next(batch.id, batch.runId, { preflight: true });
      expect(repairs).toBe(1);
      expect(decisions - before).toBe(1);
      if (change === "unrelated links") {
        expect(view.done).toBe(true);
        expect(
          db
            .prepare("SELECT status FROM knowledge_discovery_coverage WHERE subject_id='reply'")
            .get(),
        ).toEqual({ status: "gated" });
        return;
      }
      const offered = view.items.find((item) => item.source?.id === "reply")!;
      expect(offered).toBeDefined();
      await engine.completeSource(batch.id, batch.runId, offered.id, offered.inputFingerprint);
      const page = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === "shed",
      );
      expect(page?.reconciliation).toEqual([
        { sourceId: "reply", claimId: "permit", reason: "linked_evidence" },
      ]);
    },
  );

  it("revisits a gated answer after late promotion while the Brain was off", async () => {
    source("request", "v1", "May we start?");
    source("reply", "response", "Yes.");
    db.exec("ALTER TABLE documents ADD COLUMN metadata TEXT DEFAULT '{}'");
    pendingQuestionRepair(db, now)();
    db.exec("DELETE FROM document_links");
    setLabFlag(db, "brain", true);
    await engine.tick();
    const first = batchFor("reply");
    score = 0;
    expect((await engine.next(first.id, first.runId, { preflight: true })).done).toBe(true);

    setLabFlag(db, "brain", false);
    db.transaction(() => {
      const promoted = prepareReplyPromotion(db, "reply", "request");
      db.exec("INSERT INTO document_links VALUES(1,'reply','request','replies-to')");
      promoted?.();
    })();
    expect(batchFor("reply")).toBeUndefined();
    settings = { ...settings, excludedSources: ["fictional"] };
    setLabFlag(db, "brain", true);
    await engine.tick();
    expect(batchFor("reply")).toBeUndefined();

    settings = { ...settings, excludedSources: [] };
    await engine.tick();
    const batch = batchFor("reply");
    const view = await engine.next(batch.id, batch.runId);
    const reply = view.items.find((item) => item.source?.id === "reply")!;
    expect(reply.review).toBe(true);
    await engine.completeSource(batch.id, batch.runId, reply.id, reply.inputFingerprint);
    const page = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "shed",
    );
    expect(page?.reconciliation).toEqual([
      { sourceId: "reply", claimId: "permit", reason: "linked_evidence" },
    ]);
  });

  it("rematches a low verdict when the page's supporting source becomes visible", async () => {
    const proposal = "The Halcyon workshop booking HAL482 is pending.";
    source("proposal", "p1", proposal);
    await wiki("halcyon-workshop", "source:proposal", proposal);
    db.exec(
      "UPDATE documents SET source_id='archive:fixtures' WHERE id='proposal'; DELETE FROM knowledge_changes",
    );
    settings = { ...settings, excludedSources: ["archive"] };
    now += 1000;
    source("HAL482-workshop", "reply", "Confirmed.");
    await engine.tick();
    const batch = batchFor("HAL482-workshop");
    score = 0;
    engine.deps.decisions.record = async (entry) => {
      if (entry.purpose === "discovery") settings = { ...settings, excludedSources: [] };
    };
    const view = await engine.next(batch.id, batch.runId, { preflight: true });
    expect(settings.excludedSources).toEqual([]);
    expect(view.items.some((item) => item.source?.id === "HAL482-workshop")).toBe(true);
    expect(
      db
        .prepare(
          "SELECT claim_id FROM knowledge_routing_hints WHERE source_id='HAL482-workshop' AND node_id='halcyon-workshop'",
        )
        .get(),
    ).toEqual({ claim_id: "fact" });
    expect(
      db
        .prepare(
          "SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id='HAL482-workshop' AND status='gated'",
        )
        .get(),
    ).toBeUndefined();
  });

  it.each(["stable", "link", "resumed"])(
    "checks the original reply thread again at offered completion (%s)",
    async (change) => {
      source("request", "v1", "May we start?");
      source("reply", "response", "Yes.");
      db.exec("ALTER TABLE documents ADD COLUMN metadata TEXT DEFAULT '{}'");
      pendingQuestionRepair(db, now)();
      db.exec("DELETE FROM document_links");
      await engine.tick();
      const batch = batchFor("reply");
      score = 1;
      const reads = directKnowledgeSelectionReads(db);
      engine.deps.selectionReads = reads;
      const matches = vi.spyOn(reads, "knowledgeMatchChanges");
      const view = await engine.next(batch.id, batch.runId);
      const item = view.items.find((i) => i.id === "source:reply")!;
      const next = change === "resumed" ? new KnowledgeEngine(engine.deps) : engine;
      const before = matches.mock.calls.length;
      const settle = writeGate["knowledge.settleFrontier"];
      vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementationOnce(async (input, at) => {
        if (change === "link")
          db.exec("INSERT INTO document_links VALUES(1,'reply','request','replies-to')");
        return settle(input, at);
      });
      expect(
        await next.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint),
      ).toBeUndefined();
      expect(matches.mock.calls.length - before).toBe(change === "stable" ? 0 : 1);
      const hints = db
        .prepare(
          "SELECT node_id,claim_id,reason FROM knowledge_routing_hints WHERE source_id='reply'",
        )
        .all();
      expect(hints).toEqual(
        change === "link"
          ? [{ node_id: "shed", claim_id: "permit", reason: "linked_evidence" }]
          : [],
      );
    },
  );

  it.each(["delivery", "completion", "writer", "published", "unrelated", "churn"])(
    "routes an offered correction when a page changes during %s",
    async (timing) => {
      const proposal = "The Halcyon workshop booking HAL482 is pending.";
      source("proposal", "p1", proposal);
      db.exec("DELETE FROM knowledge_changes");
      now += 1000;
      source("HAL482-workshop", "reply", "Cancelled.");
      await engine.tick();
      const batch = batchFor("HAL482-workshop");
      score = 1;
      const addPage = async (id = "halcyon-workshop") => {
        await wiki(id, "source:proposal", id.startsWith("other-") ? "Order more chalk." : proposal);
        db.prepare(
          "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?",
        ).run(CONTEXTUAL_VERIFIER, id);
      };
      const proof = () => readQualifiedKnowledgeSupport(db, "halcyon-workshop").verifiedSupport;
      const hint = () =>
        db
          .prepare(
            "SELECT node_id,claim_id FROM knowledge_routing_hints WHERE source_id='HAL482-workshop'",
          )
          .all();
      const before = decisions;
      await engine.next(batch.id, batch.runId, { preflight: true });
      if (timing === "delivery") await addPage();
      const view = await engine.next(batch.id, batch.runId);
      const item = view.items.find((i) => i.source?.id === "HAL482-workshop")!;
      if (timing === "delivery") expect(proof()).toHaveLength(0);
      if (timing === "completion") await addPage();
      const settle = writeGate["knowledge.settleFrontier"];
      let attempts = 0;
      const spy = vi
        .spyOn(writeGate, "knowledge.settleFrontier")
        .mockImplementation(async (input, at) => {
          if (input.outcome.nodeId === item.id && input.requiredDiscovery) {
            attempts++;
            if (timing === "churn" || (timing === "unrelated" && attempts === 1))
              await addPage("other-" + attempts);
            if (attempts === 1 && (timing === "writer" || timing === "published")) {
              await addPage();
              if (timing === "published") publishKnowledgeCues(db, prepareKnowledgeCues(db));
            }
          }
          return settle(input, at);
        });
      const complete = () =>
        engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
      const coverage = () =>
        db
          .prepare(
            "SELECT status FROM knowledge_discovery_coverage WHERE subject_id='HAL482-workshop'",
          )
          .all();
      if (timing === "churn") {
        expect(await complete()).toBe("reroute");
        expect(attempts).toBe(2);
        expect(coverage()).toEqual([]);
        spy.mockRestore();
        await addPage();
      }
      expect(await complete()).toBeUndefined();
      expect(coverage()).toEqual([{ status: "considered" }, { status: "considered" }]);
      expect(decisions - before).toBe(1);
      if (timing === "unrelated") {
        expect(hint()).toEqual([]);
        expect(attempts).toBe(2);
        return;
      }
      expect(hint()).toEqual([{ node_id: "halcyon-workshop", claim_id: "fact" }]);
      expect(proof()).toHaveLength(0);
      const page = (await engine.next(batch.id, batch.runId)).items.find(
        (i) => i.id === "halcyon-workshop",
      );
      expect(page?.reconciliation).toEqual([
        { sourceId: "HAL482-workshop", claimId: "fact", reason: "open_question" },
      ]);
    },
  );

  it.each(["pending", "published", "before match", "unrelated", "churn"])(
    "rechecks a low discovery verdict against current page cues (%s)",
    async (timing) => {
      source("proposal", "p1", "The Halcyon workshop booking HAL482 is pending.");
      db.exec("DELETE FROM knowledge_changes");
      now += 1000;
      source("HAL482-workshop", "reply", "Confirmed.");
      await engine.tick();
      const batch = batchFor("HAL482-workshop");
      const addPage = async (matching: boolean, id = "halcyon-workshop") =>
        wiki(
          matching ? id : "supplies-" + id,
          "source:proposal",
          matching ? "The Halcyon workshop booking HAL482 is pending." : "Order more chalk.",
        );
      if (timing === "before match") await addPage(true);
      const settle = writeGate["knowledge.settleFrontier"];
      let attempts = 0;
      vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementation(async (input, at) => {
        if (input.coverage?.some((c) => c.status === "gated")) {
          if (timing === "churn") await addPage(false, String(++attempts));
          else if (timing !== "before match" && ++attempts === 1)
            await addPage(timing !== "unrelated");
          if (timing === "published") publishKnowledgeCues(db, prepareKnowledgeCues(db));
        }
        return settle(input, at);
      });
      score = 0;
      const before = decisions;
      const view = await engine.next(batch.id, batch.runId, { preflight: true });
      expect(decisions - before).toBeLessThanOrEqual(1);
      expect(attempts).toBeLessThanOrEqual(2);
      const gated = db
        .prepare(
          "SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id='HAL482-workshop' AND status='gated'",
        )
        .get();
      if (timing === "unrelated") {
        expect(gated).toBeDefined();
        expect(view.done).toBe(true);
        return;
      }
      expect(gated).toBeUndefined();
      const offered = view.items.find((item) => item.source?.id === "HAL482-workshop");
      expect(offered).toBeDefined();
      if (timing === "churn") return;
      await engine.completeSource(batch.id, batch.runId, offered!.id, offered!.inputFingerprint);
      const repair = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === "halcyon-workshop",
      );
      expect(repair?.reconciliation).toMatchObject([
        { sourceId: "HAL482-workshop", claimId: "fact" },
      ]);
    },
  );

  it.each([
    ["initial", 1],
    ["delivery", 1],
    ["completion", 1],
    ["churn", 2],
    ["resumed", 4],
    ["lost owner", 0],
  ] as const)(
    "rematches a moved question before saving automatic targets (%s)",
    async (phase, edits) => {
      const proposal = "The Halcyon workshop booking HAL482 is pending.";
      const sourceId = "HAL482-workshop";
      source("proposal", "p1", proposal);
      await wiki("halcyon-workshop", "source:proposal", proposal);
      db.exec("DELETE FROM knowledge_changes");
      source(sourceId, "reply", "Confirmed.");
      await engine.tick();
      const batch = batchFor(sourceId);
      settings.knowledge.maxFrontierNodes = 1;
      score = 0;
      const next = (preflight = true) => engine.next(batch.id, batch.runId, { preflight });
      const initial =
        phase === "delivery" || phase === "completion" || phase === "resumed"
          ? (await next()).items[0]!
          : undefined;
      const before = decisions;
      const write = writeGate["knowledge.discoveryTargets"];
      let revision = 1;
      const edit = () =>
        service.save({
          id: "halcyon-workshop",
          kind: "wiki",
          title: `Halcyon workshop, draft ${revision + 1}`,
          markdown: `<claim id="fact" refs="source:proposal">${proposal}</claim>`,
          expectedRevision: revision++,
          inputVersions: { "source:proposal": "p1" },
        });
      let remaining = edits;
      const save = vi
        .spyOn(writeGate, "knowledge.discoveryTargets")
        .mockImplementation(async (input, at) => {
          if (phase === "lost owner") {
            db.prepare("UPDATE knowledge_batches SET run_id='replacement' WHERE id=?").run(
              batch.id,
            );
          } else if (remaining > 0) {
            remaining--;
            await edit();
          }
          return write(input, at);
        });
      if (phase === "lost owner") {
        await expect(next()).rejects.toThrow(/no longer active or owned/);
        expect(save).toHaveBeenCalledTimes(1);
        return;
      }
      if (phase === "completion") {
        await edit(); // Invalidate the receipt, then edit once more during the fresh read.
        await engine.completeSource(batch.id, batch.runId, initial!.id, initial!.inputFingerprint);
      } else {
        const view = await next(phase !== "delivery" && phase !== "resumed");
        if (phase === "churn") {
          expect(knowledgeFrontierPreflight(view)).toBe("defer");
          expect(save).toHaveBeenCalledTimes(2);
          expect(db.prepare("SELECT * FROM knowledge_routing_hints").all()).toEqual([]);
          expect(db.prepare("SELECT * FROM knowledge_discovery_targets").all()).toEqual([]);
          expect((await next()).items[0]?.source?.id).toBe(sourceId);
        } else if (phase === "resumed") {
          expect(view.items).toEqual([]);
          expect(knowledgeFrontierPreflight(await next())).toBe("defer");
          expect(save).toHaveBeenCalledTimes(4);
          expect(listKnowledgeFrontier(db, batch.id)[0]?.attempts).toBe(0);
          expect((await next()).items[0]?.source?.id).toBe(sourceId);
        } else {
          expect(view.items[0]?.source?.id).toBe(sourceId);
        }
      }
      expect(save).toHaveBeenCalledTimes(edits + 1);
      expect(decisions).toBe(before);
      expect(db.prepare("SELECT node_revision FROM knowledge_routing_hints").all()).toEqual([
        { node_revision: revision },
      ]);
    },
  );

  it("reselects cues after an exclusion changes while the read is in flight", async () => {
    const title = "Halcyon workshop HAL482.";
    source("request", "r1", title);
    await wiki("halcyon-workshop", "source:request", title);
    const reads = directKnowledgeSelectionReads(db);
    engine.deps.selectionReads = reads;
    const prepare = reads.knowledgePrepareCues;
    const write = vi.spyOn(writeGate, "knowledge.publishCues");
    const selection = vi
      .spyOn(reads, "knowledgePrepareCues")
      .mockImplementationOnce(async (excluded) => {
        const first = await prepare(excluded);
        expect(first.length).toBeGreaterThan(0);
        settings = { ...settings, excludedSources: ["archive"] };
        return first;
      });
    await engine.tick();
    expect(selection).toHaveBeenNthCalledWith(1, []);
    expect(selection).toHaveBeenNthCalledWith(2, ["archive"]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(expect.any(Array), ["archive"]);
  });

  it.each(["offer", "resume"])(
    "withholds a weak lead when its supporting source is excluded during %s",
    async (phase) => {
      const proposal = "The Halcyon workshop booking HAL482 is pending.";
      source("proposal", "p1", proposal);
      await wiki("halcyon-workshop", "source:proposal", proposal);
      db.exec(
        "UPDATE documents SET source_id='archive:fixtures' WHERE id='proposal'; DELETE FROM knowledge_changes",
      );
      source("halcyon workshop", "reply", "Confirmed.");
      await engine.tick();
      const batch = batchFor("halcyon workshop");
      const exclude = () => {
        settings = { ...settings, excludedSources: ["archive"] };
      };
      if (phase === "offer") {
        const offer = writeGate["knowledge.frontierOutcome"];
        vi.spyOn(writeGate, "knowledge.frontierOutcome").mockImplementation(async (...args) => {
          await offer(...args);
          if (args[0].status === "offered") exclude();
        });
      } else {
        await engine.next(batch.id, batch.runId, { preflight: true });
        const reads = directKnowledgeSelectionReads(db);
        engine.deps.selectionReads = reads;
        const match = reads.knowledgeMatchChanges;
        vi.spyOn(reads, "knowledgeMatchChanges").mockImplementation(async (input) => {
          const result = await match(input);
          expect(result.matches).toMatchObject([{ reason: "possible_reply" }]);
          exclude();
          return result;
        });
      }
      const view = await engine.next(batch.id, batch.runId);
      expect(settings.excludedSources).toEqual(["archive"]);
      expect(view.items[0]?.source?.id).toBe("halcyon workshop");
      expect(view.items[0]?.possibleReplies).toBeUndefined();
    },
  );

  it.each([0, 0.9])(
    "preserves the gate for ambiguous same-subject replies at worth %s",
    async (worth) => {
      source("proposal", "p1", "The Halcyon workshop booking HAL482 is pending.");
      await wiki(
        "halcyon-workshop",
        "source:proposal",
        "The Halcyon workshop booking HAL482 is pending.",
      );
      db.prepare("DELETE FROM knowledge_changes").run();
      source("halcyon workshop", "reply", "Confirmed.");
      await engine.tick();
      score = worth;
      const batch = batchFor("halcyon workshop");
      const view = await engine.next(batch.id, batch.runId, { preflight: true });
      if (worth === 0) expect(view.done).toBe(true);
      else {
        // The preflight is consumed by the driver. The first and resumed
        // model-visible calls must still see the hints without a second gate.
        const expense = decisions;
        for (let page = 0; page < 2; page++) {
          const offered = await engine.next(batch.id, batch.runId);
          expect(offered.items[0]?.possibleReplies).toEqual([
            { nodeId: "halcyon-workshop", claimId: "fact" },
          ]);
        }
        expect(decisions).toBe(expense);
        db.prepare("DELETE FROM knowledge_nodes WHERE id=?").run("halcyon-workshop");
        expect(
          (await engine.next(batch.id, batch.runId)).items[0]?.possibleReplies,
        ).toBeUndefined();
      }
      expect(db.prepare("SELECT * FROM knowledge_discovery_targets").all()).toEqual([]);
    },
  );

  it("routes a terse confirmation before a low worth judgement and keeps the repair after discovery", async () => {
    source("proposal", "p1", "The Halcyon workshop booking HAL482 is pending.");
    await wiki(
      "halcyon-workshop",
      "source:proposal",
      "The Halcyon workshop booking HAL482 is pending.",
    );
    db.prepare("DELETE FROM knowledge_changes").run();
    now += 1000;
    source("HAL482-workshop", "reply", "Confirmed.");
    await engine.tick();
    score = 0;
    const batch = batchFor("HAL482-workshop");
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (i) => i.source?.id === "HAL482-workshop",
    );
    expect(offered).toBeDefined();
    expect(
      db
        .prepare("SELECT node_id FROM knowledge_discovery_targets WHERE source_id=?")
        .all("HAL482-workshop"),
    ).toEqual([{ node_id: "halcyon-workshop" }]);
    // Older receipts sort before this revision and used to fill the
    // delivery limit before any of them was checked against the batch.
    for (let i = 0; i < 20; i++) {
      const stale = "000-obsolete-" + i;
      db.prepare(
        "INSERT INTO knowledge_discovery_targets VALUES('HAL482-workshop',?,'halcyon-workshop',0)",
      ).run(stale);
      db.prepare(
        "INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason) VALUES('HAL482-workshop',?,'halcyon-workshop',1,'fact','subject_update')",
      ).run(stale);
    }
    const { statements, stop } = recordStatements(db);
    await engine.completeSource(batch.id, batch.runId, offered!.id, offered!.inputFingerprint);
    const repair = (await engine.next(batch.id, batch.runId)).items.find(
      (i) => i.id === "halcyon-workshop",
    );
    stop();
    const plans = [...statements]
      .filter(([sql]) => sql.includes("FROM knowledge_discovery_targets WHERE node_id=page"))
      .flatMap(([sql, params]) => queryPlan(db, sql, params));
    expect(plans).toContainEqual(
      expect.stringMatching(/SEARCH .*knowledge_discovery_target_nodes.*node_id=.*source_id>/),
    );
    expect(plans).toContainEqual(
      expect.stringMatching(/SEARCH t USING .*source_id=.*source_revision=.*node_id=/),
    );
    expect(repair?.reconciliation).toEqual([
      { sourceId: "HAL482-workshop", claimId: "fact", reason: "open_question" },
    ]);
  });
  function routeProject(sourceId: string) {
    return writeGate["knowledge.discoveryTargets"](
      {
        sourceId,
        sourceRevision: readKnowledgeSourceRevision(db, sourceId)!,
        nodeIds: ["project"],
        routes: [
          {
            nodeId: "project",
            claimId: "fact",
            kind: "wiki",
            revision: 1,
            reason: "subject_update",
          },
        ],
      },
      now,
    );
  }

  it.each(["active", "interrupted", "retried"])(
    "finishes a large %s reconciliation in bounded calls before releasing its page",
    async (mode) => {
      setLabFlag(db, "brain", true);
      source();
      await wiki();
      for (let i = 0; i < 72; i++) {
        const id = "notice-" + i;
        source(id);
        await routeProject(id);
        recordKnowledgeCoverage(
          db,
          {
            subjectId: id,
            inputRevision: "v1",
            phase: "interpretation",
            policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
            status: "considered",
          },
          now,
        );
      }
      db.exec("DELETE FROM knowledge_changes");
      enqueueKnowledgeWork(
        db,
        {
          id: "review-project",
          subjectId: "project",
          subjectKind: "node",
          reason: "review",
          inputRevision: "1",
          tier: "immediate",
          dueAt: now,
        },
        now,
      );
      await engine.tick();
      const batch = batchFor("project");
      const offer = (await engine.next(batch.id, batch.runId)).items.find(
        (i) => i.id === "project",
      )!;
      expect(offer.reconciliation).toHaveLength(16);
      const reads = directKnowledgeSelectionReads(db);
      engine.deps.selectionReads = reads;
      const read = vi.spyOn(reads, "knowledgeRoutePage");
      const apply = vi.spyOn(writeGate, "knowledge.continueRouteOutcomes");
      const left = () =>
        Number(
          db
            .prepare("SELECT COUNT(*) FROM knowledge_routing_hints WHERE disposition IS NULL")
            .pluck()
            .get(),
        );
      if (mode !== "active") apply.mockRejectedValueOnce(new Error("Interrupted acknowledgement"));
      const save = engine.saveNode(
        batch.id,
        batch.runId,
        "project",
        offer.inputFingerprint,
        {
          id: "project",
          kind: "wiki",
          title: "project",
          markdown: service.fetch("project", true)!.markdown,
          expectedRevision: 1,
          inputVersions: offer.inputVersions,
        },
        ["fact"],
        undefined,
        { status: "deferred", reason: "The workshop location remains undecided." },
      );
      if (mode !== "active") {
        await expect(save).rejects.toThrow("Interrupted acknowledgement");
        const pending = left();
        expect(pending).toBeGreaterThan(32);
        const rebooted = new KnowledgeEngine(engine.deps);
        if (mode === "retried") {
          await rebooted.next(batch.id, batch.runId);
        } else {
          await rebooted.tick();
          expect(left()).toBe(pending - 32);
          await rebooted.tick();
        }
      } else {
        await save;
        expect(
          listKnowledgeFrontier(db, batch.id).find(
            (item) => item.inputFingerprint === offer.inputFingerprint,
          )?.status,
        ).toBe("unchanged");
      }
      expect(left()).toBe(0);
      expect(read).toHaveBeenCalledTimes(mode === "active" ? 2 : 3);
      expect(apply.mock.calls.every(([page]) => page.keys.length <= 32)).toBe(true);
      expect(
        db
          .prepare(
            "SELECT COUNT(*) FROM knowledge_routing_hints WHERE disposition='defer' AND result_revision=2",
          )
          .pluck()
          .get(),
      ).toBe(72);
    },
  );

  it("reclaims superseded discovery proposals in bounded ticks without dismissing a live challenge", async () => {
    setLabFlag(db, "brain", true);
    source();
    await wiki();
    db.prepare(
      "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='project'",
    ).run(CONTEXTUAL_VERIFIER);
    const proof = () => readQualifiedKnowledgeSupport(db, "project").verifiedSupport;
    expect(proof()).toHaveLength(1);
    for (let i = 0; i < 70; i++) {
      const id = "old-" + i;
      source(id, "first");
      await routeProject(id);
      source(id, "second");
      // Same hash again, different evidence generation.
      source(id, "first");
    }
    db.exec("DELETE FROM knowledge_changes");
    expect(proof()).toEqual([]); // Distinct-source budget exhausted.
    source("still-live");
    await routeProject("still-live");
    db.exec("DELETE FROM knowledge_changes");
    const old = () =>
      db
        .prepare("SELECT source_id FROM knowledge_discovery_targets WHERE source_id LIKE 'old-%'")
        .all();
    await engine.tick();
    expect(old().length).toBeLessThan(70);
    expect(old().length).toBeGreaterThan(0);
    for (let i = 0; i < 9; i++) await engine.tick();
    expect(old()).toEqual([]);
    expect(db.prepare("SELECT source_id FROM knowledge_routing_hints").all()).toEqual([
      { source_id: "still-live" },
    ]);
    expect(proof()).toEqual([]);
    db.exec(
      "UPDATE knowledge_routing_hints SET disposition='preserve' WHERE source_id='still-live'",
    );
    expect(proof()).toHaveLength(1);
    await routeProject("old-1");
    expect(proof()).toEqual([]);
  });

  it("rests after a route pass, waking for a source edit and rechecking exclusions after selection", async () => {
    setLabFlag(db, "brain", true);
    source();
    await wiki();
    source("note");
    await routeProject("note");
    db.exec("DELETE FROM knowledge_changes");
    const reads = directKnowledgeSelectionReads(db);
    engine.deps.selectionReads = reads;
    const scan = reads.knowledgeSupersededRoutes;
    const select = vi.spyOn(reads, "knowledgeSupersededRoutes");
    const discard = vi.spyOn(writeGate, "knowledge.discardSupersededRoutes");
    await engine.tick();
    await engine.tick();
    expect(select).toHaveBeenCalledTimes(1);
    expect(discard).not.toHaveBeenCalled();
    select.mockImplementationOnce(async (...args) => {
      const page = await scan(...args);
      settings = resolveBrainSettings({
        bootstrap: { enabled: false },
        excludedSources: ["fictional"],
      });
      return page;
    });
    source("note", "edited");
    await engine.tick();
    expect(select).toHaveBeenNthCalledWith(2, null, ["note"]);
    expect(discard).toHaveBeenCalledWith([["note", "v1", "project", "fact"]], ["fictional"]);
    expect(db.prepare("SELECT source_id FROM knowledge_routing_hints").all()).toEqual([
      { source_id: "note" },
    ]);
    settings = resolveBrainSettings({ bootstrap: { enabled: false } });
    await engine.tick();
    await engine.tick();
    expect(select).toHaveBeenCalledTimes(3);
    expect(db.prepare("SELECT * FROM knowledge_routing_hints").all()).toEqual([]);
  });
  it("reopens a deferred challenge only on a later page review and requires a fresh receipt", async () => {
    const id = "projection";
    const claim = "Use of the projector for JPT419 is pending.";
    source("proposal", "v1", claim);
    await wiki(id, "source:proposal", claim);
    db.exec("DELETE FROM knowledge_changes");
    now++;
    source("JPT419", "reply", "Approved.");
    db.exec("UPDATE documents SET source_id='archive' WHERE id='JPT419'");
    await engine.tick();
    const first = batchFor("JPT419");
    const incoming = (await engine.next(first.id, first.runId)).items[0]!;
    await engine.completeSource(first.id, first.runId, incoming.id, incoming.inputFingerprint);
    const challenge = () =>
      db
        .prepare(
          "SELECT disposition,basis,result_revision FROM knowledge_routing_hints WHERE node_id=?",
        )
        .get(id);
    const proof = () => {
      // Stand in for the verifier at both ends of the lifecycle.
      db.prepare(
        "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?",
      ).run(CONTEXTUAL_VERIFIER, id);
      return readQualifiedKnowledgeSupport(db, id).verifiedSupport;
    };
    const explain = async (batch: typeof first, reason?: string) => {
      const tools = buildKnowledgeTools(service, { runId: batch.runId, batchId: batch.id, engine });
      const call = (name: string, value: unknown = {}) =>
        tools.find((t) => t.name === name)!.invoke(value, { sessionId: "test", messageId: "test" });
      const frontier = await call("knowledge_next_frontier");
      if (reason)
        expect(frontier).toMatchObject({
          data: {
            items: expect.arrayContaining([
              expect.objectContaining({
                id,
                reconciliation: [{ sourceId: "JPT419", claimId: "fact", reason: "open_question" }],
              }),
            ]),
          },
        });
      else {
        const item = (await engine.next(batch.id, batch.runId)).items.find(
          (entry) => entry.id === id,
        )!;
        expect(item.reconciliation).toBeUndefined();
        expect(item.inputVersions).not.toHaveProperty("source:JPT419");
      }
      await call("knowledge_fetch", { id, editing: true });
      await call("knowledge_list", { kind: "wiki" });
      const keep = () =>
        call("knowledge_edit", {
          node: { id, edits: [] },
          reviewedClaimIds: ["fact"],
          reconciliationReasons: reason ? [{ sourceId: "JPT419", claimId: "fact", reason }] : [],
          placementAssessment: {
            status: "standalone",
            reason: "Self-contained equipment reference.",
          },
        });
      if (reason) {
        expect(await keep()).toMatchObject({
          kind: "error",
          message: expect.stringContaining("knowledge_reference"),
        });
        await call("knowledge_reference", { ref: "source:JPT419" });
      }
      if (reason === "different_scope") {
        // A source write can overtake an otherwise valid explanation on
        // its way to the writer. Even an uncited lead must be rechecked.
        const save = writeGate["knowledge.save"];
        const race = vi.spyOn(writeGate, "knowledge.save").mockImplementationOnce((input, at) => {
          db.exec("UPDATE documents SET content_hash='newer' WHERE id='JPT419'");
          return save(input, at);
        });
        expect(await keep()).toMatchObject({
          kind: "error",
          message: expect.stringContaining("source inputs changed"),
        });
        race.mockRestore();
        expect(challenge()).toMatchObject({ disposition: "defer", result_revision: 2 });
        db.exec("UPDATE documents SET content_hash='reply' WHERE id='JPT419'");
      }
      now++;
      expect(await keep()).toMatchObject({ kind: "structured" });
      expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    };
    await explain(first, "insufficient_evidence");
    expect(challenge()).toEqual({
      disposition: "defer",
      basis: "insufficient_evidence",
      result_revision: 2,
    });
    expect(proof()).toEqual([]);
    now++;
    await engine.tick();
    expect(batchFor(id)).toBeUndefined();
    const review = async (workId: string) => {
      now++;
      enqueueKnowledgeWork(
        db,
        {
          id: workId,
          subjectId: id,
          subjectKind: "node",
          reason: "review",
          inputRevision: String(service.fetch(id)!.revision),
          tier: "immediate",
          dueAt: now,
        },
        now,
      );
      await engine.tick();
      return batchFor(id);
    };
    settings = { ...settings, excludedSources: ["archive"] };
    await explain(await review("excluded-review"));
    expect(challenge()).toMatchObject({ disposition: "defer", result_revision: 2 });
    settings = { ...settings, excludedSources: [] };
    expect(proof()).toEqual([]);
    await explain(await review("follow-up"), "different_scope");
    expect(challenge()).toEqual({
      disposition: "preserve",
      basis: "different_scope",
      result_revision: 4,
    });
    expect(proof()).toHaveLength(1);
    expect(service.fetch(id)?.claims[0]?.text).toBe(claim);
  });

  it("carries unanswered leads across a partial edit and binds a preservation reason to an offered current read", async () => {
    const id = "theatre";
    source("request", "old", "Two possible changes to the stage setup.");
    const one = '<claim id="stand" refs="source:request">A stand for RTS871 is pending.</claim>';
    const two =
      '<claim id="wiring" refs="source:request">Wiring permission for RTS871 is still pending.</claim>';
    const markdown = one + "\n" + two;
    await service.save({
      id,
      kind: "wiki",
      title: "Stage setup",
      markdown,
      expectedRevision: 0,
      inputVersions: { "source:request": "old" },
    });
    db.exec("DELETE FROM knowledge_changes");
    now++;
    source("RTS871", "latest", "The stand is confirmed. This answer only concerns the stand.");
    await engine.tick();
    const batch = batchFor("RTS871");
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (i) => i.source?.id === "RTS871",
    )!;
    await engine.completeSource(batch.id, batch.runId, offered.id, offered.inputFingerprint);
    const current = (await engine.next(batch.id, batch.runId)).items.find((i) => i.id === id)!;
    expect(current.reconciliation?.map((r) => r.claimId).sort()).toEqual(["stand", "wiring"]);
    const status = () =>
      db
        .prepare(
          "SELECT node_revision n,claim_id c,disposition d,basis,result_revision r FROM knowledge_routing_hints WHERE node_id=? ORDER BY c",
        )
        .all(id);
    const edit = {
      id,
      title: "Stage setup",
      kind: "wiki" as const,
      expectedRevision: 1,
      inputVersions: current.inputVersions,
      markdown: markdown.replace(
        one,
        '<claim id="stand" refs="source:RTS871">The stand for RTS871 is confirmed.</claim>',
      ),
    };
    await engine.saveNode(batch.id, batch.runId, id, current.inputFingerprint, edit, ["stand"]);
    expect(status()).toEqual([
      { n: 1, c: "stand", d: "revise", basis: "source_cited", r: 2 },
      { n: 2, c: "wiring", d: null, basis: null, r: null },
    ]);
    const tools = buildKnowledgeTools(service, { runId: batch.runId, batchId: batch.id, engine });
    const call = (name: string, value: unknown = {}) =>
      tools.find((t) => t.name === name)!.invoke(value, { sessionId: "test", messageId: "test" });
    const reply = { sourceId: "RTS871", claimId: "wiring", reason: "different_scope" };
    const retain = (reconciliationReasons = [reply]) =>
      call("knowledge_edit", {
        node: { id, edits: [] },
        reviewedClaimIds: ["wiring"],
        reconciliationReasons,
      });
    const frontier = await call("knowledge_next_frontier");
    expect(frontier).toMatchObject({
      data: {
        items: expect.arrayContaining([
          expect.objectContaining({
            id,
            reconciliation: [{ sourceId: "RTS871", claimId: "wiring", reason: "open_question" }],
          }),
        ]),
      },
    });
    await call("knowledge_fetch", { id, editing: true });
    expect(await retain()).toMatchObject({
      kind: "error",
      message: expect.stringContaining("knowledge_reference"),
    });
    expect(await call("knowledge_reference", { ref: "source:RTS871" })).toMatchObject({
      kind: "structured",
    });
    expect(await retain([{ ...reply, claimId: "stand" }])).toMatchObject({ kind: "error" });
    expect(await retain([reply, reply])).toMatchObject({ kind: "error" });
    expect(service.fetch(id)?.revision).toBe(2);
    expect(status()[1]).toMatchObject({ d: null });
    expect(await retain()).toMatchObject({ kind: "structured" });
    expect(status()[1]).toEqual({
      n: 2,
      c: "wiring",
      d: "preserve",
      basis: "different_scope",
      r: 3,
    });
    expect(service.fetch(id)?.claims.find((c) => c.id === "wiring")?.text).toContain(
      "still pending",
    );
    db.exec("DELETE FROM knowledge_discovery_targets WHERE source_id='RTS871'");
    expect(status()).toEqual([]);
  });

  it.each(["routed", "whole page"] as const)(
    "scopes a long page after a %s request without dropping independent work",
    async (goal) => {
      settings.knowledge.maxFrontierChars = 4096;
      source("original", "old", "Assignment for BRT837 is pending.");
      const id = "equipment";
      const title = "Equipment reservations";
      const other = Array.from(
        { length: 80 },
        (_, index) => "a" + String(index).padStart(3, "0").padEnd(55, "x"),
      );
      const markdown = [
        '<claim id="z-booking" refs="source:original">Assignment for BRT837 is pending.</claim>',
        ...other.map(
          (claim, i) =>
            `<claim id="${claim}" refs="source:original">Locker ${i} needs a key.</claim>`,
        ),
      ].join("\n");
      await service.save({
        id,
        title,
        kind: "wiki",
        expectedRevision: 0,
        markdown,
        inputVersions: { "source:original": "old" },
      });
      db.exec("DELETE FROM knowledge_changes");
      now++;
      source("BRT837", "reply", "Confirmed.");
      await engine.tick();
      const batch = batchFor("BRT837");
      const next = () => engine.next(batch.id, batch.runId);
      const input = (await next()).items.find((item) => item.id === "source:BRT837")!;
      const reads = vi.spyOn(service, "referenceRevision");
      await engine.completeSource(
        batch.id,
        batch.runId,
        input.id,
        input.inputFingerprint,
        false,
        undefined,
        goal === "whole page" ? [id] : [],
      );
      const repeated = reads.mock.calls.filter(([ref]) => ref === "source:original").length;
      reads.mockRestore();
      expect(repeated).toBe(1);
      const repair = (await next()).items.find((item) => item.id === id)!;
      expect(repair.pendingClaimIds[0]).toBe("z-booking");
      expect(repair).toMatchObject({
        ...(goal === "whole page" ? { pendingClaimCount: 81, pendingClaimIdsOmitted: true } : {}),
        inputVersionsOmitted: true,
        fetchRequired: { kind: "wiki", revision: 1 },
        reconciliation: [{ sourceId: "BRT837", claimId: "z-booking", reason: "open_question" }],
      });
      expect(repair.node).toBeUndefined();
      const versions: Record<string, string | number> = {};
      let after: string | undefined;
      do {
        const result = engine.maintenanceInputs(batch.id, batch.runId, id, after, 1);
        expect(result.inputFingerprint).toBe(repair.inputFingerprint);
        expect(Object.keys(result.inputVersions)).toHaveLength(1);
        Object.assign(versions, result.inputVersions);
        after = result.nextAfter;
      } while (after);
      expect(versions).toMatchObject({ "source:BRT837": "reply", "source:original": "old" });
      await engine.saveNode(
        batch.id,
        batch.runId,
        id,
        repair.inputFingerprint,
        {
          id,
          title,
          kind: "wiki",
          expectedRevision: 1,
          inputVersions: versions,
          markdown: markdown.replace(
            'refs="source:original">Assignment for BRT837 is pending.',
            'refs="source:BRT837">Assignment for BRT837 is confirmed.',
          ),
        },
        ["z-booking"],
      );
      const remainder = (await next()).items.find((item) => item.id === id)!;
      if (goal === "routed") {
        expect(repair.pendingClaimIds).toEqual(["z-booking"]);
        expect(remainder).toBeUndefined();
        expect(
          db
            .prepare(
              "SELECT count(*) AS n FROM knowledge_claim_outcomes WHERE batch_id=? AND node_id=?",
            )
            .get(batch.id, id),
        ).toEqual({ n: 1 });
        expect(
          db
            .prepare(
              "SELECT COUNT(*) n FROM knowledge_claims WHERE node_id=? AND meaning_revision=1",
            )
            .get(id),
        ).toEqual({ n: 80 });
        return;
      }
      expect(remainder).toMatchObject({ pendingClaimCount: 80, pendingClaimIdsOmitted: true });
      expect(remainder.pendingClaimIds).toEqual(other.slice(0, remainder.pendingClaimIds.length));
      expect(remainder.reconciliation).toBeUndefined();
      expect(
        db
          .prepare(
            "SELECT COUNT(*) n FROM knowledge_claim_outcomes WHERE input_fingerprint=? AND status='pending'",
          )
          .get(remainder.inputFingerprint),
      ).toEqual({ n: 80 });
    },
  );

  it("settles a completed batch before backend resolution or new-source adoption", async () => {
    source();
    await engine.tick();
    const batch = batchFor("input");
    const offered = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    await engine.completeSource(
      batch.id,
      batch.runId,
      offered.id,
      offered.inputFingerprint,
      false,
      ["interpretation", "organization"],
      [],
    );
    expect(await engine.next(batch.id, batch.runId)).toMatchObject({ done: true });
    // New evidence belongs to its own obligation, not the completed batch's receipt.
    source("input", "v2");
    enqueueKnowledgeWork(
      db,
      {
        id: "later-source-work",
        subjectId: "input",
        subjectKind: "source",
        reason: "change",
        inputRevision: String(service.reference("source:input").revision),
        tier: "routine",
        dueAt: now,
      },
      now,
    );
    const before = db.prepare("SELECT * FROM knowledge_work ORDER BY id").all();
    const advance = vi.spyOn(writeGate, "knowledge.advanceCascade");
    const resolveBackend = vi.fn(() => {
      throw new Error("Terminal work must not resolve a model");
    });
    const dir = mkdtempSync(join(tmpdir(), "omnesis-terminal-run-"));
    const transcripts = new FsCognitionTranscriptStore(dir);
    try {
      const driver = new CognitionRunDriver({
        resolveBackend,
        log,
        transcripts,
        preflight: async (run) => knowledgeFrontierPreflight(await engine.next(batch.id, run.id)),
      });
      expect(
        await driver.execute({
          id: batch.runId,
          kind: "synthesis",
          attempts: 2,
          payload: { focus: "knowledge-maintenance", batchId: batch.id },
          payloadJson: JSON.stringify({ focus: "knowledge-maintenance", batchId: batch.id }),
        }),
      ).toMatchObject({ ok: true, modelId: null, usage: null });
      expect(
        await driver.execute({
          id: "wrong-owner",
          kind: "synthesis",
          attempts: 1,
          payload: { focus: "knowledge-maintenance", batchId: batch.id },
          payloadJson: JSON.stringify({ focus: "knowledge-maintenance", batchId: batch.id }),
        }),
      ).toMatchObject({ ok: false, modelId: null, usage: null });
      expect(resolveBackend).not.toHaveBeenCalled();
      expect(advance).not.toHaveBeenCalled();
      expect(db.prepare("SELECT * FROM knowledge_work ORDER BY id").all()).toEqual(before);
      expect(
        db.prepare("SELECT status FROM knowledge_work WHERE id='later-source-work'").get(),
      ).toEqual({ status: "pending" });
    } finally {
      await transcripts.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("settles a covered offered source with empty phases without losing dependent repair", async () => {
    source();
    await wiki();
    for (const phase of ["interpretation", "organization"] as const)
      recordKnowledgeCoverage(
        db,
        {
          subjectId: "input",
          inputRevision: "v1",
          phase,
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          status: "considered",
        },
        now,
      );
    const coverage = db.prepare("SELECT * FROM knowledge_discovery_coverage ORDER BY phase").all();
    await engine.tick();
    const batch = batchFor("input");
    const offered = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    expect(offered.completionRequirements).toEqual({ requiredPhases: [] });
    const complete = buildKnowledgeTools(service, {
      runId: batch.runId,
      batchId: batch.id,
      engine,
    }).find((tool) => tool.name === "knowledge_discovery_complete")!;
    expect(
      await complete.invoke(
        { id: offered.id, inputFingerprint: "wrong", phases: [] },
        { sessionId: "test", messageId: "test" },
      ),
    ).toMatchObject({ kind: "error" });
    expect(
      await complete.invoke(
        { id: offered.id, inputFingerprint: offered.inputFingerprint, phases: [] },
        { sessionId: "test", messageId: "test" },
      ),
    ).toMatchObject({ kind: "structured" });
    expect(db.prepare("SELECT * FROM knowledge_discovery_coverage ORDER BY phase").all()).toEqual(
      coverage,
    );
    expect((await engine.next(batch.id, batch.runId)).items).toContainEqual(
      expect.objectContaining({ id: "project" }),
    );
  });

  it("bounds large frontier responses and requires explicit full-page fetches", async () => {
    settings = { ...settings, knowledge: { ...settings.knowledge, maxFrontierChars: 4096 } };
    saveKnowledgeNode(
      db,
      {
        id: "large",
        kind: "wiki",
        title: "Large planning context",
        markdown: "A long fictional planning note. ".repeat(1000),
        expectedRevision: 0,
        inputVersions: {},
        metadata: { nextReviewAt: now },
      },
      now,
    );
    db.exec("DELETE FROM knowledge_changes");
    await engine.tick();
    const batch = batchFor("large");
    const view = await engine.next(batch.id, batch.runId);
    expect(JSON.stringify(view).length).toBeLessThanOrEqual(4096);
    expect(view.items[0]).toMatchObject({
      id: "large",
      maintenanceGoal: "wiki_curation",
      maintenanceTask: expect.stringContaining("even in an organization batch"),
      fetchRequired: { id: "large", kind: "wiki" },
      inputVersionsOmitted: true,
      inputVersions: {},
    });
    expect(view.items[0]?.node).toBeUndefined();
    expect(service.fetch("large", true)!.markdown.length).toBeGreaterThan(4096);
    expect(listKnowledgeFrontier(db, batch.id)[0]?.status).toBe("offered");
    expect((await engine.next(batch.id, batch.runId)).done).toBe(false);
  });

  it("holds routine work until due, then offers the real source revision", async () => {
    score = 0.1;
    source();
    expect((await engine.tick()).enqueued).toBe(0);
    const pending = db
      .prepare("SELECT due_at FROM knowledge_work WHERE subject_id='input'")
      .get() as { due_at: number };
    expect(pending.due_at).toBe(now + settings.knowledge.routineDelayMs);
    now = pending.due_at;
    score = 0.9;
    await engine.tick();
    const batch = batchFor("input");
    expect(batch).toBeDefined();
    const view = await engine.next(batch.id, batch.runId);
    expect(view.items[0]?.source).toMatchObject({ id: "input", contentHash: "v1" });
  });

  it("does not bootstrap historic unlinked evidence without operator start", async () => {
    source("historic", "old", "An archived proposal.", now - 40 * 86400000);
    // Existing migration corpus has no new-ingestion journal obligation.
    db.prepare("DELETE FROM knowledge_changes").run();
    await engine.tick();
    expect(
      db.prepare("SELECT 1 FROM knowledge_work WHERE subject_id='historic'").get(),
    ).toBeUndefined();
    settings = { ...settings, bootstrap: { ...settings.bootstrap, enabled: true } };
    await engine.tick();
    expect(
      db.prepare("SELECT 1 FROM knowledge_work WHERE subject_id='historic'").get(),
    ).toBeUndefined();
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    await engine.tick();
    expect(batchFor("historic")).toBeDefined();
  });

  it("admits history independently of live backlog and rotates quieter sources", async () => {
    settings = {
      ...settings,
      bootstrap: { ...settings.bootstrap, enabled: true, batchSize: 1 },
      knowledge: { ...settings.knowledge, bootstrapBatchSize: 1, maxSeeds: 1 },
    };
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    for (const id of ["a-new", "a-old", "z-quiet"])
      source(id, "v1", "Archived fictional note", now - 40 * 86400000);
    db.exec("DELETE FROM knowledge_changes");
    db.prepare("UPDATE documents SET source_id=? WHERE id=?").run("alpha", "a-new");
    db.prepare("UPDATE documents SET source_id=?,source_created_at=? WHERE id=?").run(
      "alpha",
      new Date(now - 50 * 86400000).toISOString(),
      "a-old",
    );
    db.prepare("UPDATE documents SET source_id=? WHERE id=?").run("zeta", "z-quiet");
    source("live");
    await engine.tick();
    await engine.tick();
    await engine.tick();
    const admitted = db
      .prepare("SELECT subject_id FROM knowledge_work WHERE reason='discovery' ORDER BY subject_id")
      .all();
    expect(admitted).toEqual([{ subject_id: "a-new" }, { subject_id: "z-quiet" }]);
  });

  it.each(["fresh", "upgrade"] as const)(
    "fills one source's authorized batch without edit debounce on a %s database",
    async (mode) => {
      settings = resolveBrainSettings({
        bootstrap: {
          enabled: true,
          batchSize: 8,
          maxRuns: 50,
          maxRunsPerDay: 50,
          backlogTarget: 4,
        },
        knowledge: { bootstrapBatchSize: 4 },
      });
      db.prepare(
        "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
      ).run(String(now));
      for (let index = 0; index < 7; index++)
        source(
          `archive-${index}`,
          "v1",
          "Archived workshop record.",
          now - (40 + index) * 86400000,
        );
      if (mode === "upgrade") {
        source("considered", "v1", "Previously considered workshop record.");
        recordKnowledgeCoverage(
          db,
          {
            subjectId: "considered",
            inputRevision: "v1",
            phase: "organization",
            policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
            status: "considered",
          },
          now,
        );
      }
      db.exec("DELETE FROM knowledge_changes");
      await engine.tick();
      const rows = () =>
        db
          .prepare(
            "SELECT subject_id,tier,due_at FROM knowledge_work WHERE reason='discovery' ORDER BY subject_id",
          )
          .all();
      expect(rows()).toEqual(
        Array.from({ length: 4 }, (_, index) => ({
          subject_id: `archive-${index}`,
          tier: "routine",
          due_at: now,
        })),
      );
      expect(settings.knowledge.routineDelayMs).toBeGreaterThan(0);
      expect(
        db.prepare("SELECT SUM(count) AS count FROM knowledge_historical_admissions").get(),
      ).toEqual({ count: 4 });
      await engine.tick();
      expect(rows()).toHaveLength(4); // Pending/batched work still occupies its backlog allowance.
    },
  );

  it("fills spare historical capacity in rounds without starving a quiet source", async () => {
    settings = resolveBrainSettings({
      bootstrap: { enabled: true, batchSize: 4, maxRuns: 50, maxRunsPerDay: 50, backlogTarget: 20 },
      knowledge: { bootstrapBatchSize: 4 },
    });
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    for (let index = 0; index < 6; index++) {
      source(`prolific-${index}`, "v1", "Archived workshop record.", now - (40 + index) * 86400000);
      db.prepare("UPDATE documents SET source_id='alpha' WHERE id=?").run(`prolific-${index}`);
    }
    source("quiet", "v1", "Archived workshop record.", now - 80 * 86400000);
    db.prepare("UPDATE documents SET source_id='zeta' WHERE id='quiet'").run();
    db.exec("DELETE FROM knowledge_changes");
    await engine.tick();
    expect(
      db
        .prepare(
          "SELECT subject_id FROM knowledge_work WHERE reason='discovery' ORDER BY subject_id",
        )
        .all(),
    ).toEqual([
      { subject_id: "prolific-0" },
      { subject_id: "prolific-1" },
      { subject_id: "prolific-2" },
      { subject_id: "quiet" },
    ]);
  });

  it("reads a source's backlog once per pass and passes over a document covered meanwhile", async () => {
    settings = resolveBrainSettings({
      bootstrap: { enabled: true, batchSize: 4, maxRuns: 50, maxRunsPerDay: 50, backlogTarget: 20 },
      knowledge: { bootstrapBatchSize: 4 },
    });
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    for (let index = 0; index < 4; index++) {
      source(`archive-${index}`, "v1", "Archived workshop record.", now - (40 + index) * 86400000);
      db.prepare("UPDATE documents SET source_id='alpha' WHERE id=?").run(`archive-${index}`);
    }
    db.exec("DELETE FROM knowledge_changes");
    const direct = directKnowledgeSelectionReads(db);
    const backlogReads: number[] = [];
    const reads: KnowledgeSelectionReads = {
      ...direct,
      async knowledgeDiscoveryBacklog(options) {
        const docs = await direct.knowledgeDiscoveryBacklog(options);
        backlogReads.push(docs.length);
        // Another writer covers the second document after it was read.
        if (backlogReads.length === 1)
          recordKnowledgeCoverage(
            db,
            {
              subjectId: "archive-1",
              inputRevision: "v1",
              phase: "organization",
              policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
              status: "considered",
            },
            now,
          );
        return docs;
      },
    };
    await new KnowledgeEngine({ ...engine.deps, selectionReads: reads }).tick();
    expect(
      db
        .prepare(
          "SELECT subject_id FROM knowledge_work WHERE reason='discovery' ORDER BY subject_id",
        )
        .all(),
    ).toEqual([
      { subject_id: "archive-0" },
      { subject_id: "archive-2" },
      { subject_id: "archive-3" },
    ]);
    // One read for the pass, and one that finds the source has nothing left.
    expect(backlogReads).toEqual([4, 0]);
  });

  it.each(["maxRuns", "maxRunsPerDay", "batchSize"] as const)(
    "honors historical %s while filling a prolific source",
    async (bound) => {
      settings = resolveBrainSettings({
        bootstrap: {
          enabled: true,
          maxRuns: 50,
          maxRunsPerDay: 50,
          backlogTarget: 50,
          batchSize: 8,
          [bound]: 2,
        },
        knowledge: { bootstrapBatchSize: 8 },
      });
      db.prepare(
        "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
      ).run(String(now));
      for (let index = 0; index < 5; index++)
        source(`bounded-${index}`, "v1", "Archived workshop record.", now - 40 * 86400000);
      db.exec("DELETE FROM knowledge_changes");
      await engine.tick();
      expect(
        db.prepare("SELECT COUNT(*) AS count FROM knowledge_work WHERE reason='discovery'").get(),
      ).toEqual({ count: 2 });
      if (bound !== "batchSize") {
        await engine.tick();
        expect(
          db.prepare("SELECT COUNT(*) AS count FROM knowledge_work WHERE reason='discovery'").get(),
        ).toEqual({ count: 2 });
      }
    },
  );

  it("does not fill historical capacity outside its active hours", async () => {
    const localHour = new Date(now).getHours();
    const hour = (offset: number) => `${String((localHour + offset) % 24).padStart(2, "0")}:00`;
    settings = resolveBrainSettings({
      bootstrap: { enabled: true, activeHours: { from: hour(1), to: hour(2) } },
    });
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    for (let index = 0; index < 4; index++)
      source(`closed-${index}`, "v1", "Archived workshop record.", now - 40 * 86400000);
    db.exec("DELETE FROM knowledge_changes");
    await engine.tick();
    expect(
      db.prepare("SELECT 1 FROM knowledge_work WHERE reason='discovery'").get(),
    ).toBeUndefined();
  });

  it("admits only history dated within its horizon, by the document's own date", async () => {
    settings = resolveBrainSettings({
      bootstrap: {
        enabled: true,
        batchSize: 10,
        maxRuns: 50,
        maxRunsPerDay: 50,
        backlogTarget: 20,
      },
      knowledge: { bootstrapBatchSize: 10 },
    });
    expect(settings.bootstrap.horizonMs).toBe(90 * 86400000);
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    for (const [id, days] of [
      ["within-30", 30],
      ["within-89", 89],
      ["beyond-91", 91],
      ["beyond-400", 400],
    ] as const)
      source(id, "v1", "Archived workshop record.", now - days * 86400000);
    db.exec("DELETE FROM knowledge_changes");
    const admitted = () =>
      db
        .prepare(
          "SELECT subject_id FROM knowledge_work WHERE reason='discovery' ORDER BY subject_id",
        )
        .all();
    await engine.tick();
    await engine.tick();
    expect(admitted()).toEqual([{ subject_id: "within-30" }, { subject_id: "within-89" }]);
    // Raising the horizon is live: the next pass reaches further back.
    settings = resolveBrainSettings({
      bootstrap: {
        enabled: true,
        batchSize: 10,
        maxRuns: 50,
        maxRunsPerDay: 50,
        backlogTarget: 20,
        horizon: "1y",
      },
      knowledge: { bootstrapBatchSize: 10 },
    });
    await engine.tick();
    expect(admitted()).toEqual([
      { subject_id: "beyond-91" },
      { subject_id: "within-30" },
      { subject_id: "within-89" },
    ]);
  });

  it("leaves a source with no history left to admit unscanned until its rest ends", async () => {
    settings = resolveBrainSettings({
      bootstrap: {
        enabled: true,
        batchSize: 10,
        maxRuns: 50,
        maxRunsPerDay: 50,
        backlogTarget: 20,
      },
      knowledge: { bootstrapBatchSize: 10 },
    });
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    source("reviewed", "v1", "Archived workshop record.", now - 10 * 86400000);
    db.exec("DELETE FROM knowledge_changes");
    // Coverage that expires soon is the slow path by which history becomes eligible again.
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "reviewed",
        inputRevision: "v1",
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "considered",
        reconsiderAt: now + 60_000,
      },
      now,
    );
    const prepare = vi.spyOn(db, "prepare");
    const scans = () =>
      prepare.mock.calls.filter(([sql]) =>
        String(sql).includes("FROM knowledge_discovery_coverage c WHERE c.subject_id=d.id"),
      ).length;
    const admitted = () =>
      db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='discovery'").all();
    await engine.tick();
    expect(scans()).toBe(1);
    expect(admitted()).toEqual([]);
    // Idle ticks within the rest neither rescan the source nor see the expired coverage.
    now += 120_000;
    await engine.tick();
    await engine.tick();
    expect(scans()).toBe(1);
    expect(admitted()).toEqual([]);
    now += EXHAUSTED_SOURCE_REST_MS;
    await engine.tick();
    expect(scans()).toBeGreaterThan(1);
    expect(admitted()).toEqual([{ subject_id: "reviewed" }]);
  });

  it("retires pending historical work the horizon excludes, even while admission is paused", async () => {
    settings = resolveBrainSettings({ bootstrap: { enabled: false, horizon: "60d" } });
    source("aged-out", "v1", "Archived workshop record.", now - 75 * 86400000);
    source("in-scope", "v1", "Archived workshop record.", now - 20 * 86400000);
    source("live-edit", "v1", "Archived workshop record.", now - 75 * 86400000);
    db.exec("DELETE FROM knowledge_changes");
    for (const [id, reason] of [
      ["aged-out", "discovery"],
      ["in-scope", "discovery"],
      ["live-edit", "change"],
    ] as const)
      await writeGate["knowledge.enqueue"](
        {
          id: `kw-${id}`,
          subjectId: id,
          subjectKind: "source",
          reason,
          inputRevision: "v1",
          tier: "routine",
          dueAt: now + 86400000,
        },
        now,
      );
    const counted = db
      .prepare<[], { count: number }>(
        "SELECT SUM(count) AS count FROM knowledge_historical_admissions",
      )
      .get()!.count;
    await engine.tick();
    await engine.tick();
    expect(
      db.prepare("SELECT subject_id,reason FROM knowledge_work ORDER BY subject_id").all(),
    ).toEqual([
      { subject_id: "in-scope", reason: "discovery" },
      // Reactive work is never historical admission, whatever its date.
      { subject_id: "live-edit", reason: "change" },
    ]);
    // Retirement does not refund admission already counted against the caps.
    expect(
      db.prepare("SELECT SUM(count) AS count FROM knowledge_historical_admissions").get(),
    ).toEqual({ count: counted });
  });

  it("fills a same-source historical daily allowance without advancing semantic time", async () => {
    settings = resolveBrainSettings({
      bootstrap: { enabled: true, maxRunsPerDay: 2, maxRuns: 50, backlogTarget: 2, batchSize: 10 },
      knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierNodes: 1 },
      derivationBarrier: "0s",
    });
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    for (let i = 1; i <= 4; i++)
      source(`history-${i}`, "same-version", "Archived workshop record", now - i * 86400000);
    db.exec("DELETE FROM knowledge_changes");
    const instant = now;
    for (let pass = 0; pass < 12; pass++) {
      await engine.tick();
      for (const row of db
        .prepare<[], { subject_id: string }>(
          "SELECT subject_id FROM knowledge_work WHERE reason='discovery' AND status='batched'",
        )
        .all()) {
        const batch = batchFor(row.subject_id);
        const offered = (await engine.next(batch.id, batch.runId)).items[0];
        if (offered?.source) {
          await engine.completeSource(batch.id, batch.runId, offered.id, offered.inputFingerprint);
          expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
        }
      }
    }
    expect(now).toBe(instant);
    expect(
      db
        .prepare(
          "SELECT subject_id,status FROM knowledge_work WHERE reason='discovery' ORDER BY subject_id",
        )
        .all(),
    ).toEqual([
      { subject_id: "history-1", status: "completed" },
      { subject_id: "history-2", status: "completed" },
    ]);
    expect(db.prepare("SELECT count FROM knowledge_historical_admissions").get()).toEqual({
      count: 2,
    });
  });

  it("reconsiders due organization even when the discovery gate scores it low", async () => {
    source("revisit");
    db.exec("DELETE FROM knowledge_changes");
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "revisit",
        inputRevision: "v1",
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "gated",
        reconsiderAt: now,
      },
      now - 1000,
    );
    score = 0;
    await engine.tick();
    const batch = batchFor("revisit");
    const view = await engine.next(batch.id, batch.runId);
    expect(view.items).toEqual([
      expect.objectContaining({
        id: "source:revisit",
        review: true,
        completionRequirements: { requiredPhases: ["interpretation", "organization"] },
      }),
    ]);
    expect(
      db
        .prepare(
          "SELECT reconsider_at FROM knowledge_discovery_coverage WHERE subject_id='revisit'",
        )
        .get(),
    ).toEqual({ reconsider_at: now });
  });

  it.each([
    ["before gate", false],
    ["at commit", false],
    ["before gate", true],
    ["at commit", true],
  ] as const)(
    "protects a review that became due %s on queued work (implicit deadline %s)",
    async (when, implicit) => {
      const reviewed = now - (implicit ? settings.knowledge.maxReviewIntervalMs : 50);
      source();
      await engine.tick();
      const batch = batchFor("input");
      const expire = () =>
        recordKnowledgeCoverage(
          db,
          {
            subjectId: "input",
            inputRevision: "v1",
            phase: "organization",
            policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
            status: "gated",
            ...(implicit ? {} : { reconsiderAt: now }),
          },
          reviewed,
        );
      if (when === "before gate") expire();
      else {
        const settle = writeGate["knowledge.settleFrontier"];
        vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementationOnce(
          async (input, at) => {
            expire();
            return settle(input, at);
          },
        );
      }
      score = 0;
      const start = decisions;
      const view = await engine.next(batch.id, batch.runId, { preflight: true });
      expect(
        view.items.find((item) => item.source?.id === "input")?.completionRequirements,
      ).toEqual({ requiredPhases: ["interpretation", "organization"] });
      expect(decisions - start).toBe(when === "before gate" ? 0 : 1);
      expect(
        db
          .prepare(
            "SELECT reviewed_at,reconsider_at FROM knowledge_discovery_coverage WHERE subject_id='input'",
          )
          .all(),
      ).toEqual([{ reviewed_at: reviewed, reconsider_at: implicit ? null : now }]);
    },
  );

  it("revisits legacy gated coverage with no explicit reconsideration timestamp", async () => {
    source("legacy-gated");
    db.exec("DELETE FROM knowledge_changes");
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "legacy-gated",
        inputRevision: "v1",
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "gated",
      },
      now - settings.knowledge.maxReviewIntervalMs - 1,
    );
    expect(
      db
        .prepare(
          "SELECT reconsider_at FROM knowledge_discovery_coverage WHERE subject_id='legacy-gated'",
        )
        .get(),
    ).toEqual({ reconsider_at: null });
    score = 0;
    await engine.tick();
    const batch = batchFor("legacy-gated");
    expect((await engine.next(batch.id, batch.runId)).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "source:legacy-gated",
          review: true,
          completionRequirements: { requiredPhases: ["interpretation", "organization"] },
        }),
      ]),
    );
  });

  it("discovers newly arriving historical evidence even with bootstrap disabled", async () => {
    source("late", "old", "An archived proposal arrived today.", now - 400 * 86400000);
    await engine.tick();
    expect(batchFor("late")).toBeDefined();
  });

  it("offers invalidated temporal evidence even when the discovery gate says irrelevant", async () => {
    source();
    await engine.tick();
    db.prepare(
      `INSERT INTO temporal_annotations(id,interval_start_ms,interval_end_ms,precision,sentence,created_by_run,created_at,updated_at,invalidated_at,invalidation_cause)
      VALUES('casualty',1,2,'day','An obsolete workshop time.','prior',1,1,2,'content_change')`,
    ).run();
    db.prepare("INSERT INTO temporal_annotation_documents VALUES('casualty','input')").run();
    score = 0.1;
    const batch = batchFor("input");
    const view = await engine.next(batch.id, batch.runId);
    expect(view.done).toBe(false);
    expect(view.items[0]?.source?.id).toBe("input");
  });

  it("signals bounded continuation after refreshing root orientation with a one-node frontier", async () => {
    settings = { ...settings, knowledge: { ...settings.knowledge, maxFrontierNodes: 1 } };
    source();
    await wiki("project");
    await engine.tick();
    const root = db
      .prepare<[], { id: string }>("SELECT id FROM knowledge_nodes WHERE kind='root'")
      .get()!;
    const batch = batchFor(root.id);
    expect(batch).toBeDefined();
    await service.save({
      id: "project",
      kind: "wiki",
      title: "project",
      markdown: '<claim id="fact" refs="source:input">The workshop takes place Friday.</claim>',
      expectedRevision: getKnowledgeNode(db, "project")!.revision,
      inputVersions: { "source:input": "v1" },
    });
    const before = now;
    expect(await engine.next(batch.id, batch.runId)).toMatchObject({
      done: false,
      items: [],
      continuation: true,
    });
    const next = await engine.next(batch.id, batch.runId);
    expect(next.items.map((item) => item.id)).toEqual([root.id]);
    expect(now).toBe(before);
  });

  it("distinguishes a fully gated frontier continuation from genuinely waiting for content", async () => {
    settings = { ...settings, knowledge: { ...settings.knowledge, maxFrontierNodes: 1 } };
    source();
    await engine.tick();
    const batch = batchFor("input");
    engine.deps.contentPending = () => new Set(["input"]);
    const waiting = await engine.next(batch.id, batch.runId);
    expect(waiting).toMatchObject({ done: false, items: [] });
    expect(waiting.continuation).toBeUndefined();
    engine.deps.contentPending = () => new Set();
    score = 0;
    expect(await engine.next(batch.id, batch.runId)).toMatchObject({
      done: false,
      items: [],
      continuation: true,
    });
    expect(await engine.next(batch.id, batch.runId)).toMatchObject({ done: true, items: [] });
  });

  it("holds provisional content without model calls and releases immediately when ready", async () => {
    let pending = true;
    engine.deps.contentPending = () => (pending ? new Set(["input"]) : new Set());
    source();
    await engine.tick();
    expect(decisions).toBe(0);
    expect(batchFor("input")).toBeUndefined();
    expect(
      db.prepare("SELECT last_error FROM knowledge_work WHERE subject_id='input'").get(),
    ).toEqual({ last_error: "pending_content" });
    pending = false;
    now += 1;
    await engine.tick();
    expect(batchFor("input")).toBeDefined();
  });

  it("waits only for enabled derivation stages and releases when their stamps arrive", async () => {
    source();
    db.exec(
      "ALTER TABLE documents ADD COLUMN links_extracted_at TEXT; ALTER TABLE documents ADD COLUMN people_resolved_at TEXT; ALTER TABLE documents ADD COLUMN dates_extracted_at TEXT;",
    );
    engine.deps.activeDerivationStages = () =>
      DERIVATION_STAGES.filter((stage) => stage.id === "dates");
    await engine.tick();
    expect(batchFor("input")).toBeUndefined();
    db.prepare("UPDATE documents SET dates_extracted_at=? WHERE id='input'").run(
      new Date(now).toISOString(),
    );
    await engine.tick();
    expect(batchFor("input")).toBeDefined();
  });

  it("releases missing content at its bounded ceiling instead of waiting forever", async () => {
    engine.deps.contentPending = () => new Set(["input"]);
    source();
    await engine.tick();
    expect(batchFor("input")).toBeUndefined();
    now += settings.pendingContentBarrierMs;
    await engine.tick();
    expect(batchFor("input")).toBeDefined();
  });

  it("gives a newly provisional revision its own readiness ceiling in an older active batch", async () => {
    source();
    await engine.tick();
    const batch = batchFor("input");
    now += settings.pendingContentBarrierMs + 1;
    engine.deps.contentPending = () => new Set(["input"]);
    source("input", "v2", "Interim content awaiting completion.");
    await engine.tick();
    const waiting = await engine.next(batch.id, batch.runId);
    expect(waiting).toMatchObject({ done: false, items: [] });
    engine.deps.contentPending = () => new Set();
    now++;
    await engine.tick();
    const ready = await engine.next(batch.id, batch.runId);
    expect(ready.items[0]?.source?.contentHash).toBe("v2");
  });

  it("reconciles canonical blockers even when a separately cited claim remains unchanged", async () => {
    source();
    for (const id of ["blocker", "dependent"]) {
      createOpenLoop(
        db,
        {
          id,
          createdByRun: "fixture",
          title: id,
          description: "Workshop planning",
          confidence: 0.9,
          importance: 0.5,
          docs: ["input"],
          blockedBy: id === "dependent" ? ["blocker"] : [],
        },
        now,
      );
      convertKnowledgeOwner(db, "loop", id, now);
    }
    const blocker = getKnowledgeNode(db, "blocker")!;
    const parentInput = {
      id: blocker.id,
      ownerId: blocker.ownerId!,
      kind: "loop" as const,
      title: blocker.title,
      markdown: '<claim id="stable" refs="source:input">The workshop begins Friday.</claim>',
      inputVersions: { "source:input": "v1" },
    };
    saveKnowledgeNode(db, { ...parentInput, expectedRevision: blocker.revision }, now);
    const ref = "loop:blocker#claim:stable";
    const unchangedClaimVersion = service.reference(ref).revision;
    const dependent = getKnowledgeNode(db, "dependent")!;
    saveKnowledgeNode(
      db,
      {
        id: dependent.id,
        ownerId: dependent.ownerId!,
        kind: "loop",
        title: dependent.title,
        markdown: `<claim id="timing" refs="${ref}">The workshop begins Friday.</claim>`,
        inputVersions: { [ref]: unchangedClaimVersion },
        expectedRevision: dependent.revision,
      },
      now,
    );
    db.exec("DELETE FROM knowledge_changes");
    updateOpenLoop(db, "blocker", { state: "done" }, now);
    saveKnowledgeNode(
      db,
      {
        ...parentInput,
        expectedRevision: getKnowledgeNode(db, "blocker")!.revision,
        canonicalFields: { ...getKnowledgeNode(db, "blocker")!.canonicalFields, state: "done" },
      },
      now,
    );
    expect(service.reference(ref).revision).toBe(unchangedClaimVersion);
    expect(getKnowledgeNode(db, "dependent")!.validity).toBe("current");
    await engine.tick();
    expect(
      db.prepare("SELECT subject_id,reason FROM knowledge_work WHERE subject_id='dependent'").get(),
    ).toEqual({ subject_id: "dependent", reason: "change" });
  });

  it("reviews a surviving loop after its blocker is deleted without declaring it unblocked", async () => {
    source("blocker-evidence");
    source("dependent-evidence");
    for (const id of ["blocker", "dependent"]) {
      createOpenLoop(
        db,
        {
          id,
          createdByRun: "fixture",
          title: id,
          description: "Workshop planning",
          confidence: 0.9,
          importance: 0.5,
          docs: [`${id}-evidence`],
          blockedBy: id === "dependent" ? ["blocker"] : [],
        },
        now,
      );
      convertKnowledgeOwner(db, "loop", id, now);
    }
    db.exec("DELETE FROM knowledge_changes");
    purgeKnowledgeNode(db, "blocker", now);
    expect(getKnowledgeNode(db, "blocker")).toBeNull();
    expect(getKnowledgeNode(db, "dependent")!.canonicalFields.blockedBy).toEqual(["blocker"]);
    await engine.tick();
    expect(
      db.prepare("SELECT subject_id,reason FROM knowledge_work WHERE subject_id='dependent'").get(),
    ).toEqual({ subject_id: "dependent", reason: "change" });
    expect(getKnowledgeNode(db, "dependent")!.canonicalFields).toMatchObject({
      blockedBy: ["blocker"],
      state: "open",
    });
    expect(
      db.prepare("SELECT 1 FROM knowledge_work WHERE subject_id='blocker'").get(),
    ).toBeUndefined();
  });

  it("pages high fanout intake durably without acknowledging unadmitted dependents", async () => {
    source();
    await wiki("parent");
    for (let n = 0; n < 5; n++) await wiki(`child-${n}`, "wiki:parent#claim:fact");
    db.prepare("DELETE FROM knowledge_changes").run();
    const parent = getKnowledgeNode(db, "parent")!;
    await service.save({
      id: "parent",
      kind: "wiki",
      title: "parent",
      markdown: '<claim id="fact" refs="source:input">The workshop begins Saturday.</claim>',
      expectedRevision: parent.revision,
      inputVersions: { "source:input": "v1" },
    });
    settings = { ...settings, knowledge: { ...settings.knowledge, discoveryBatchSize: 2 } };
    // Saving the parent synchronously invalidates children and journals those
    // invalidations before its own node_changed event. Each tick admits only two
    // journal entries, so first drain those bookkeeping events, without assuming
    // the parent change is at the head of the queue.
    for (let tick = 0; tick < 4; tick++) {
      expect(await engine.tick()).toMatchObject({ cascading: false });
      if (db.prepare("SELECT 1 FROM knowledge_work WHERE subject_id LIKE 'child-%'").get()) break;
    }
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM knowledge_work WHERE subject_id LIKE 'child-%'").get(),
    ).toEqual({ n: 2 });
    expect(
      db.prepare("SELECT 1 FROM knowledge_changes WHERE entity_id='parent'").get(),
    ).toBeDefined();
    await engine.tick();
    await engine.tick();
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM knowledge_work WHERE subject_id LIKE 'child-%'").get(),
    ).toEqual({ n: 5 });
    expect(
      db.prepare("SELECT 1 FROM knowledge_changes WHERE entity_id='parent'").get(),
    ).toBeUndefined();
  });

  it("queues the direct dependents of a deleted source for review and deletes nothing", async () => {
    source();
    await wiki("project");
    await wiki("digest", "wiki:project#claim:fact");
    db.prepare("DELETE FROM knowledge_changes").run();
    db.prepare("DELETE FROM documents WHERE id='input'").run();
    expect(
      recordKnowledgeSourceChange(db, { documentId: "input", contentHash: "", deleted: true }, now),
    ).toEqual({ changed: true, affectedNodeIds: ["project"] });
    for (let tick = 0; tick < 4; tick++) {
      await engine.tick();
      if (db.prepare("SELECT 1 FROM knowledge_work WHERE subject_id='project'").get()) break;
    }
    expect(
      db
        .prepare(
          "SELECT subject_kind,reason,input_revision FROM knowledge_work WHERE subject_id='project'",
        )
        .all(),
    ).toEqual([{ subject_kind: "node", reason: "change", input_revision: "2" }]);
    expect(db.prepare("SELECT 1 FROM knowledge_changes WHERE kind='source_deleted'").get()).toBe(
      undefined,
    );
    expect(getKnowledgeNode(db, "project")?.validity).toBe("stale");
    expect(getKnowledgeNode(db, "digest")?.validity).toBe("stale");
  });

  it("presents bounded source chunks without losing shared batch work", async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `chunk-${i}`);
    for (const id of ids) source(id);
    const refs = ids.map((id) => `source:${id}`);
    await service.save({
      id: "shared-chunks",
      kind: "wiki",
      title: "Workshop",
      markdown: `<claim id="fact" refs="${refs.join(" ")}">The workshop begins Friday.</claim>`,
      expectedRevision: 0,
      inputVersions: Object.fromEntries(refs.map((ref) => [ref, service.reference(ref).revision])),
    });
    await engine.tick();
    const batch = batchFor(ids[0]!);
    expect(new Set(ids.map((id) => batchFor(id).id))).toEqual(new Set([batch.id]));
    const first = await engine.next(batch.id, batch.runId);
    expect(first.items.filter((item) => item.source)).toHaveLength(8);
    const completed = new Set<string>();
    for (const item of first.items.filter((item) => item.source)) {
      await engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
      completed.add(item.id);
    }
    const next = await engine.next(batch.id, batch.runId);
    const remaining = next.items.filter((item) => item.source);
    expect(remaining).toHaveLength(2);
    for (const item of remaining) expect(completed.has(item.id)).toBe(false);
    expect(new Set([...completed, ...remaining.map((item) => item.id)])).toEqual(new Set(refs));
  });

  it("coalesces queued future evidence sharing a downstream page with urgent evidence", async () => {
    source("a");
    source("b");
    await wiki("shared", "source:a");
    const prior = getKnowledgeNode(db, "shared")!;
    await service.save({
      id: "shared",
      kind: "wiki",
      title: "shared",
      markdown: '<claim id="fact" refs="source:a source:b">The workshop begins Friday.</claim>',
      expectedRevision: prior.revision,
      inputVersions: { "source:a": "v1", "source:b": "v1" },
    });
    await engine.deps.writeGate["knowledge.enqueue"](
      {
        id: "future",
        subjectId: "b",
        subjectKind: "source",
        reason: "change",
        inputRevision: "v1",
        tier: "routine",
        dueAt: now + settings.knowledge.routineDelayMs,
      },
      now,
    );
    await engine.tick();
    expect(batchFor("a").id).toBe(batchFor("b").id);
  });

  it("reads the full original only for the discovery decision across preflight, delivery and completion", async () => {
    const content = "🌌\0" + "界".repeat(32_000);
    source("large", "long", content);
    await engine.tick();
    const batch = batchFor("large");
    const bytes: number[] = [];
    const { stop } = recordStatements(db, (row) => {
      const text = (row as { content?: unknown } | undefined)?.content;
      if (typeof text === "string") bytes.push(Buffer.byteLength(text));
    });
    const first = await engine.next(batch.id, batch.runId, { preflight: true });
    const second = await engine.next(batch.id, batch.runId);
    const item = second.items[0]!;
    await engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
    stop();
    expect(item.source).toEqual(first.items[0]?.source);
    expect(item.source).toMatchObject({
      content: content.slice(0, 1000),
      contentTruncated: true,
    });
    // Allow a 4 KiB projection for each 1,000-unit excerpt, even for multibyte text.
    expect(bytes.filter((n) => n > 4096)).toEqual([Buffer.byteLength(content)]);
    expect(bytes.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(
      Buffer.byteLength(content) + 2 * 4096,
    );
  });

  it("does not load the complete body to bypass a discovery gate during a scheduled review", async () => {
    const content = "🌌\0" + "界".repeat(128_000);
    source("storm", "r1", content);
    await engine.tick();
    const initial = batchFor("storm");
    const original = (await engine.next(initial.id, initial.runId)).items[0]!;
    await engine.completeSource(initial.id, initial.runId, original.id, original.inputFingerprint);
    expect((await engine.next(initial.id, initial.runId)).done).toBe(true);
    now += settings.knowledge.maxReviewIntervalMs + 1;
    enqueueKnowledgeWork(
      db,
      {
        id: "storm-review",
        subjectId: "storm",
        subjectKind: "source",
        inputRevision: "r1",
        reason: "review",
        tier: "routine",
        dueAt: now,
      },
      now,
    );
    await engine.tick();
    const batch = batchFor("storm");
    decisionStates = [];
    const bytes: number[] = [];
    const { stop } = recordStatements(db, (row) => {
      const text = (row as { content?: unknown } | undefined)?.content;
      if (typeof text === "string") bytes.push(Buffer.byteLength(text));
    });
    try {
      const planned = await engine.next(batch.id, batch.runId, { preflight: true });
      const item = (await engine.next(batch.id, batch.runId)).items.find(
        (i) => i.id === "source:storm",
      )!;
      expect(item.review).toBe(true);
      expect(item.source).toEqual(planned.items.find((i) => i.id === item.id)?.source);
      expect(item.source).toMatchObject({
        content: content.slice(0, 1000),
        contentTruncated: true,
      });
      await engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
    } finally {
      stop();
    }
    expect(decisionStates).toHaveLength(0);
    expect(bytes.filter((n) => n > 4096)).toEqual([]);
    expect(bytes.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(2 * 4096);
  });

  it("keeps the impact decision's original excerpt and dates without offer metadata", async () => {
    const content = "The workshop begins Friday.\0" + "🌌".repeat(16_000);
    source("input", "v1", content);
    await wiki();
    await engine.tick();
    const batch = batchFor("input");
    const item = (await engine.next(batch.id, batch.runId)).items.find((i) => i.source)!;
    const { contentTruncated, ...original } = item.source!;
    expect(contentTruncated).toBe(true);
    await engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
    decisionStates = [];
    await engine.next(batch.id, batch.runId);
    expect(decisionStates).toContainEqual(
      expect.objectContaining({
        changedInputs: [{ ...original, content: content.slice(0, 24_000) }],
      }),
    );
  });

  it("replaces a stale offered input version before allowing completion", async () => {
    source();
    await engine.tick();
    const batch = batchFor("input");
    const first = (await engine.next(batch.id, batch.runId, { preflight: true })).items[0]!;
    source("input", "v2", "The workshop begins Saturday.");
    await expect(
      engine.completeSource(batch.id, batch.runId, first.id, first.inputFingerprint),
    ).rejects.toThrow("inputs changed");
    const second = (await engine.next(batch.id, batch.runId)).items[0]!;
    expect(second.inputFingerprint).not.toBe(first.inputFingerprint);
    expect(second.source!.contentHash).toBe("v2");
    expect(second.source!.content).toBe("The workshop begins Saturday.");
    expect(second.source!.contentTruncated).toBe(false);
    await engine.completeSource(batch.id, batch.runId, second.id, second.inputFingerprint);
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    expect(
      db
        .prepare(
          "SELECT DISTINCT input_revision FROM knowledge_discovery_coverage WHERE subject_id='input'",
        )
        .all(),
    ).toEqual([{ input_revision: second.source!.sourceRevision }]);
  });

  it.each([0.1, 0.5, 0.9])(
    "judges complete long sources before offering paid work (score %s)",
    async (verdict) => {
      const content =
        "Fictional observatory instrument notes. ".repeat(1500) +
        "Final observation: lens replacement requested.";
      expect(content.length).toBeGreaterThan(50_000);
      source("long-complete", "v1", content);
      await engine.tick();
      score = verdict;
      decisionStates = [];
      const batch = batchFor("long-complete");
      const frontier = await engine.next(batch.id, batch.runId);
      expect(decisionStates).toContainEqual(
        expect.objectContaining({ source: expect.objectContaining({ content }) }),
      );
      if (verdict < 0.25) {
        expect(frontier.items).toEqual([]);
        expect(frontier.done).toBe(true);
        expect(
          db
            .prepare(
              "SELECT status FROM knowledge_discovery_coverage WHERE subject_id='long-complete' AND phase='interpretation'",
            )
            .get(),
        ).toEqual({ status: "gated" });
      } else expect(frontier.items[0]?.id).toBe("source:long-complete");
    },
  );

  it("admits over-budget sources with a durable explicit unpaid bypass", async () => {
    createKnowledgeDecisionTable(db);
    source("oversized", "v1", "界".repeat(50_000));
    await engine.tick();
    engine.deps.decisions.record = async (entry) =>
      recordKnowledgeDecision(db, { ...entry, id: "oversized-decision" }, now);
    const before = decisions;
    const batch = batchFor("oversized");
    const frontier = await engine.next(batch.id, batch.runId);
    expect(frontier.items[0]?.id).toBe("source:oversized");
    expect(decisions).toBe(before);
    const saved = db
      .prepare(
        "SELECT score,input_tokens,bypass_json FROM knowledge_decisions WHERE id='oversized-decision'",
      )
      .get() as { score: null; input_tokens: number; bypass_json: string };
    expect(saved.score).toBeNull();
    expect(saved.input_tokens).toBe(0);
    expect(JSON.parse(saved.bypass_json)).toMatchObject({
      reason: "request_budget_exceeded",
      budgetBytes: 131072,
    });
  });

  it("sends source discovery its complete evidence once without sibling bodies or opaque versions", async () => {
    createKnowledgeDecisionTable(db);
    source("focused", "opaque-v1", "Unique meaningful content to inspect.");
    source("sibling", "opaque-v2", "Unrelated sibling content.");
    await engine.tick();
    const record = vi.fn();
    engine.deps.decisions.record = record;
    const before = decisionStates.length;
    const batch = batchFor("focused");
    await engine.next(batch.id, batch.runId);
    const state = decisionStates
      .slice(before)
      .find((state) => (state as { source?: { title: string } }).source?.title === "focused");
    expect(state).toEqual({
      source: {
        title: "focused",
        content: "Unique meaningful content to inspect.",
        sourceCreatedAt: new Date(now).toISOString(),
        sourceUpdatedAt: new Date(now).toISOString(),
      },
    });
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: "discovery",
        runId: batch.runId,
        batchId: batch.id,
        nodeId: "source:focused",
        threshold: 0.25,
        payloadCapture: expect.objectContaining({ subjects: [{ kind: "source", id: "focused" }] }),
        payload: expect.objectContaining({
          requestJson: expect.any(String),
          responseJson: expect.any(String),
          error: null,
        }),
      }),
    );
    const serialized = JSON.stringify(state);
    expect(serialized.split("Unique meaningful content to inspect.")).toHaveLength(2);
    expect(serialized).not.toContain("Unrelated sibling content");
    expect(serialized).not.toContain("opaque-v1");
  });

  it.each(["oversize", "uncertain", "candidate", "saturated-candidates", "linked", "target"])(
    "offers %s sources instead of discarding their context",
    async (mode) => {
      source(
        "protected",
        "v1",
        mode === "oversize"
          ? "Routine status. ".repeat(10000) + "A new commitment follows."
          : "A potentially useful note.",
      );
      if (mode === "candidate")
        proposeKnowledgeCandidate(
          db,
          {
            id: "protected-candidate",
            identityKey: "protected-context",
            title: "Protected context",
            scope: "An unresolved synthesis decision",
            evidenceVersions: { protected: "v1" },
          },
          now,
        );
      if (mode === "saturated-candidates") {
        for (let i = 0; i < 129; i++)
          proposeKnowledgeCandidate(
            db,
            {
              id: `bounded-candidate-${i}`,
              identityKey: `bounded-${i}`,
              title: "Bounded context",
              scope: "A previous proposal",
              evidenceVersions: { protected: "v1" },
            },
            now,
          );
        db.exec("UPDATE knowledge_candidates SET status='dismissed'");
      }
      if (mode === "linked")
        await wiki("connected", "source:protected", "A potentially useful note.");
      if (mode === "target") {
        source("other");
        await wiki("selected", "source:other");
        db.prepare(
          "INSERT INTO knowledge_discovery_targets(source_id,source_revision,node_id,created_at) VALUES('protected','v1','selected',?)",
        ).run(now);
      }
      await engine.tick();
      score = mode === "uncertain" ? 0.5 : 0;
      const before = decisionStates.length;
      const batch = batchFor("protected");
      const view = await engine.next(batch.id, batch.runId);
      expect(view.items.some((item) => item.id === "source:protected")).toBe(true);
      expect(
        db.prepare("SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id='protected'").get(),
      ).toBeUndefined();
      const sourceJudgements = decisionStates
        .slice(before)
        .filter((state) => (state as { source?: { title: string } }).source?.title === "protected");
      expect(sourceJudgements).toHaveLength(mode === "uncertain" ? 1 : 0);
    },
  );

  it("rechecks connections atomically when a low-value judgement reaches the writer", async () => {
    source();
    await engine.tick();
    score = 0;
    const settle = writeGate["knowledge.settleFrontier"];
    vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementationOnce(async (input, at) => {
      proposeKnowledgeCandidate(
        db,
        {
          id: "racing-candidate",
          identityKey: "racing-context",
          title: "New context",
          scope: "A pending interpretation",
          evidenceVersions: { input: "v1" },
        },
        now,
      );
      return settle(input, at);
    });
    const batch = batchFor("input");
    await expect(engine.next(batch.id, batch.runId)).rejects.toMatchObject({
      code: "revision_conflict",
    });
    expect(
      db.prepare("SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id='input'").get(),
    ).toBeUndefined();
    expect((await engine.next(batch.id, batch.runId)).items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "source:input" })]),
    );
  });

  it("gates irrelevant discovery without creating false synthesis or losing coverage", async () => {
    source();
    await engine.tick();
    score = 0.1;
    const batch = batchFor("input");
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    expect(listKnowledgeFrontier(db, batch.id).map((row) => row.status)).toEqual(["skipped"]);
    expect(
      db.prepare("SELECT status FROM knowledge_discovery_coverage WHERE subject_id='input'").all(),
    ).toEqual([{ status: "gated" }, { status: "gated" }]);
    expect(db.prepare("SELECT 1 FROM knowledge_nodes WHERE kind='wiki'").get()).toBeUndefined();
    expect(
      db
        .prepare(
          "SELECT DISTINCT reconsider_at FROM knowledge_discovery_coverage WHERE subject_id='input'",
        )
        .all(),
    ).toEqual([{ reconsider_at: now + settings.knowledge.maxReviewIntervalMs }]);
    now += settings.knowledge.maxReviewIntervalMs + 1;
    await engine.tick();
    const revisit = batchFor("input");
    expect((await engine.next(revisit.id, revisit.runId)).items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "source:input", review: true })]),
    );
  });

  async function jointDiscovery(content?: string) {
    for (const id of ["cohort-a", "cohort-b"]) {
      source(id, "v1", content);
      recordKnowledgeCoverage(
        db,
        {
          subjectId: id,
          inputRevision: "v1",
          phase: "organization",
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          status: "considered",
        },
        now,
      );
    }
    db.exec("DELETE FROM knowledge_changes");
    await engine.tick();
    const batch = batchFor("cohort-a");
    expect(batchFor("cohort-b").id).toBe(batch.id);
    const view = await engine.next(batch.id, batch.runId);
    expect(view.organization?.sourceIds).toEqual(["cohort-a", "cohort-b"]);
    return { batch, view };
  }

  it("keeps the joint decision pending when a handoff uses another source's offered fingerprint", async () => {
    const { batch, view } = await jointDiscovery();
    const other = view.items.find((item) => item.id === "source:cohort-b")!;
    await expect(
      writeGate["knowledge.abandonBatch"](
        {
          batchId: batch.id,
          notBefore: now,
          discoveryHandoff: {
            sourceId: "cohort-a",
            runId: batch.runId,
            offeredFingerprint: other.inputFingerprint,
          },
        },
        now,
      ),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    expect(batchFor("cohort-a")).toEqual(batch);
    expect(
      db
        .prepare("SELECT status FROM knowledge_organization_cohorts WHERE batch_id=?")
        .get(batch.id),
    ).toEqual({ status: "pending" });
  });

  it("keeps the joint decision open across offers until every long original has been considered", async () => {
    settings = { ...settings, documentReadChars: 1_024 };
    const { batch, view } = await jointDiscovery("Colour charts. ".repeat(1_300));
    expect(view.items.map((item) => item.id)).toEqual(["source:cohort-a"]);
    const first = view.items[0]!;
    await engine.completeSource(batch.id, batch.runId, first.id, first.inputFingerprint);
    const middle = await engine.next(batch.id, batch.runId);
    expect(middle.items.map((item) => item.id)).toEqual(["source:cohort-b"]);
    expect(middle.organization).toMatchObject({
      id: view.organization!.id,
      sourceIds: ["cohort-a", "cohort-b"],
      readyToComplete: false,
    });
    const last = middle.items[0]!;
    await engine.completeSource(batch.id, batch.runId, last.id, last.inputFingerprint);
    const ready = await engine.next(batch.id, batch.runId);
    expect(ready.organization).toMatchObject({
      id: view.organization!.id,
      sourceIds: ["cohort-a", "cohort-b"],
      readyToComplete: true,
    });
  });

  it("jointly organizes considered disjoint sources and requires a versioned final disposition", async () => {
    const { batch, view } = await jointDiscovery();
    const completion = {
      id: view.organization!.id,
      batchId: batch.id,
      runId: batch.runId,
      inputFingerprint: view.organization!.inputFingerprint,
      outcome: "no_page" as const,
      reasonCode: "insufficient_shared_context" as const,
      retryAt: now + settings.knowledge.maxReviewIntervalMs,
    };
    await expect(
      directKnowledgeGate(db)["knowledge.completeOrganization"](completion, now),
    ).rejects.toMatchObject({ code: "claim_invalid" });
    for (const item of view.items)
      await engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
    const ready = await engine.next(batch.id, batch.runId);
    expect(ready).toMatchObject({ done: false, organization: { readyToComplete: true } });
    await directKnowledgeGate(db)["knowledge.completeOrganization"](completion, now);
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_dependencies").get()).toEqual({ n: 0 });
    now += settings.knowledge.routineDelayMs;
    await engine.tick();
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_organization_cohorts").get()).toEqual({
      n: 1,
    });
  });

  it("advances initial joint review backlog before the routine repeat delay", async () => {
    for (let i = 0; i < 10; i++) {
      const id = `joint-backlog-${i}`;
      source(id);
      recordKnowledgeCoverage(
        db,
        {
          subjectId: id,
          inputRevision: "v1",
          phase: "organization",
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          status: "considered",
        },
        now,
      );
    }
    db.exec("DELETE FROM knowledge_changes");
    const startedAt = now;
    for (const [index, expectedSize] of [8, 2].entries()) {
      await engine.tick();
      const batch = batchFor(`joint-backlog-${index * 8}`);
      let view = await engine.next(batch.id, batch.runId);
      expect(view.organization?.sourceIds).toHaveLength(expectedSize);
      for (const item of view.items)
        await engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
      view = await engine.next(batch.id, batch.runId);
      expect(view.organization?.readyToComplete).toBe(true);
      await directKnowledgeGate(db)["knowledge.completeOrganization"](
        {
          id: view.organization!.id,
          batchId: batch.id,
          runId: batch.runId,
          inputFingerprint: view.organization!.inputFingerprint,
          outcome: "no_page",
          reasonCode: "insufficient_shared_context",
          retryAt: now + settings.knowledge.maxReviewIntervalMs,
        },
        now,
      );
      expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
      now += 60000;
    }
    expect(now - startedAt).toBeLessThan(settings.knowledge.routineDelayMs);
    await engine.tick();
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_organization_cohorts").get()).toEqual({
      n: 2,
    });
  });

  it("interrupts a joint organization snapshot when its evidence changes without completing coverage", async () => {
    for (const id of ["cohort-a", "cohort-b"]) {
      source(id);
      recordKnowledgeCoverage(
        db,
        {
          subjectId: id,
          inputRevision: "v1",
          phase: "organization",
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          status: "considered",
        },
        now,
      );
    }
    db.exec("DELETE FROM knowledge_changes");
    await engine.tick();
    const batch = batchFor("cohort-a");
    await engine.next(batch.id, batch.runId);
    source("cohort-a", "v2", "A changed fixture note.");
    expect(await engine.next(batch.id, batch.runId)).toMatchObject({
      done: true,
      interrupted: true,
    });
    expect(
      db.prepare("SELECT status,outcome_json AS outcome FROM knowledge_organization_cohorts").get(),
    ).toMatchObject({ status: "abandoned", outcome: null });
  });

  it("does not silently finish a pending organization run after privacy cleanup erases its cohort", async () => {
    for (const id of ["cohort-a", "cohort-b"]) {
      source(id);
      recordKnowledgeCoverage(
        db,
        {
          subjectId: id,
          inputRevision: "v1",
          phase: "organization",
          policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
          status: "considered",
        },
        now,
      );
    }
    db.exec("DELETE FROM knowledge_changes");
    await engine.tick();
    const batch = batchFor("cohort-a");
    const offered = await engine.next(batch.id, batch.runId);
    for (const item of offered.items)
      await engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
    const cascade = engine.deps.writeGate["knowledge.advanceCascade"];
    vi.spyOn(engine.deps.writeGate, "knowledge.advanceCascade").mockImplementationOnce(
      async (...args) => {
        const result = await cascade(...args);
        // Privacy cleanup can run after the frontier's initial snapshot check.
        db.prepare("DELETE FROM knowledge_organization_cohorts WHERE batch_id=?").run(batch.id);
        return result;
      },
    );
    expect(await engine.next(batch.id, batch.runId)).toMatchObject({
      done: true,
      interrupted: true,
    });
    expect(db.prepare("SELECT status FROM knowledge_batches WHERE id=?").get(batch.id)).toEqual({
      status: "abandoned",
    });
  });

  describe("root changes while a review waits for a worker", () => {
    function page(id: string, revision = 0, kind: "wiki" | "root" = "wiki") {
      return saveKnowledgeNode(
        db,
        {
          id,
          kind,
          title: id,
          markdown: `Workshop plan ${revision + 1}.`,
          expectedRevision: revision,
          inputVersions: {},
        },
        now,
      );
    }
    it.each([
      "source removed",
      "record removed",
      "other stream",
      "ancestor removed",
      "source excluded",
    ] as const)(
      "omits passages still on disk when the parent is out of scope (%s)",
      async (step) => {
        source();
        await wiki();
        await wiki("digest", "wiki:project#claim:fact");
        page("still-readable");
        if (step === "source removed" || step === "record removed" || step === "other stream")
          withdrawInput(step);
        if (step === "source excluded") settings = { ...settings, excludedSources: ["fictional"] };
        if (step === "ancestor removed")
          db.prepare(
            "INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES('project',?)",
          ).run(now);
        const view = rootInputs(db, 8, true, settings.excludedSources);
        expect(view.map((node) => node.id).sort()).toEqual(
          step === "other stream" ? ["digest", "project", "still-readable"] : ["still-readable"],
        );
        expect(view.every((hint) => !hint.orientationIncomplete)).toBe(true);
      },
    );
    it("splits a burst across current pages and active tasks before importance fills the rest", () => {
      history(48, "older material");
      page("new-topic");
      history(20, "new tasks", "loop");
      db.prepare(
        `INSERT INTO knowledge_changes(kind,entity_id,revision,at)
        SELECT 'node_changed',id,'1',? FROM knowledge_nodes WHERE kind='loop'`,
      ).run(now);
      const { statements, stop } = recordStatements(db);
      const view = rootInputs(db, 16, true, []);
      stop();
      expect(view[0]).toMatchObject({ id: "new-topic", recentChange: true });
      expect(view).toHaveLength(16);
      expect(view.filter((n) => n.kind === "loop").length).toBeGreaterThan(0);
      const plan = [...statements]
        .filter(([s]) => s.includes("INDEXED BY knowledge_root_importance"))
        .flatMap(([s, params]) => queryPlan(db, s, params));
      expect(
        plan.some((s) => s.includes("SEARCH") && s.includes("knowledge_root_importance")),
      ).toBe(true);
      expect(plan.some((s) => s.includes("TEMP B-TREE") || s.startsWith("SCAN "))).toBe(false);
    });
    it("keeps the most recent distinct publications across upgrade, repeated changes and erasure", () => {
      db.exec("DROP TRIGGER knowledge_root_track; DROP TABLE knowledge_root_changes");
      history(85, "background");
      db.prepare(
        `INSERT INTO knowledge_changes(kind,entity_id,revision,at)
        SELECT 'node_changed',id,'1',? FROM knowledge_nodes WHERE kind='wiki' ORDER BY rowid`,
      ).run(now);
      for (let i = 0; i < 80; i++)
        db.prepare(
          "INSERT INTO knowledge_changes(kind,entity_id,revision,at) VALUES('node_changed','wiki-active-0','1',?)",
        ).run(now);
      createRootChangeIndex(db);
      const recent = () =>
        db
          .prepare<[], { id: string }>(
            "SELECT node_id AS id FROM knowledge_root_changes ORDER BY seq DESC",
          )
          .all()
          .map((r) => r.id);
      const before = recent();
      expect(before).toHaveLength(64);
      expect(before.slice(0, 2)).toEqual(["wiki-active-0", "wiki-active-84"]);
      createRootChangeIndex(db);
      expect(recent()).toEqual(before);
      db.exec("DELETE FROM knowledge_changes");
      for (let i = 0; i < 90; i++) page("tower-" + i);
      page("tower-12", 1);
      expect(recent()).toHaveLength(64);
      expect(recent().slice(0, 2)).toEqual(["tower-12", "tower-89"]);
      db.exec("DELETE FROM knowledge_nodes WHERE id='wiki-active-0' OR id='tower-12'");
      expect(recent()).toHaveLength(63);
      expect(recent()).not.toContain("tower-12");
    });
    it("keeps one fresh directory pointer ahead of a long list of historic titles", async () => {
      const batch = await waiting();
      const item = (await engine.next(batch.id, batch.runId)).items[0]!;
      const compact = fitKnowledgeFrontierItem(
        {
          ...item,
          node: { ...item.node!, markdown: "A".repeat(10000) },
          recoverableNavigation: {
            candidates: Array.from({ length: 32 }, (_, i) => ({
              id: "past-" + i,
              title: "x".repeat(200),
              revision: 1,
            })),
            incomplete: false,
          },
        },
        4096,
        true,
      )!;
      expect(compact.orientation?.map((n) => n.id)).toEqual(["kiln"]);
      expect(compact.recoverableNavigation?.incomplete).toBe(true);
      expect(JSON.stringify(compact).length).toBeLessThanOrEqual(4096);
    });
    it("discards a low relevance verdict when a page was published during the decision", async () => {
      page("overview", 0, "root");
      page("kiln");
      await engine.tick();
      now += settings.knowledge.routineDelayMs;
      await engine.tick();
      const batch = batchFor("overview");
      const judge = engine.deps.decisions.getDecision!()!;
      const decide = judge.decide.bind(judge);
      score = 0;
      const observed = vi.spyOn(judge, "decide").mockImplementationOnce(async (...args) => {
        const staleVerdict = await decide(...args);
        page("published");
        score = 1;
        return staleVerdict;
      });
      const first = await engine.next(batch.id, batch.runId);
      const view = first.continuation ? await engine.next(batch.id, batch.runId) : first;
      expect(observed).toHaveBeenCalled();
      expect(view.items[0]?.inputVersions).toMatchObject({ "orientation:published": 1 });
    });

    it("recovers prior navigation using today's scope even between a filter change and a page repair", async () => {
      const sample = (revision: number, body: string) =>
        saveKnowledgeNode(
          db,
          {
            id: "overview",
            kind: "root",
            title: "Context",
            markdown: body,
            expectedRevision: revision,
            inputVersions: {},
          },
          now,
        );
      source();
      await wiki();
      sample(0, "Old context. [A guide](wiki:project)");
      sample(1, "Now without links.");
      const recover = (denied: string[]) =>
        recoverRootNavigation(db, "overview", 8, rootHintScope(db, true, denied));
      expect(recover([])?.candidates.map((x) => x.id)).toEqual(["project"]);
      expect(recover(["fictional"])).toBeUndefined();
      db.exec(
        "CREATE TABLE removed_sources(id TEXT PRIMARY KEY); INSERT INTO removed_sources VALUES('fictional')",
      );
      expect(recover([])).toBeUndefined();
    });
    it("clips title and body between full characters, including the last short pointer", async () => {
      const batch = await waiting();
      const longTitle = "p".repeat(119) + "🌾" + "w".repeat(78) + "🍃";
      const longBody = "a".repeat(159) + "🌱" + "b".repeat(1038) + "🍃";
      db.prepare("UPDATE knowledge_nodes SET title=?, plain_text=? WHERE id='kiln'").run(
        longTitle,
        longBody,
      );
      const item = (await engine.next(batch.id, batch.runId)).items[0]!;
      const compact = fitKnowledgeFrontierItem(
        { ...item, node: { ...item.node!, markdown: "A".repeat(10000) } },
        4096,
        true,
      )!;
      for (const x of [item, compact]) {
        expect(x.orientation![0]!.contentTruncated).toBe(true);
        expect(JSON.stringify(x.orientation)).not.toMatch(/\\ud[89ab][a-f0-9]{2}/iu);
      }
    });
    it("checks the byte budget before inspecting an original's later fields", async () => {
      source();
      await wiki();
      page("still-read");
      db.exec("ALTER TABLE documents ADD COLUMN metadata TEXT DEFAULT '{}'");
      db.prepare("UPDATE documents SET content=?,metadata='invalid' WHERE id='input'").run(
        "f".repeat(2 * 1024 * 1024),
      );
      expect(rootInputs(db, 16, true, [])).toMatchObject([
        { id: "still-read", orientationIncomplete: true },
      ]);
    });
    it("marks a partial summary even if only the cost limit prevented a complete view", () => {
      history(128, "some text");
      const hints = rootInputs(db, 256, true, []);
      expect(hints).toHaveLength(64);
      expect(hints.every((n) => n.orientationIncomplete)).toBe(true);
    });
    async function waiting() {
      page("kiln");
      await engine.tick();
      const root = db
        .prepare<[], { id: string }>("SELECT id FROM knowledge_nodes WHERE kind='root'")
        .get()!;
      const batch = batchFor(root.id);
      expect(listKnowledgeFrontier(db, batch.id)[0]?.inputVersions).toMatchObject({
        "orientation:kiln": 1,
      });
      return { ...batch, root: root.id };
    }
    const queued = () =>
      db
        .prepare("SELECT tier,due_at FROM knowledge_work WHERE status='pending' AND reason='root'")
        .all();
    it.each(["publication", "edit", "erasure"] as const)(
      "refreshes both pointers and versions across the offer write (%s)",
      async (step) => {
        const batch = await waiting();
        const offer = writeGate["knowledge.frontierOutcome"];
        vi.spyOn(writeGate, "knowledge.frontierOutcome").mockImplementationOnce(async (...args) => {
          const output = await offer(...args);
          if (step === "publication") page("stage");
          if (step === "edit") page("kiln", 1);
          if (step === "erasure")
            db.prepare("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES('kiln',?)").run(
              now,
            );
          return output;
        });
        const view = await engine.next(batch.id, batch.runId);
        const input = view.items[0]!;
        if (step === "erasure") {
          expect(JSON.stringify(view)).not.toContain("kiln");
          return;
        }
        const ids = input.orientation!.map((row) => row.id);
        const expected =
          step === "edit"
            ? { "orientation:kiln": 2 }
            : { "orientation:kiln": 1, "orientation:stage": 1 };
        expect(input.inputVersions).toMatchObject(expected);
        expect(ids).toHaveLength(Object.keys(expected).length);
        for (const row of input.orientation!)
          expect(input.inputVersions["orientation:" + row.id]).toBe(row.meaningRevision);
      },
    );

    it("lets one current low-ranked item through the smallest frontier and hides a task-linked observation", async () => {
      const batch = await waiting();
      settings.knowledge.maxFrontierNodes = 1;
      settings.knowledge.maxFrontierChars = 4096;
      history(48, "Old material");
      page("stage");
      const id = "notice-stage";
      const item = createOpenLoop(
        db,
        {
          id: "hidden-job",
          createdByRun: "fixture",
          title: "Task only",
          confidence: 1,
          importance: 1,
        },
        now,
      );
      createObservation(
        db,
        {
          id,
          createdByRun: "fixture",
          summary: "An observation attached to a task.",
          citations: [],
        },
        now,
      );
      db.prepare(
        "INSERT OR IGNORE INTO observation_related_loops(observation_id,loop_id) VALUES(?,?)",
      ).run(id, item.id);
      convertKnowledgeOwner(db, "observation", id, now);
      setLabFlag(db, "tasks", false);
      const first = await engine.next(batch.id, batch.runId);
      const view = first.continuation ? await engine.next(batch.id, batch.runId) : first;
      expect(view.items[0]?.orientation?.map((row) => row.id)).toEqual(["stage"]);
      expect(JSON.stringify(view).length).toBeLessThanOrEqual(4096);
    });

    function history(
      count: number,
      body: string,
      kind: "wiki" | "loop" = "wiki",
      state = "active",
    ) {
      const add =
        db.prepare(`INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
      VALUES(?,?,'Old plan',?,?,1,1,'historical','current',json_object('importance',0.95,'activity',?), '{}',?,?)`);
      for (let i = 0; i < count; i++)
        add.run([kind, state, i].join("-"), kind, body, body, state, now - 1, now);
    }

    it.each(["long pages", "disabled tasks", "archived pages", "ordinary pages"] as const)(
      "carries a publication and a later correction to the first review past %s",
      async (crowd) => {
        const batch = await waiting();
        if (crowd === "disabled tasks") setLabFlag(db, "tasks", false);
        history(
          48,
          crowd === "long pages" ? "Useful older material. ".repeat(100) : "Older material.",
          crowd === "disabled tasks" ? "loop" : "wiki",
          crowd === "archived pages" ? "historical" : "active",
        );
        page("workbench");
        page("kiln", 1);
        await engine.tick();
        expect(queued()).toEqual([]);
        expect(claimDueCognitionRuns(db, { now, limit: 1 })[0]?.id).toBe(batch.runId);
        const before = decisions;
        score = 0;
        const view = await engine.next(batch.id, batch.runId, { preflight: true });
        const item = view.items[0]!;
        expect(item).toMatchObject({ id: batch.root, maintenanceGoal: "root_orientation" });
        expect(item.orientation).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: "workbench", meaningRevision: 1 }),
            expect.objectContaining({
              id: "kiln",
              meaningRevision: 2,
              plainText: "Workshop plan 2.",
            }),
          ]),
        );
        expect(item.inputVersions).toMatchObject({
          "orientation:workbench": 1,
          "orientation:kiln": 2,
        });
        expect(JSON.stringify(view).length).toBeLessThanOrEqual(
          settings.knowledge.maxFrontierChars,
        );
        expect(item.orientation!.length).toBeLessThanOrEqual(settings.knowledge.maxFrontierNodes);
        if (crowd === "archived pages" || crowd === "disabled tasks")
          expect(item.orientation).toHaveLength(2);
        expect(decisions).toBe(before);
      },
    );
    it("keeps complete current handles even when the root needs a separate editing read", async () => {
      const batch = await waiting();
      page("workbench");
      page("kiln", 1);
      await engine.tick();
      const item = (await engine.next(batch.id, batch.runId)).items[0]!;
      const compact = fitKnowledgeFrontierItem(
        { ...item, node: { ...item.node!, markdown: "A".repeat(10000) } },
        4096,
        true,
      )!;
      expect(compact.inputVersionsOmitted).toBe(true);
      expect(compact.orientation?.map((n) => n.id).sort()).toEqual(["kiln", "workbench"]);
      expect(compact.fetchRequired?.kind).toBe("root");
      expect(JSON.stringify(compact).length).toBeLessThanOrEqual(4096);
    });

    it("drops withdrawn, denied, and erased changes before showing the revised orientation", async () => {
      const batch = await waiting();
      for (const id of ["erased", "withdrawn", "still-visible"]) page(id);
      db.prepare(
        "UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}' WHERE id='withdrawn'",
      ).run();
      db.prepare("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES('erased',?)").run(
        now,
      );
      const view = await engine.next(batch.id, batch.runId);
      expect(view.items[0]!.orientation?.map((n) => n.id).sort()).toEqual([
        "kiln",
        "still-visible",
      ]);
      expect(JSON.stringify(view)).not.toMatch(/erased|withdrawn/u);
    });

    it("refreshes the pending orientation with later publications and edits in one review", async () => {
      const batch = await waiting();
      now += 1000;
      page("kiln", 1);
      page("studio");
      const { statements, stop } = recordStatements(db);
      await engine.tick();
      stop();
      expect(queued()).toEqual([]);
      expect(claimDueCognitionRuns(db, { now, limit: 1 })[0]?.id).toBe(batch.runId);
      const view = await engine.next(batch.id, batch.runId, { preflight: true });
      expect(view.items).toHaveLength(1);
      const item = view.items[0]!;
      expect(item.inputVersions).toMatchObject({
        "orientation:kiln": 2,
        "orientation:studio": 1,
      });
      await engine.saveNode(batch.id, batch.runId, batch.root, item.inputFingerprint, {
        id: batch.root,
        kind: "root",
        title: "Workshop",
        markdown:
          '<claim id="index" refs="">See [Kiln](wiki:kiln) and [Studio](wiki:studio).</claim>',
        expectedRevision: item.node!.revision,
        inputVersions: {},
      });
      expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
      await engine.tick();
      expect(db.prepare("SELECT status FROM knowledge_work WHERE reason='root'").all()).toEqual([
        { status: "completed" },
      ]);
      const plans = [...statements]
        .filter(([sql]) => sql.includes("w.status='batched' AND w.reason='root'"))
        .flatMap(([sql, params]) => queryPlan(db, sql, params));
      expect(plans).toContainEqual(
        expect.stringMatching(/SEARCH .*knowledge_work_pending_group .*status=.*reason=/),
      );
      expect(plans.some((plan) => plan.startsWith("SCAN "))).toBe(false);
    });

    it("still reviews the root when a newly coalesced task leaves scope during refresh", async () => {
      const root = "overview";
      const overview = {
        id: root,
        kind: "root" as const,
        title: "Workshop",
        markdown: '<claim id="index" refs="">Workshop overview.</claim>',
        inputVersions: {},
      };
      saveKnowledgeNode(db, { ...overview, expectedRevision: 0 }, now);
      page("kiln");
      await engine.tick();
      now += settings.knowledge.soonDelayMs;
      await engine.tick();
      const batch = batchFor(root);
      const original = listKnowledgeFrontier(db, batch.id)[0]!;
      expect(original.inputVersions).toMatchObject({ "orientation:kiln": 1 });

      const loop = createOpenLoop(
        db,
        {
          id: "glaze",
          createdByRun: "fixture",
          title: "Prepare glaze samples",
          confidence: 0.9,
          importance: 0.5,
        },
        now,
      );
      convertKnowledgeOwner(db, "loop", loop.id, now);
      await engine.tick();
      expect(queued()).toEqual([]);
      expect(claimDueCognitionRuns(db, { now, limit: 1 })[0]?.id).toBe(batch.runId);
      const settle = writeGate["knowledge.settleFrontier"];
      vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementationOnce(async (input, at) => {
        expect(input.append[0]?.inputVersions).toMatchObject({ "orientation:glaze": 1 });
        const result = await settle(input, at);
        // The first input was superseded before it was offered. Hiding the
        // task restores its exact fingerprint without another node write.
        setLabFlag(db, "tasks", false);
        return result;
      });
      const view = await engine.next(batch.id, batch.runId, { preflight: true });
      expect(view.done).toBe(false);
      expect(view.items).toMatchObject([
        { id: root, inputFingerprint: original.inputFingerprint, pendingClaimIds: ["index"] },
      ]);
      expect(view.items[0]!.orientation?.map((node) => node.id)).toEqual(["kiln"]);
      const saved = await engine.saveNode(
        batch.id,
        batch.runId,
        root,
        original.inputFingerprint,
        { ...overview, expectedRevision: view.items[0]!.node!.revision },
        ["index"],
      );
      expect(saved.meaningChanged).toBe(false);
      // Replaying a genuinely reviewed input must not revive it.
      await writeGate["knowledge.appendFrontier"](batch.id, [original]);
      expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    });

    it("coalesces routine orientation without discarding a new publication's higher priority", async () => {
      page("overview", 0, "root");
      page("kiln");
      db.exec("DELETE FROM knowledge_changes");
      page("kiln", 1);
      await engine.tick();
      now += settings.knowledge.routineDelayMs;
      await engine.tick();
      expect(batchFor("overview")).toBeDefined();
      page("kiln", 2);
      await engine.tick();
      expect(queued()).toEqual([]);
      page("studio");
      await engine.tick();
      expect(queued()).toEqual([{ tier: "soon", due_at: now + settings.knowledge.soonDelayMs }]);
    });

    it("keeps an independent publication wake if the root itself changed", async () => {
      const batch = await waiting();
      page(batch.root, 1, "root");
      page("studio");
      await engine.tick();
      expect(queued()).toEqual([{ tier: "soon", due_at: now + settings.knowledge.soonDelayMs }]);
    });

    it.each(["claimed", "refunded", "offered", "retry", "delayed"])(
      "keeps a successor when the original review cannot safely cover it (%s)",
      async (state) => {
        const batch = await waiting();
        if (state === "claimed" || state === "refunded") {
          expect(claimDueCognitionRuns(db, { now, limit: 1 })[0]?.id).toBe(batch.runId);
          if (state === "refunded")
            db.prepare("UPDATE cognition_runs SET attempts=0 WHERE id=?").run(batch.runId);
        } else if (state === "offered") {
          await engine.next(batch.id, batch.runId);
        } else if (state === "retry") {
          db.prepare("UPDATE knowledge_work SET failures=1 WHERE batch_id=?").run(batch.id);
        } else {
          db.prepare("UPDATE cognition_runs SET next_attempt_at=? WHERE id=?").run(
            now + 60_000,
            batch.runId,
          );
        }
        page("studio");
        await engine.tick();
        expect(queued()).toEqual([{ tier: "immediate", due_at: now }]);
      },
    );

    it.each(["unclaimed", "failed after offer"])(
      "recovers a combined review abandoned during acknowledgment (%s)",
      async (state) => {
        const batch = await waiting();
        page("studio");
        const expected = { "orientation:kiln": 1, "orientation:studio": 1 };
        const ack = writeGate["knowledge.ackChanges"];
        vi.spyOn(writeGate, "knowledge.ackChanges").mockImplementationOnce(async (seq) => {
          expect(queued()).toEqual([]);
          if (state === "failed after offer") {
            expect(claimDueCognitionRuns(db, { now, limit: 1 })[0]?.id).toBe(batch.runId);
            const offer = await engine.next(batch.id, batch.runId, { preflight: true });
            expect(offer.items[0]?.inputVersions).toMatchObject(expected);
          }
          await writeGate["knowledge.abandonBatch"](
            {
              batchId: batch.id,
              notBefore: now + 1000,
              failure: { backoffMs: 2000, backoffCapMs: 2000, maxFailedAttempts: 1 },
            },
            now,
          );
          await ack(seq);
        });
        await engine.tick();
        now += state === "unclaimed" ? 1000 : 2000;
        expect(queued()).toEqual([{ tier: "immediate", due_at: now }]);
        await engine.tick();
        const next = batchFor(batch.root);
        expect(next.id).not.toBe(batch.id);
        const view = await engine.next(next.id, next.runId);
        expect(view.items[0]?.inputVersions).toMatchObject(expected);
      },
    );
  });

  it("coalesces newly published wiki orientation at the configured soon tier", async () => {
    settings.knowledge.soonDelayMs = 120000;
    const savePage = (id: string, kind: "root" | "wiki", revision = 0) =>
      saveKnowledgeNode(
        db,
        {
          id,
          kind,
          title: id,
          markdown: `Planning context revision ${revision + 1}.`,
          expectedRevision: revision,
          inputVersions: {},
        },
        now,
      );
    savePage("overview", "root");
    savePage("project", "wiki");
    // Intake must recognize publication even if another edit already landed.
    savePage("project", "wiki", 1);
    const publishedAt = now;
    await engine.tick();
    const pending = () =>
      db
        .prepare(
          "SELECT tier,due_at FROM knowledge_work WHERE subject_id='overview' AND reason='root' AND status='pending'",
        )
        .all();
    expect(pending()).toEqual([{ tier: "soon", due_at: publishedAt + 120000 }]);
    now += 1000;
    savePage("another-project", "wiki");
    await engine.tick();
    expect(pending()).toEqual([{ tier: "soon", due_at: publishedAt + 120000 }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge_batches").get()).toEqual({ n: 0 });
  });

  it("ordinary wiki edits retain routine root orientation scheduling", async () => {
    saveKnowledgeNode(
      db,
      {
        id: "overview",
        kind: "root",
        title: "Overview",
        markdown: "Earlier context.",
        expectedRevision: 0,
        inputVersions: {},
      },
      now,
    );
    saveKnowledgeNode(
      db,
      {
        id: "project",
        kind: "wiki",
        title: "Project",
        markdown: "Earlier planning context.",
        expectedRevision: 0,
        inputVersions: {},
      },
      now,
    );
    await engine.tick();
    // Settle the already-enqueued publication obligation before a later edit.
    db.exec("UPDATE knowledge_work SET status='completed' WHERE subject_id='overview'");
    saveKnowledgeNode(
      db,
      {
        id: "project",
        kind: "wiki",
        title: "Project",
        markdown: "Revised planning context.",
        expectedRevision: 1,
        inputVersions: {},
      },
      now,
    );
    await engine.tick();
    expect(
      db
        .prepare(
          "SELECT tier,due_at FROM knowledge_work WHERE subject_id='overview' AND reason='root' AND status='pending'",
        )
        .all(),
    ).toEqual([{ tier: "routine", due_at: now + settings.knowledge.routineDelayMs }]);
  });

  it("fails open when root orientation has truncated prose", async () => {
    saveKnowledgeNode(
      db,
      {
        id: "root-existing",
        kind: "root",
        title: "Current context",
        markdown: "Earlier context.",
        expectedRevision: 0,
        inputVersions: {},
      },
      now,
    );
    source();
    await wiki("long-context", "source:input", "A fictional contextual sentence. ".repeat(80));
    await engine.tick();
    now += settings.knowledge.routineDelayMs;
    await engine.tick();
    const batch = batchFor("root-existing");
    score = 0;
    const before = decisions;
    const view = await engine.next(batch.id, batch.runId);
    expect(view.items[0]).toMatchObject({
      node: { kind: "root" },
      maintenanceGoal: "root_orientation",
      review: false,
    });
    expect(decisions).toBe(before);
  });

  it("supplies readable synthesis context to a populated root impact decision", async () => {
    createKnowledgeDecisionTable(db);
    saveKnowledgeNode(
      db,
      {
        id: "root-existing",
        kind: "root",
        title: "Current context",
        markdown: "Earlier context.",
        expectedRevision: 0,
        inputVersions: {},
      },
      now,
    );
    source();
    await wiki();
    await engine.tick();
    now += settings.knowledge.routineDelayMs;
    await engine.tick();
    const batch = batchFor("root-existing");
    const record = vi.fn();
    engine.deps.decisions.record = record;
    await engine.next(batch.id, batch.runId);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: "impact",
        runId: batch.runId,
        batchId: batch.id,
        nodeId: "root-existing",
        threshold: 0.25,
        payloadCapture: expect.objectContaining({
          subjects: expect.arrayContaining([
            { kind: "node", id: "root-existing" },
            { kind: "node", id: "project" },
            { kind: "source", id: "input" },
          ]),
        }),
        payload: expect.objectContaining({
          requestJson: expect.any(String),
          responseJson: expect.any(String),
          error: null,
        }),
      }),
    );
    expect(decisionStates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          node: expect.objectContaining({ kind: "root" }),
          orientation: expect.arrayContaining([
            expect.objectContaining({ id: "project", plainText: "The workshop begins Friday." }),
          ]),
        }),
      ]),
    );
  });

  // Scored 0.4, between the two cuts: only the purpose whose own cut is 0.6 settles unread.
  it.each([
    { discovery: 0.6, impact: 0.1, settled: "source" },
    { discovery: 0.1, impact: 0.6, settled: "page" },
  ] as const)(
    "settles a source below a configured discovery cut and a page change below a configured impact cut (discovery $discovery, impact $impact)",
    async ({ discovery, impact, settled }) => {
      saveKnowledgeNode(
        db,
        {
          id: "root-existing",
          kind: "root",
          title: "Current context",
          markdown: "Earlier context.",
          expectedRevision: 0,
          inputVersions: {},
        },
        now,
      );
      source();
      await wiki();
      await engine.tick();
      now += settings.knowledge.routineDelayMs;
      source("notice", "v1", "Parcel update: out for delivery.");
      await engine.tick();
      const record = vi.fn();
      engine.deps.decisions.record = record;
      const ledger = (purpose: string) =>
        record.mock.calls
          .map(
            ([entry]) =>
              entry as { purpose: string; nodeId: string; score: number; threshold: number },
          )
          .filter((entry) => entry.purpose === purpose)
          .map((entry) => [entry.nodeId, entry.score, entry.threshold]);
      const sourceBatch = batchFor("notice");
      const pageBatch = batchFor("root-existing");
      const offered = async (batch: { id: string; runId: string }) =>
        (await engine.next(batch.id, batch.runId)).items.map((item) => item.id);
      const status = (batchId: string, nodeId: string) =>
        listKnowledgeFrontier(db, batchId).find((row) => row.nodeId === nodeId)?.status;
      settings = resolveBrainSettings({
        bootstrap: { enabled: false },
        thresholds: { discovery, impact },
      });
      score = 0.4;

      const sources = await offered(sourceBatch);
      expect(sources.includes("source:notice")).toBe(settled !== "source");
      expect(status(sourceBatch.id, "source:notice") === "skipped").toBe(settled === "source");
      expect(
        db
          .prepare(
            "SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id='notice' AND status='gated'",
          )
          .get() !== undefined,
      ).toBe(settled === "source");
      expect(ledger("discovery")).toEqual([["source:notice", 0.4, discovery]]);

      const pages = await offered(pageBatch);
      expect(pages.includes("root-existing")).toBe(settled !== "page");
      expect(status(pageBatch.id, "root-existing") === "skipped").toBe(settled === "page");
      expect(ledger("impact")).toEqual([["root-existing", 0.4, impact]]);
    },
  );

  it("keeps the root in a separate run and offers bounded orientation", async () => {
    source();
    await wiki();
    await engine.tick();
    const root = db
      .prepare<[], { id: string }>("SELECT id FROM knowledge_nodes WHERE kind='root'")
      .get()!;
    const batch = batchFor(root.id);
    expect(batch.id).not.toBe(batchFor("input").id);
    // Initial orientation is deliberate work, even with a low impact verdict.
    score = 0;
    const before = decisions;
    const view = await engine.next(batch.id, batch.runId);
    expect(decisions).toBe(before);
    expect(
      JSON.parse(
        db
          .prepare<[string], { payload_json: string }>(
            "SELECT payload_json FROM cognition_runs WHERE id=?",
          )
          .get(batch.runId)!.payload_json,
      ),
    ).toMatchObject({ schedulingClass: "initial-root" });
    // Existing pending batches from before the scheduling class are upgraded.
    db.prepare(
      "UPDATE cognition_runs SET payload_json=json_remove(payload_json,'$.schedulingClass') WHERE id=?",
    ).run(batch.runId);
    await directKnowledgeGate(db)["knowledge.classifyInitialRootBatches"](root.id);
    expect(
      JSON.parse(
        db
          .prepare<[string], { payload_json: string }>(
            "SELECT payload_json FROM cognition_runs WHERE id=?",
          )
          .get(batch.runId)!.payload_json,
      ),
    ).toMatchObject({ schedulingClass: "initial-root" });
    expect(view.items[0]!.maintenanceGoal).toBe("root_orientation");
    expect(view.items[0]!.orientation?.map((node) => node.id)).toContain("project");
    expect(view.items[0]!.node!.markdown).toBe("");
    expect(view.items[0]!.node).not.toHaveProperty("plainText");
    const compact = fitKnowledgeFrontierItem(
      {
        ...view.items[0]!,
        node: { ...view.items[0]!.node!, markdown: "Long orientation. ".repeat(1000) },
      },
      1800,
      true,
    );
    expect(compact).toMatchObject({
      maintenanceGoal: "root_orientation",
      fetchRequired: { kind: "root" },
    });
    expect(compact?.node).toBeUndefined();
  });

  it("keeps independent project repairs separate and coordinates their new claim versions in the root", async () => {
    service.deps.getEntailmentVerifier = async () => ({
      verify: async () => ({ label: "entailment", probability: 1 }),
      dispose() {},
    });
    source("source-a", "a-v1", "The ceramics session is on Monday.");
    source("source-b", "b-v1", "The astronomy session is on Tuesday.");
    await wiki("project-a", "source:source-a", "The ceramics session is on Monday.");
    await wiki("project-b", "source:source-b", "The astronomy session is on Tuesday.");
    const rootRefs = ["wiki:project-a#claim:fact", "wiki:project-b#claim:fact"];
    const originalVersions = Object.fromEntries(
      rootRefs.map((ref) => [ref, service.reference(ref).revision]),
    );
    await service.save({
      id: "overview",
      kind: "root",
      title: "Current projects",
      markdown:
        '<claim id="ceramics" refs="wiki:project-a#claim:fact">The [ceramics session](wiki:project-a) is on Monday.</claim>\n<claim id="astronomy" refs="wiki:project-b#claim:fact">The [astronomy session](wiki:project-b) is on Tuesday.</claim>',
      expectedRevision: 0,
      inputVersions: originalVersions,
    });
    // Only the two revised sources drive this maintenance cycle.
    db.prepare("DELETE FROM knowledge_changes").run();
    now++;
    source("source-a", "a-v2", "The ceramics session is on Thursday.");
    source("source-b", "b-v2", "The astronomy session is on Saturday.");
    await engine.tick();
    const a = batchFor("source-a"),
      b = batchFor("source-b");
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a.id).not.toBe(b.id);
    for (const [batch, own, other] of [
      [a, "project-a", "project-b"],
      [b, "project-b", "project-a"],
    ] as const) {
      const region = db
        .prepare<[string], { node_id: string }>(
          "SELECT node_id FROM knowledge_batch_regions WHERE batch_id=?",
        )
        .all(batch.id)
        .map((row) => row.node_id);
      expect(region).toContain(own);
      expect(region).not.toContain(other);
      expect(region).not.toContain("overview");
    }
    for (const [batch, project, sourceId, hash, text] of [
      [a, "project-a", "source-a", "a-v2", "The ceramics session is on Thursday."],
      [b, "project-b", "source-b", "b-v2", "The astronomy session is on Saturday."],
    ] as const) {
      const evidence = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === `source:${sourceId}`,
      )!;
      expect(evidence.source?.contentHash).toBe(hash);
      await engine.completeSource(batch.id, batch.runId, evidence.id, evidence.inputFingerprint);
      const repair = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === project,
      )!;
      expect(repair.pendingClaimIds).toEqual(["fact"]);
      await engine.saveNode(
        batch.id,
        batch.runId,
        project,
        repair.inputFingerprint,
        {
          id: project,
          kind: "wiki",
          title: project,
          markdown: `<claim id="fact" refs="source:${sourceId}">${text}</claim>`,
          expectedRevision: repair.node!.revision,
          inputVersions: { [`source:${sourceId}`]: evidence.source!.sourceRevision },
        },
        repair.pendingClaimIds,
      );
      expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    }
    await engine.tick();
    expect(batchFor("overview")).toBeUndefined();
    const scheduledRoot = db
      .prepare<[], { due_at: number }>(
        "SELECT due_at FROM knowledge_work WHERE subject_id='overview' AND status='pending' AND reason='root'",
      )
      .get()!;
    expect(scheduledRoot.due_at).toBe(now + settings.knowledge.routineDelayMs);
    now = scheduledRoot.due_at;
    await engine.tick();
    const rootBatch = batchFor("overview");
    expect(rootBatch).toBeDefined();
    expect([a.id, b.id]).not.toContain(rootBatch.id);
    const root = (await engine.next(rootBatch.id, rootBatch.runId)).items.find(
      (item) => item.id === "overview",
    )!;
    expect(root.orientation).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "project-a",
          plainText: "The ceramics session is on Thursday.",
        }),
        expect.objectContaining({
          id: "project-b",
          plainText: "The astronomy session is on Saturday.",
        }),
      ]),
    );
    expect([...root.pendingClaimIds!].sort()).toEqual(["astronomy", "ceramics"]);
    const versions = Object.fromEntries(
      rootRefs.map((ref) => [ref, service.reference(ref).revision]),
    );
    for (const ref of rootRefs) {
      // Claim meaning versions identify the page revision that changed that claim;
      // intervening invalidation edits need not produce contiguous claim versions.
      expect(versions[ref]).toBeGreaterThan(originalVersions[ref] as number);
      expect(root.inputVersions[ref]).toBe(versions[ref]);
    }
    await engine.saveNode(
      rootBatch.id,
      rootBatch.runId,
      "overview",
      root.inputFingerprint,
      {
        id: "overview",
        kind: "root",
        title: "Current projects",
        markdown:
          '<claim id="ceramics" refs="wiki:project-a#claim:fact">The [ceramics session](wiki:project-a) is on Thursday.</claim>\n<claim id="astronomy" refs="wiki:project-b#claim:fact">The [astronomy session](wiki:project-b) is on Saturday.</claim>',
        expectedRevision: root.node!.revision,
        inputVersions: versions,
      },
      root.pendingClaimIds,
    );
    expect((await engine.next(rootBatch.id, rootBatch.runId)).done).toBe(true);
    expect(getKnowledgeNode(db, "overview")?.validity).toBe("current");
    expect(service.reference("wiki:overview#claim:ceramics").verified).toBe(true);
    expect(service.reference("wiki:overview#claim:astronomy").verified).toBe(true);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM knowledge_batches WHERE id IN (?,?,?) AND status='completed'",
        )
        .get(a.id, b.id, rootBatch.id),
    ).toEqual({ n: 3 });
    // The completed repairs make both sources eligible for a separate joint
    // organization pass. It must not be confused with either project repair.
    const pending = db
      .prepare<[], { id: string; cohortId: string | null }>(
        `SELECT b.id,c.id AS cohortId FROM knowledge_batches b
      LEFT JOIN knowledge_organization_cohorts c ON c.batch_id=b.id
      WHERE b.status IN ('pending','running')`,
      )
      .all();
    expect(pending).toEqual([{ id: expect.any(String), cohortId: expect.any(String) }]);
    expect([a.id, b.id, rootBatch.id]).not.toContain(pending[0]!.id);
    expect(
      db
        .prepare(
          "SELECT source_id AS id,content_hash AS revision FROM knowledge_organization_members WHERE cohort_id=? ORDER BY source_id",
        )
        .all(pending[0]!.cohortId),
    ).toEqual([
      { id: "source-a", revision: "a-v2:knowledge:1" },
      { id: "source-b", revision: "b-v2:knowledge:1" },
    ]);
  });

  it("keeps new and changed input versions in a large wiki offer without paging unchanged citations", async () => {
    settings.knowledge.maxFrontierChars = 4096;
    const refs = Array.from({ length: 42 }, (_, i) => "source:folio-" + i);
    for (const ref of refs) source(ref.slice(7));
    const id = "printing";
    await service.save({
      id,
      kind: "wiki",
      title: "Print editions",
      markdown: [
        ...refs.map(
          (ref, i) => `<claim id="copy-${i}" refs="${ref}">Edition ${i} starts on Friday.</claim>`,
        ),
        '<claim id="second" refs="source:folio-0">The first edition opens on Friday.</claim>',
      ].join("\n"),
      expectedRevision: 0,
      inputVersions: Object.fromEntries(refs.map((ref) => [ref, "v1"])),
    });
    // Even one older use of a repeated reference keeps it in view.
    db.prepare(
      "UPDATE knowledge_dependencies SET input_version_json=? WHERE node_id=? AND claim_id=?",
    ).run(JSON.stringify("previous"), id, "second");
    db.exec("DELETE FROM knowledge_changes");
    source("new-edition", "edition-v1", "The new edition starts on Wednesday.");
    await engine.tick();
    const batch = batchFor("new-edition");
    const next = () => engine.next(batch.id, batch.runId);
    const first = (await next()).items[0]!;
    await engine.completeSource(
      batch.id,
      batch.runId,
      first.id,
      first.inputFingerprint,
      false,
      undefined,
      [id],
    );
    const review = await next();
    const entry = review.items.find((item) => item.id === id)!;
    expect(entry).toMatchObject({
      inputVersionsOmitted: true,
      fetchRequired: { id, kind: "wiki" },
      inputReview: {
        unchangedSources: 41,
        remaining: {
          "source:new-edition": "edition-v1",
          "source:folio-0": "v1",
          "node:printing": 1,
        },
      },
    });
    expect(JSON.stringify(review).length).toBeLessThanOrEqual(4096);
    const one = engine.maintenanceInputs(batch.id, batch.runId, id);
    const two = engine.maintenanceInputs(batch.id, batch.runId, id, one.nextAfter);
    expect(one.nextAfter).toBeTruthy();
    expect(two.nextAfter).toBeUndefined();
    expect(two.inputFingerprint).toBe(entry.inputFingerprint);
    const all = { ...one.inputVersions, ...two.inputVersions };
    expect(all).toMatchObject(Object.fromEntries(refs.map((ref) => [ref, "v1"])));
    for (const ref of refs.slice(1)) delete all[ref];
    expect(entry.inputReview!.remaining).toEqual(all);
    const prepared = vi.spyOn(db, "prepare");
    expect(engine.inputReview(batch.id, batch.runId, entry)).toEqual(entry.inputReview);
    const schemaReads = prepared.mock.calls.filter(([sql]) =>
      sql.startsWith("PRAGMA table_info(documents)"),
    ).length;
    prepared.mockRestore();
    // Resolving the page must not rediscover the document schema per citation.
    expect(schemaReads).toBeLessThan(5);
    const offers = buildKnowledgeTools(service, { runId: batch.runId, batchId: batch.id, engine });
    const tool = offers.find((t) => t.name === "knowledge_next_frontier")!;
    expect(await tool.invoke({}, { sessionId: "test", messageId: "offer" })).toMatchObject({
      data: { items: [{ id, inputReview: entry.inputReview }] },
    });
    // The same offered row can survive a transfer or abandonment while
    // a caller is waiting for presentation. It no longer belongs to this run.
    const original = db
      .prepare("SELECT status FROM knowledge_batches WHERE id=?")
      .pluck()
      .get(batch.id);
    const update = db.prepare("UPDATE knowledge_batches SET run_id=?, status=? WHERE id=?");
    update.run("successor", "running", batch.id);
    expect(engine.inputReview(batch.id, batch.runId, entry)).toBeUndefined();
    update.run(batch.runId, "abandoned", batch.id);
    expect(engine.inputReview(batch.id, batch.runId, entry)).toBeUndefined();
    update.run(batch.runId, original, batch.id);
    // A changed input still invalidates the same offer, including a source
    // that was only counted as unchanged.
    const count = engine.countOffers.bind(engine);
    const counted = vi.spyOn(engine, "countOffers").mockImplementationOnce(async (...args) => {
      await count(...args);
      source("folio-3", "v2", "The third edition is delayed.");
    });
    const drift = await next();
    expect(counted).toHaveBeenCalledTimes(1);
    expect(drift.items[0]?.id).toBe(id);
    expect(drift.items[0]?.inputReview).toBeUndefined();
    expect(() => engine.maintenanceInputs(batch.id, batch.runId, id)).toThrow(/changed/);
    expect(() =>
      engine.preflightSaveNode(batch.id, batch.runId, id, entry.inputFingerprint),
    ).toThrow(/changed/);
  });

  it("discovers new evidence for an existing page without requiring a pre-existing edge", async () => {
    source("original");
    await wiki("project", "source:original");
    // Existing canonical context is the setup; only the new arrival drives this run.
    db.prepare("DELETE FROM knowledge_changes").run();
    source("new-evidence", "v1", "The workshop now begins Saturday.");
    await engine.tick();
    const batch = batchFor("new-evidence");
    const first = (await engine.next(batch.id, batch.runId)).items[0]!;
    await engine.completeSource(
      batch.id,
      batch.runId,
      first.id,
      first.inputFingerprint,
      false,
      undefined,
      ["project"],
    );
    const repair = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "project",
    )!;
    expect(repair).toBeDefined();
    expect(repair.inputVersions["source:new-evidence"]).toBe("v1");
    // A successor has no predecessor transcript, but retains its batch inputs.
    const successorRunId = "continuation-run";
    db.prepare("UPDATE knowledge_batches SET run_id=? WHERE id=?").run(successorRunId, batch.id);
    expect(() => engine.maintenanceInputs(batch.id, batch.runId, "project")).toThrow(/owned/);
    batch.runId = successorRunId;
    const resumed = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "project",
    )!;
    expect(resumed.inputVersions["source:new-evidence"]).toBe("v1");
    const collected: Record<string, string | number> = {};
    let after: string | undefined;
    do {
      const page = engine.maintenanceInputs(batch.id, batch.runId, "project", after, 1);
      expect(page.inputFingerprint).toBe(resumed.inputFingerprint);
      expect(Object.keys(page.inputVersions)).toHaveLength(1);
      Object.assign(collected, page.inputVersions);
      after = page.nextAfter;
    } while (after);
    expect(collected).toEqual(resumed.inputVersions);
    expect(() => engine.maintenanceInputs(batch.id, batch.runId, "unoffered")).toThrow(/offered/);
    expect(() => engine.maintenanceInputs(batch.id, batch.runId, "project", undefined, 33)).toThrow(
      /limit/,
    );
    await engine.saveNode(
      batch.id,
      batch.runId,
      repair.id,
      repair.inputFingerprint,
      {
        id: "project",
        kind: "wiki",
        title: "project",
        markdown:
          '<claim id="fact" refs="source:new-evidence">The workshop now begins Saturday.</claim>',
        expectedRevision: repair.node!.revision,
        inputVersions: { "source:new-evidence": "v1" },
      },
      repair.pendingClaimIds,
    );
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    expect(getKnowledgeNode(db, "project")!.plainText).toContain("Saturday");
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM knowledge_nodes WHERE kind='wiki'").get(),
    ).toEqual({ count: 1 });
    expect(
      db
        .prepare(
          "SELECT source_revision,node_id FROM knowledge_discovery_targets WHERE source_id='new-evidence'",
        )
        .get(),
    ).toEqual({ source_revision: "v1", node_id: "project" });
  });

  it("keeps a settled source's selection in its target's repair after the batch is abandoned", async () => {
    source("original");
    await wiki("project", "source:original");
    db.prepare("DELETE FROM knowledge_changes").run();
    source("new-evidence", "v1", "The workshop now begins Saturday.");
    await engine.tick();
    const batch = batchFor("new-evidence");
    const first = (await engine.next(batch.id, batch.runId)).items[0]!;
    await engine.completeSource(
      batch.id,
      batch.runId,
      first.id,
      first.inputFingerprint,
      false,
      undefined,
      ["project"],
    );
    // The source has settled; its batch ends before the selected page is repaired.
    await writeGate["knowledge.abandonBatch"]({ batchId: batch.id, notBefore: now }, now);
    expect(
      db
        .prepare("SELECT status FROM knowledge_work WHERE subject_id='new-evidence' AND batch_id=?")
        .get(batch.id),
    ).toEqual({ status: "completed" });
    await engine.tick();
    const carried = batchFor("project");
    expect(carried.id).not.toBe(batch.id);
    const repair = (await engine.next(carried.id, carried.runId)).items.find(
      (item) => item.id === "project",
    )!;
    expect(repair).toBeDefined();
    // The carried repair still reads the evidence that selected the page.
    expect(repair.inputVersions["source:new-evidence"]).toBe("v1");
    await engine.saveNode(carried.id, carried.runId, repair.id, repair.inputFingerprint, {
      id: "project",
      kind: "wiki",
      title: "project",
      markdown:
        '<claim id="fact" refs="source:new-evidence">The workshop now begins Saturday.</claim>',
      expectedRevision: repair.node!.revision,
      inputVersions: { "source:new-evidence": "v1" },
    });
    expect((await engine.next(carried.id, carried.runId)).done).toBe(true);
    // Once the page has been repaired after the selection, the selection is spent.
    now += 1;
    await engine.tick();
    expect(
      db
        .prepare(
          "SELECT 1 FROM knowledge_work WHERE subject_id='project' AND status='pending' LIMIT 1",
        )
        .get(),
    ).toBeUndefined();
  });

  it("keeps an uncited reply through a later partial review in a replacement batch", async () => {
    source("proposal", "v1", "The stage is booked. A lighting decision is pending for LUX468.");
    const markdown = [
      '<claim id="booking" refs="source:proposal">The stage is booked.</claim>',
      '<claim id="lights" refs="source:proposal">Lighting for LUX468 is pending.</claim>',
    ].join("\n");
    await service.save({
      id: "stage",
      kind: "wiki",
      title: "Stage plan",
      markdown,
      expectedRevision: 0,
      inputVersions: { "source:proposal": "v1" },
    });
    db.exec("DELETE FROM knowledge_changes");
    now++;
    source("LUX468", "answer", "Approved.");
    await engine.tick();
    const batch = batchFor("LUX468");
    const first = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "source:LUX468",
    )!;
    await engine.completeSource(batch.id, batch.runId, first.id, first.inputFingerprint);
    await writeGate["knowledge.abandonBatch"]({ batchId: batch.id, notBefore: now }, now);
    now += 1000;
    await engine.tick();
    const carried = batchFor("stage");
    expect(carried.id).not.toBe(batch.id);
    const review = async () =>
      (await engine.next(carried.id, carried.runId)).items.find((item) => item.id === "stage")!;
    const repair = await review();
    expect(repair.reconciliation).toEqual([
      { sourceId: "LUX468", claimId: "lights", reason: "open_question" },
    ]);
    await engine.saveNode(
      carried.id,
      carried.runId,
      repair.id,
      repair.inputFingerprint,
      {
        id: "stage",
        kind: "wiki",
        title: "Stage plan",
        markdown,
        expectedRevision: 1,
        inputVersions: { "source:proposal": "v1" },
      },
      ["booking"],
    );
    score = 0;
    const pending = await review();
    expect(pending.pendingClaimIds).toEqual(["lights"]);
    expect(pending.inputVersions["source:LUX468"]).toBe("answer");
    expect(pending.reconciliation).toEqual(repair.reconciliation);
  });

  it("materializes fresh owner targets and reviews their claims before completing discovery", async () => {
    source();
    await engine.tick();
    const batch = batchFor("input");
    const offered = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    createOpenLoop(
      db,
      {
        id: "fresh-loop",
        createdByRun: batch.runId,
        title: "Prepare the workshop",
        description: "The workshop begins Friday.",
        confidence: 0.8,
        importance: 0.5,
        docs: ["input"],
      },
      now,
    );
    expect(getKnowledgeNode(db, "fresh-loop")).toBeNull();
    await engine.completeSource(
      batch.id,
      batch.runId,
      offered.id,
      offered.inputFingerprint,
      false,
      ["interpretation", "organization", "conversion"],
      ["fresh-loop"],
    );
    expect(getKnowledgeNode(db, "fresh-loop")?.ownerId).toBe("fresh-loop");
    expect(listKnowledgeFrontier(db, batch.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeId: "fresh-loop", status: "pending", depth: 1 }),
      ]),
    );
    // Explicit repair targets have already been selected by the synthesis agent;
    // a low impact score must not discard their initial claim-grounding pass.
    score = 0;
    const repair = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "fresh-loop",
    )!;
    expect(repair).toBeDefined();
    expect(repair.pendingClaimIds).toContain("legacy");
    await engine.saveNode(
      batch.id,
      batch.runId,
      repair.id,
      repair.inputFingerprint,
      {
        id: repair.id,
        ownerId: repair.id,
        kind: "loop",
        title: repair.node!.title,
        markdown: '<claim id="schedule" refs="source:input">The workshop begins Friday.</claim>',
        expectedRevision: repair.node!.revision,
        inputVersions: { "source:input": "v1" },
      },
      repair.pendingClaimIds,
    );
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    expect(getKnowledgeNode(db, "fresh-loop")?.markdown).toContain('id="schedule"');
    expect(getKnowledgeNode(db, "fresh-loop")?.markdown).not.toContain('id="legacy"');
  });

  it("rolls back owner materialization and leaves source discovery offered when any target is unavailable", async () => {
    source();
    await engine.tick();
    const batch = batchFor("input");
    const offered = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    createOpenLoop(
      db,
      {
        id: "fresh-loop",
        createdByRun: batch.runId,
        title: "Prepare the workshop",
        confidence: 0.8,
        importance: 0.5,
        docs: ["input"],
      },
      now,
    );
    await expect(
      engine.completeSource(
        batch.id,
        batch.runId,
        offered.id,
        offered.inputFingerprint,
        false,
        ["interpretation", "organization", "conversion"],
        ["fresh-loop", "missing-owner"],
      ),
    ).rejects.toThrow("Discovery target is not available");
    expect(getKnowledgeNode(db, "fresh-loop")).toBeNull();
    expect(db.prepare("SELECT 1 FROM knowledge_discovery_targets").all()).toEqual([]);
    expect(
      db.prepare("SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id='input'").all(),
    ).toEqual([]);
    expect(listKnowledgeFrontier(db, batch.id)).toEqual(
      expect.arrayContaining([expect.objectContaining({ nodeId: offered.id, status: "offered" })]),
    );
  });

  it.each([
    ["doc_annotation", false],
    ["doc_annotation", true],
    ["person_annotation", false],
    ["person_annotation", true],
  ] as const)(
    "rejects inactive %s repair targets even before owner sync (materialized=%s)",
    async (kind, materialized) => {
      createAnnotationStorageTables(db);
      createPersonAnnotationStorageTables(db);
      source();
      await engine.tick();
      const batch = batchFor("input");
      const offered = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
      const table = kind === "doc_annotation" ? "doc_annotations" : "person_annotations";
      const subject = kind === "doc_annotation" ? "doc_id" : "person_id";
      db.prepare(
        `INSERT INTO ${table}(id,${subject},claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(
        "inactive-note",
        "input",
        "schedule",
        "The workshop begins Friday.",
        "input",
        "The workshop begins Friday.",
        0.7,
        batch.runId,
        now,
      );
      if (materialized) convertKnowledgeOwner(db, kind, "inactive-note", now);
      db.prepare(`UPDATE ${table} SET invalidated_at=? WHERE id='inactive-note'`).run(now);
      await expect(
        engine.completeSource(
          batch.id,
          batch.runId,
          offered.id,
          offered.inputFingerprint,
          false,
          undefined,
          ["inactive-note"],
        ),
      ).rejects.toThrow("annotation is inactive");
      expect(db.prepare("SELECT 1 FROM knowledge_discovery_targets").all()).toEqual([]);
      expect(
        db.prepare("SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id='input'").all(),
      ).toEqual([]);
      expect(!!getKnowledgeNode(db, "inactive-note")).toBe(materialized);
      expect(listKnowledgeFrontier(db, batch.id)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ nodeId: offered.id, status: "offered" }),
        ]),
      );
    },
  );

  it("promotes a queued full batch for overlapping urgent evidence without clearing backoff", async () => {
    settings.knowledge.maxSeeds = 1;
    source();
    await engine.tick();
    const batch = batchFor("input");
    db.prepare("UPDATE knowledge_batches SET tier='routine' WHERE id=?").run(batch.id);
    db.prepare("UPDATE cognition_runs SET next_attempt_at=? WHERE id=?").run(
      now + 60000,
      batch.runId,
    );
    const promotion = vi.spyOn(writeGate, "knowledge.promoteBlockingBatches");
    source("input", "v2");
    await engine.tick();
    expect(promotion).toHaveBeenCalledTimes(1);
    expect(promotion.mock.calls[0]![0].work).toEqual({
      id: expect.any(String),
      generation: expect.any(Number),
      inputRevision: service.reference("source:input").revision,
    });
    expect(Array.isArray(promotion.mock.calls[0]![0].work)).toBe(false);
    expect(db.prepare("SELECT tier FROM knowledge_batches WHERE id=?").get(batch.id)).toEqual({
      tier: "immediate",
    });
    expect(
      db.prepare("SELECT next_attempt_at FROM cognition_runs WHERE id=?").get(batch.runId),
    ).toEqual({ next_attempt_at: now + 60000 });
    expect(
      db
        .prepare("SELECT status FROM knowledge_work WHERE subject_id='input' AND input_revision=?")
        .get(service.reference("source:input").revision),
    ).toEqual({ status: "pending" });
  });

  async function contestedDiscovery() {
    source("new", "v2", "The supply locker now has a spare latch.");
    source("known");
    await wiki("shared", "source:known");
    await engine.tick();
    const first = batchFor("new");
    const second = batchFor("known");
    expect(first.id).not.toBe(second.id);
    const offered = (await engine.next(first.id, first.runId)).items.find((item) => item.source)!;
    const complete = buildKnowledgeTools(service, {
      runId: first.runId,
      batchId: first.id,
      engine,
    }).find((tool) => tool.name === "knowledge_discovery_complete")!;
    return {
      first,
      second,
      complete: (targets: string[] = []) =>
        complete.invoke(
          { id: offered.id, inputFingerprint: offered.inputFingerprint, targets },
          { sessionId: "test", messageId: "test" },
        ),
    };
  }

  it("signals a durable discovery handoff instead of reporting a conflicting source as settled", async () => {
    const { first, second, complete } = await contestedDiscovery();
    expect(await complete(["shared"])).toMatchObject({
      kind: "error",
      code: "maintenance_handoff",
    });
    expect(
      db.prepare("SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id='new'").get(),
    ).toBeUndefined();
    expect(await engine.next(first.id, first.runId)).toMatchObject({
      done: true,
      interrupted: true,
    });
    expect(
      db.prepare("SELECT node_id FROM knowledge_discovery_targets WHERE source_id='new'").get(),
    ).toEqual({ node_id: "shared" });
    const next = await engine.next(second.id, second.runId);
    expect(next.items.map((item) => item.source?.id).sort()).toEqual(["known", "new"]);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM knowledge_batches WHERE status IN ('pending','running') AND id IN (?,?)",
        )
        .get(first.id, second.id),
    ).toEqual({ n: 1 });
  });

  it.each(["targets", "handoff"])(
    "keeps a sibling's accepted discovery when a contested completion reaches the writer late (%s)",
    async (phase) => {
      const { first, second, complete } = await contestedDiscovery();
      // Two calls saw the same offer. One already planned an ordinary
      // settlement before the other selected a page held by another run.
      const resume = Promise.withResolvers<void>();
      const settle = writeGate["knowledge.settleFrontier"];
      const queued = vi
        .spyOn(writeGate, "knowledge.settleFrontier")
        .mockImplementationOnce(async (...args) => {
          await resume.promise;
          return settle(...args);
        });
      const sibling = complete();
      expect(queued).toHaveBeenCalledTimes(1);
      const abandon = writeGate["knowledge.abandonBatch"];
      const handoff = vi.spyOn(writeGate, "knowledge.abandonBatch");
      if (phase === "targets") {
        const targets = writeGate["knowledge.discoveryTargets"];
        vi.spyOn(writeGate, "knowledge.discoveryTargets").mockImplementationOnce(
          async (...args) => {
            resume.resolve();
            await sibling;
            return targets(...args);
          },
        );
      } else {
        handoff.mockImplementationOnce(async (...args) => {
          resume.resolve();
          await sibling;
          return abandon(...args);
        });
      }
      expect(await complete(["shared"])).toMatchObject({
        kind: "error",
        code: "revision_conflict",
      });
      expect(await sibling).toMatchObject({ kind: "structured" });
      expect(handoff).toHaveBeenCalledTimes(phase === "handoff" ? 1 : 0);
      if (phase === "targets")
        expect(
          db.prepare("SELECT 1 FROM knowledge_discovery_targets WHERE source_id='new'").get(),
        ).toBeUndefined();
      expect(batchFor("new")).toEqual(first);
      expect(batchFor("known")).toEqual(second);
      expect(
        db
          .prepare(
            "SELECT phase FROM knowledge_discovery_coverage WHERE subject_id='new' AND status='considered' ORDER BY phase",
          )
          .all(),
      ).toEqual([{ phase: "interpretation" }, { phase: "organization" }]);
      expect(await engine.next(first.id, first.runId)).toMatchObject({ done: true });
    },
  );

  it("cannot surrender a discovery offer after a continuation takes ownership", async () => {
    const { first, complete } = await contestedDiscovery();
    const abandon = writeGate["knowledge.abandonBatch"];
    vi.spyOn(writeGate, "knowledge.abandonBatch").mockImplementationOnce(async (...args) => {
      db.prepare("UPDATE knowledge_batches SET run_id='continuation' WHERE id=?").run(first.id);
      return abandon(...args);
    });
    expect(await complete(["shared"])).toMatchObject({ kind: "error", code: "revision_conflict" });
    expect(batchFor("new")).toEqual({ id: first.id, runId: "continuation" });
    expect(listKnowledgeFrontier(db, first.id)).toContainEqual(
      expect.objectContaining({ nodeId: "source:new", status: "offered" }),
    );
  });

  it("recovers a terminal agent run, releases reservations and preserves retry work", async () => {
    source();
    await engine.tick();
    const old = batchFor("input");
    db.prepare("UPDATE cognition_runs SET status='failed' WHERE id=?").run(old.runId);
    await engine.tick();
    expect(db.prepare("SELECT status FROM knowledge_batches WHERE id=?").get(old.id)).toEqual({
      status: "abandoned",
    });
    const pending = db
      .prepare(
        "SELECT input_revision,due_at FROM knowledge_work WHERE subject_id='input' AND status='pending'",
      )
      .get() as { input_revision: string; due_at: number };
    expect(pending).toMatchObject({
      input_revision: "v1",
      due_at: now + settings.knowledge.soonDelayMs,
    });
    expect(await engine.next(old.id, old.runId)).toMatchObject({ done: true, interrupted: true });
  });

  it("reviews an approaching checkpoint despite a distant model-proposed review date", async () => {
    createKnowledgeDecisionTable(db);
    const record = vi.fn();
    engine.deps.decisions.record = record;
    saveKnowledgeNode(
      db,
      {
        id: "checkpoint",
        kind: "wiki",
        title: "Workshop planning",
        markdown: "Planning context",
        expectedRevision: 0,
        inputVersions: {},
        metadata: { nextReviewAt: now + 100 * 86400000, checkpointAt: now + 1000 },
      },
      now,
    );
    score = 0.1;
    await engine.tick();
    expect(batchFor("checkpoint")).toBeDefined();
    expect(record).not.toHaveBeenCalled();
  });

  describe("spacing complete, unchanged wiki reviews", () => {
    const hour = 3_600_000;
    const page = "calibration";
    const materials = '<claim id="tools" refs="source:kit">Bring charcoal and paper.</claim>';
    const versions = () => ({
      "source:input": service.referenceRevision("source:input"),
      "source:kit": "k1",
    });
    const node = () => getKnowledgeNode(db, page)!;
    const forget = () =>
      db
        .prepare(
          "UPDATE knowledge_nodes SET metadata_json=json_remove(metadata_json,'$.quietReviews') WHERE id=?",
        )
        .run(page);
    const due = () =>
      listDueKnowledgeReviews(db, { ...settings.knowledge, now, limit: 1 }).map((row) => row.id);

    beforeEach(async () => {
      source();
      source("kit", "k1", "Bring charcoal and paper.");
      service = new KnowledgeService({
        ...service.deps,
        getEntailmentVerifier: async () => ({
          verify: async () => ({ label: "entailment" as const }),
          dispose() {},
        }),
      });
      engine = new KnowledgeEngine({ ...engine.deps, service });
      await service.save({
        id: page,
        kind: "wiki",
        title: "Workshop",
        markdown:
          '<claim id="fact" refs="source:input">The workshop begins Friday.</claim>\n' + materials,
        expectedRevision: 0,
        inputVersions: versions(),
        metadata: { importance: 0.9, quietReviews: { count: 4, revision: 1 } },
      });
      expect(node().metadata.quietReviews).toBeUndefined();
      db.exec("DELETE FROM knowledge_changes");
    });

    it("recognizes an unchanged paged edit only after a matching offer and confirmed delivery", async () => {
      now += hour;
      await engine.tick();
      const batch = batchFor(page);
      const dependencyReceipts = new KnowledgeDependencyReceipts();
      const entries = buildKnowledgeTools(service, {
        batchId: batch.id,
        runId: batch.runId,
        engine,
        parallel: true,
        dependencyReceipts,
      });
      const invocation = { sessionId: "test", messageId: "test" };
      const fetch = entries.find((entry) => entry.name === "knowledge_fetch")!;
      const pending: Array<() => void> = [];
      const read = async (options: Record<string, unknown> = {}) => {
        const result = await fetch.invoke(
          { id: page, editing: true, ...options },
          {
            ...invocation,
            structuredReadDelivery: {
              maxCharacters: 920,
              stage: (_data, commit) => pending.push(commit),
            },
          },
        );
        if (result.kind !== "structured") throw Error(JSON.stringify(result));
        return result.data as { jsonPart?: string; nextCursor?: string | null; offset?: number };
      };
      const finish = async (
        first: Awaited<ReturnType<typeof read>>,
        afterFirst?: () => Promise<unknown>,
      ) => {
        expect(first).toMatchObject({ offset: 0, nextCursor: expect.any(String) });
        let part = first;
        for (let i = 0; i < 12; i++) {
          pending.shift()!();
          if (i === 0) await afterFirst?.();
          if (part.nextCursor === null) return;
          part = await read({ cursor: part.nextCursor });
        }
        throw Error("Expected a complete editing read");
      };
      await finish(await read());
      // Finishing a read started before assignment still supplies the
      // ordinary page, but cannot lend the later offer its fingerprint.
      await finish(await read(), () =>
        entries.find((entry) => entry.name === "knowledge_next_frontier")!.invoke({}, invocation),
      );
      expect(dependencyReceipts.editingRead(page)?.revision).toBe(1);
      await finish(await read());
      const retained = dependencyReceipts.editingRead(page);
      expect(retained?.revision).toBe(1);
      expect(await read()).toMatchObject({ alreadyRead: true, revision: 1 });
      expect(await read({ focusClaimId: "tools" })).toMatchObject({ taggedClaim: materials });
      expect(pending).toHaveLength(0);
      expect(dependencyReceipts.editingRead(page)).toBe(retained);
      expect(dependencyReceipts.hasRead("source:kit")).toBe(false);

      // Restarting a partially delivered replay must still offer all the bytes.
      const first = await read({ replay: true });
      expect(first.offset).toBe(0);
      pending.shift()!();
      await finish(await read());
      expect(await read()).toMatchObject({ alreadyRead: true });
      expect(await read({ editing: false })).not.toHaveProperty("alreadyRead");
      pending.shift()!();
      // A refreshed library can expire publication reads independently of edits.
      const library = () =>
        entries
          .find((entry) => entry.name === "knowledge_list")!
          .invoke({ kind: "wiki" }, invocation);
      await library();
      await wiki("additional-directory-entry");
      await library();
      await finish(await read());
      expect(await read()).toMatchObject({ alreadyRead: true });
      // Verification may change without a new page revision.
      db.prepare("UPDATE knowledge_claims SET verification='stale' WHERE node_id=?").run(page);
      expect(node().revision).toBe(1);
      expect(await read()).toMatchObject({ offset: 0 });
    });

    it("repairs a long page after a missing source version without replaying the page", async () => {
      const text = Array.from(
        { length: 2250 },
        (_, i) => `Station ${i}: place the charcoal sample beside the numbered sketch.`,
      ).join("\n");
      await service.save({
        id: page,
        kind: "wiki",
        title: "Workshop",
        expectedRevision: 1,
        inputVersions: versions(),
        markdown:
          node().markdown + '\n<claim id="instructions" refs="source:input">' + text + "</claim>",
        metadata: { importance: 0.9 },
      });
      db.exec("DELETE FROM knowledge_changes");
      now += hour;
      await engine.tick();
      const batch = batchFor(page);
      const entries = buildKnowledgeTools(service, {
        batchId: batch.id,
        runId: batch.runId,
        engine,
        parallel: true,
      });
      const invocation = { sessionId: "test", messageId: "test" };
      const call = (name: string, args: unknown = {}) =>
        entries.find((entry) => entry.name === name)!.invoke(args, invocation);
      await call("knowledge_next_frontier");
      await call("knowledge_list", { kind: "wiki" });
      const fetch = entries.find((entry) => entry.name === "knowledge_fetch")!;
      const deliveries = new CodexReadDeliveries();
      let calls = 0;
      const read = async (options: Record<string, unknown> = {}, echo = true) => {
        const id = String(++calls);
        const attempt = deliveries.begin(id, fetch.name);
        const reply = await fetch.invoke(
          { id: page, editing: true, ...options },
          { ...invocation, ...attempt.hooks },
        );
        if (reply.kind !== "structured") throw Error(JSON.stringify(reply));
        const sent = attempt.serialize(reply, "Asia/Tokyo");
        expect(sent.text.length).toBeLessThanOrEqual(12_000);
        if (echo)
          deliveries.acknowledge(id, {
            tool: fetch.name,
            success: true,
            status: "completed",
            contentItems: [{ type: "inputText", text: sent.text }],
          });
        return reply.data as { nextCursor?: string | null; jsonPart?: string };
      };
      let part = await read();
      let joined = part.jsonPart!;
      let count = 1;
      while (part.nextCursor && count++ < 30) {
        part = await read({ cursor: part.nextCursor });
        joined += part.jsonPart;
      }
      expect(count).toBeGreaterThan(10);
      expect(JSON.parse(joined).markdown).toBe(node().markdown);
      // Even a complete echo is not a read until usage advances.
      expect(await read({}, false)).toMatchObject({ offset: 0 });
      deliveries.advance(true);
      const revise = () =>
        call("knowledge_edit", {
          node: {
            id: page,
            edits: [
              {
                op: "replace_claim",
                claimId: "tools",
                markdown: materials.replace("Bring", "Pack"),
              },
            ],
          },
          placementAssessment: {
            status: "standalone",
            reason: "Workshop preparation and stations.",
          },
        });
      expect(await revise()).toMatchObject({
        code: "revision_conflict",
        message: expect.stringMatching(
          /^Nothing was saved.*without fetching the page again.*Missing dependency version for "source:kit"/s,
        ),
      });
      const reminder = await read();
      expect(reminder).toMatchObject({ alreadyRead: true, revision: 2 });
      expect(JSON.stringify(reminder).length).toBeLessThan(1000);
      expect(await read({ focusClaimId: "tools" })).toMatchObject({ taggedClaim: materials });
      expect(await revise()).toMatchObject({ code: "revision_conflict" });
      await call("knowledge_reference", { ref: "source:kit" });
      expect(await revise()).toMatchObject({ kind: "structured", data: { node: { revision: 3 } } });
      expect(node().markdown).toContain("Pack charcoal");
      expect(node().markdown).toContain(text);
      expect(await read()).toMatchObject({ offset: 0, revision: 3 });
    });

    async function pass(partial = false) {
      now += hour;
      await engine.tick();
      const batch = batchFor(page);
      if (!batch) return false;
      const offered = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === page,
      )!;
      expect(offered.review).toBe(true);
      expect(offered.node!.readOnly.review).not.toHaveProperty("quietReviews");
      await engine.saveNode(
        batch.id,
        batch.runId,
        page,
        offered.inputFingerprint,
        {
          id: page,
          kind: "wiki",
          title: offered.node!.title,
          markdown: offered.node!.markdown,
          expectedRevision: offered.node!.revision,
          inputVersions: versions(),
        },
        partial ? ["tools"] : offered.pendingClaimIds,
        {
          batchId: batch.id,
          runId: batch.runId,
          placementLibrary: { collection: "wiki", revision: 0 },
        },
        { status: "standalone", reason: "Self-contained workshop reference." },
      );
      await engine.next(batch.id, batch.runId);
      return true;
    }

    it("does not extend the review interval for unseen proof when the verifier is absent", async () => {
      db.prepare(
        "UPDATE knowledge_claims SET verification='unverified', verifier=NULL WHERE node_id=?",
      ).run(page);
      service.deps.getEntailmentVerifier = async () => null;
      const verified = node().metadata.lastVerifiedAt;
      expect(await pass()).toBe(true);
      expect(node().revision).toBe(2);
      expect(node().metadata.lastVerifiedAt).toBe(verified);
      expect(node().metadata.lastReviewedAt).toBeNull();
      expect(node().metadata.quietReviews).toBeUndefined();
      expect(service.reference(`wiki:${page}#claim:fact`).verified).toBe(false);
    });

    it.each([false, true])(
      "runs the same day of review turns with receipt retention %s",
      async (keep) => {
        const turns: number[] = [];
        const start = now;
        for (let h = 1; h <= 24; h++) {
          if (h === 5) engine = new KnowledgeEngine(engine.deps);
          if (await pass()) turns.push(h);
          // The control arm forgets only the receipt. The gate, work queue,
          // batch planner, full read, save and completion are identical.
          if (!keep) forget();
        }
        expect(turns).toEqual(
          keep ? [1, 2, 4, 8, 14, 20] : Array.from({ length: 24 }, (_, i) => i + 1),
        );
        // With no observable update at 08:15 elapsed, the next purely
        // editorial opportunity is 45 minutes away in the control, 5h45 here.
        expect(turns.find((h) => h > 8.25)).toBe(keep ? 14 : 9);
        expect(node().metadata.lastVerifiedAt).toBe(start);
        expect(node().revision).toBe(1 + turns.length);
        expect(
          db.prepare("SELECT count(*) FROM knowledge_revisions WHERE node_id=?").pluck().get(page),
        ).toBe(1 + turns.length);
        expect(decisions).toBe(turns.length);
        expect(JSON.stringify(decisionStates)).not.toContain("quietReviews");
        expect(
          db
            .prepare(
              "SELECT count(*) FROM knowledge_work WHERE reason='review' AND status='completed'",
            )
            .pluck()
            .get(),
        ).toBe(turns.length);
      },
    );

    it.each([false, true])(
      "repairs an unexpected correction on the same intake tick with receipt retention %s",
      async (keep) => {
        let turns = 0;
        for (let h = 1; h <= 8; h++) {
          if (await pass()) turns++;
          if (!keep) forget();
        }
        expect(turns).toBe(keep ? 4 : 8);
        now += hour / 4;
        source("input", "v2", "The workshop begins Saturday.");
        expect(service.reference(`wiki:${page}#claim:fact`)).toMatchObject({
          stale: true,
          verified: false,
        });
        await engine.tick();
        const batch = batchFor("input");
        const discovery = (await engine.next(batch.id, batch.runId)).items.find(
          (item) => item.source,
        )!;
        await engine.completeSource(
          batch.id,
          batch.runId,
          discovery.id,
          discovery.inputFingerprint,
        );
        const offer = (await engine.next(batch.id, batch.runId)).items.find(
          (item) => item.id === page,
        )!;
        await engine.saveNode(
          batch.id,
          batch.runId,
          page,
          offer.inputFingerprint,
          {
            id: page,
            kind: "wiki",
            title: offer.node!.title,
            expectedRevision: offer.node!.revision,
            markdown:
              '<claim id="fact" refs="source:input">The workshop begins Saturday.</claim>\n' +
              materials,
            inputVersions: versions(),
          },
          offer.pendingClaimIds,
        );
        expect(node().metadata.quietReviews).toBeUndefined();
        expect(node().markdown).toContain("Saturday");
        expect(node().markdown).toContain(materials);
        expect(service.reference(`wiki:${page}#claim:fact`)).toMatchObject({
          stale: false,
          verified: true,
        });
      },
    );

    async function quiet() {
      await pass();
      await pass();
      engine = new KnowledgeEngine(engine.deps);
      now += hour;
      expect(node().metadata.quietReviews).toEqual({ revision: 3, count: 2 });
      expect(due()).toEqual([]);
    }

    it.each(["source removed", "record removed", "other stream"] as const)(
      "drops spacing when a matching removal is pending (%s)",
      async (action) => {
        await quiet();
        withdrawInput(action);
        expect(due()).toEqual(action === "other stream" ? [] : [page]);
      },
    );

    it.each([
      ["knowledge_save", "nested"],
      ["knowledge_save", "flat"],
      ["knowledge_save", "split versions"],
      ["knowledge_save", "stale evidence"],
      ["knowledge_edit", "nested"],
      ["knowledge_edit", "flat"],
      ["knowledge_edit", "split versions"],
      ["knowledge_edit", "stale evidence"],
      ["knowledge_edit", "stale revision"],
      ["knowledge_edit", "wrong offer"],
    ] as const)(
      "checks revisions and keeps scheduling details out of %s results (%s)",
      async (name, form) => {
        now += hour;
        await engine.tick();
        const batch = batchFor(page);
        const entries = buildKnowledgeTools(service, {
          batchId: batch.id,
          runId: batch.runId,
          engine,
          parallel: true,
        });
        const call = (tool: string, args: unknown = {}) =>
          entries
            .find((entry) => entry.name === tool)!
            .invoke(args, { sessionId: "test", messageId: "test" });
        await call("knowledge_next_frontier");
        await call("knowledge_fetch", { id: page, editing: true });
        await call("knowledge_list", { kind: "wiki" });
        const fields =
          name === "knowledge_edit"
            ? { id: page, edits: [] }
            : {
                id: page,
                kind: "wiki",
                title: node().title,
                expectedRevision: node().revision,
                markdown: node().markdown,
              };
        const review = {
          reviewedClaimIds: ["tools", "fact"],
          placementAssessment: {
            status: "standalone",
            reason: "Self-contained workshop reference.",
          },
        };
        if (form === "stale revision") {
          // An explicitly supplied version must never silently bind to
          // the latest editing receipt just because it sits outside node.
          const result = await call(name, { ...review, node: fields, expectedRevision: 0 });
          expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
          expect(node().revision).toBe(1);
          expect(node().metadata.quietReviews).toBeUndefined();
          return;
        }
        if (form === "wrong offer") {
          // The splice fails before saveNode. Even then the server cannot
          // promise a one-step retry on an invalid assignment.
          const malformed = {
            ...review,
            node: { id: page, edits: [{ op: "delete_section", heading: "Missing section" }] },
          };
          const current = await call(name, malformed);
          expect(current).toMatchObject({
            code: "edit_target_not_found",
            message: expect.stringContaining("still the current page"),
          });
          const invalid = await call(name, { ...malformed, inputFingerprint: "not-offered" });
          expect(invalid).toMatchObject({ kind: "error", code: "edit_target_not_found" });
          expect(JSON.stringify(invalid)).not.toContain("still the current page");
          const result = await call(name, {
            ...review,
            node: fields,
            inputFingerprint: "not-offered",
          });
          expect(result).toMatchObject({ kind: "error", code: "revision_conflict" });
          expect(JSON.stringify(result)).not.toContain("still the current page");
          expect(node().revision).toBe(1);
          return;
        }
        if (form === "stale evidence") {
          // Neither a fresh read nor an unchanged claim can mask a stale override.
          await call("knowledge_reference", { ref: "source:kit" });
          const result = await call(name, {
            ...review,
            node: fields,
            inputVersions: { "source:kit": "previous" },
          });
          expect(result).toMatchObject({
            kind: "error",
            code: "revision_conflict",
            message: expect.stringContaining('Stale dependency version for "source:kit"'),
          });
          expect(node().revision).toBe(1);
          expect(node().metadata.quietReviews).toBeUndefined();
          return;
        }
        const response = await call(name, {
          ...review,
          ...(form === "flat" ? fields : { node: fields }),
          ...(form === "split versions" ? { inputVersions: versions() } : {}),
        });
        expect(response).toMatchObject({
          kind: "structured",
          data: { node: { metadata: { importance: 0.9 } } },
        });
        expect(node().metadata.quietReviews).toEqual({ revision: 2, count: 1 });
        expect(response).not.toHaveProperty("data.node.metadata.quietReviews");
      },
    );

    it("does not count a partial save that carries a verified neighbor", async () => {
      await pass();
      await pass(true);
      expect(node().metadata.quietReviews).toBeUndefined();
      const batch = batchFor(page);
      expect(
        (await engine.next(batch.id, batch.runId)).items.find((item) => item.id === page)
          ?.pendingClaimIds,
      ).toEqual(["fact"]);
    });

    it("does not learn from a saved page interrupted before settlement", async () => {
      await pass();
      vi.spyOn(writeGate, "knowledge.settleFrontier").mockRejectedValueOnce(
        new Error("paused before settlement"),
      );
      await expect(pass()).rejects.toThrow("paused before settlement");
      const batch = batchFor(page);
      expect(node().metadata.quietReviews).toEqual({ revision: 3, count: 2 });
      await writeGate["knowledge.abandonBatch"]({ batchId: batch.id, notBefore: now }, now);
      now += 12 * hour;
      engine = new KnowledgeEngine(engine.deps);
      expect(await pass()).toBe(true);
      expect(node().metadata.quietReviews?.count ?? 0).toBeLessThan(2);
    });

    it("seeks completion and challenge history by page and revision", async () => {
      await quiet();
      const { statements, stop } = recordStatements(db);
      try {
        due();
      } finally {
        stop();
      }
      const [sql, params] = [...statements].find(([query]) => query.includes("quietReviews"))!;
      const plan = queryPlan(db, sql, params);
      expect(plan).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /SEARCH f .*knowledge_frontier_result .*node_id=.*result_revision=/,
          ),
          expect.stringMatching(
            /SEARCH knowledge_routing_hints .*knowledge_answer_routes .*node_id=/,
          ),
          expect.stringMatching(
            /SEARCH knowledge_discovery_targets .*knowledge_discovery_target_nodes .*node_id=/,
          ),
          expect.stringMatching(/SEARCH dep .*node_id=/),
        ]),
      );
      expect(
        plan.some((step) =>
          /^SCAN (f|w|dep|d|knowledge_routing_hints|knowledge_discovery_targets)\b/.test(step),
        ),
      ).toBe(false);
    });

    it("spaces stable checks even when the optional decision provider is absent", async () => {
      engine.deps.decisions.getDecision = () => null;
      expect(await pass()).toBe(true);
      expect(await pass()).toBe(true);
      expect(await pass()).toBe(false);
      expect(decisions).toBe(0);
    });

    it("withdraws spacing for changed evidence before the cascade reaches the wiki", async () => {
      await quiet();
      db.exec("UPDATE documents SET title='Revised schedule' WHERE id='input'");
      recordKnowledgeSourceChange(db, { documentId: "input", contentHash: "v1" }, now);
      expect(due()).toEqual([page]);
    });

    it("honors a new unpaired discovery target", async () => {
      await quiet();
      source("notice", "update", "The workshop schedule needs a correction.");
      recordKnowledgeDiscoveryTargets(
        db,
        { sourceId: "notice", sourceRevision: "update", nodeIds: [page] },
        now,
      );
      expect(due()).toEqual([page]);
    });

    it("declines spacing when the discovery history cannot be checked within the bound", async () => {
      await quiet();
      for (let i = 0; i < 33; i++) {
        const sourceId = `notice-${i}`;
        source(sourceId, "v1");
        recordKnowledgeDiscoveryTargets(db, { sourceId, sourceRevision: "v1", nodeIds: [page] }, 1);
        if (i === 31) expect(due()).toEqual([]);
      }
      expect(due()).toEqual([page]);
    });

    it("lets pending or unresolved routing hints break the ordinary timer", async () => {
      await quiet();
      source("notice", "update", "The workshop schedule needs a correction.");
      recordKnowledgeDiscoveryTargets(
        db,
        {
          sourceId: "notice",
          sourceRevision: "update",
          nodeIds: [page],
          routes: [
            {
              nodeId: page,
              kind: "wiki",
              revision: node().revision,
              claimId: "fact",
              reason: "linked_evidence",
            },
          ],
        },
        now,
      );
      // The older target alone is no longer pending. Its exact unresolved
      // claim pair still prevents slowing down.
      db.exec("UPDATE knowledge_discovery_targets SET created_at=1");
      expect(due()).toEqual([page]);
      db.exec(
        "UPDATE knowledge_routing_hints SET disposition='defer', basis='insufficient_evidence'",
      );
      expect(due()).toEqual([page]);
    });

    it.each([
      ["stale claim", "UPDATE knowledge_claims SET verification='stale'"],
      ["question", "UPDATE knowledge_claims SET modality='question'"],
      ["dispute", "UPDATE knowledge_claims SET epistemic_status='disputed'"],
      ["time limit", "UPDATE knowledge_claims SET valid_until=1"],
      [
        "elevated uncertainty",
        "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.uncertainty',1)",
      ],
      ["old proof", "UPDATE knowledge_claims SET verifier='prior'"],
      ["new version", "UPDATE knowledge_nodes SET revision=revision+1"],
      ["changed review", "UPDATE knowledge_frontier SET status='changed' WHERE result_revision=3"],
      ["incomplete batch", "UPDATE knowledge_work SET status='deferred' WHERE input_revision='2'"],
      [
        "explicit review",
        "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.nextReviewAt',1)",
      ],
      [
        "volatility",
        "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.volatility',1)",
      ],
    ])("keeps the original deadline for %s", async (_cause, mutation) => {
      await quiet();
      db.exec(mutation);
      expect(due()).toEqual([page]);
    });

    it("honors checkpoint lead, maximum age and tighter operator cadence", async () => {
      await quiet();
      settings.knowledge.routineDelayMs = hour * 1.5;
      now += hour / 2;
      expect(due()).toEqual([page]);
      settings.knowledge.routineDelayMs = 6 * hour;
      settings.knowledge.maxReviewIntervalMs = hour * 1.5;
      expect(due()).toEqual([page]);
      settings.knowledge.maxReviewIntervalMs = 24 * hour;
      expect(due()).toEqual([]);
      db.prepare(
        "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.checkpointAt',?) WHERE id=?",
      ).run(now + settings.knowledge.checkpointLeadMs, page);
      expect(due()).toEqual([page]);
    });
  });

  it("records unchanged verified reviews separately from entailment and consumes their deadline", async () => {
    source();
    const created = now - settings.knowledge.maxReviewIntervalMs - 1;
    saveKnowledgeNode(
      db,
      {
        id: "reviewed",
        kind: "wiki",
        title: "Workshop",
        markdown: '<claim id="fact" refs="source:input">The workshop begins Friday.</claim>',
        expectedRevision: 0,
        inputVersions: { "source:input": "v1" },
        metadata: { lastVerifiedAt: created, nextReviewAt: now - 1, checkpointAt: now + 1000 },
      },
      created,
    );
    // The trusted storage seam stands in for an already verified historical page.
    db.prepare(
      "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='reviewed'",
    ).run(CONTEXTUAL_VERIFIER);
    db.exec("DELETE FROM knowledge_changes");
    await engine.tick();
    const batch = batchFor("reviewed");
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "reviewed",
    )!;
    expect(offered).toMatchObject({
      maintenanceGoal: "wiki_curation",
      maintenanceTask: expect.stringContaining("Keep the page unchanged when it is already useful"),
    });
    await engine.saveNode(
      batch.id,
      batch.runId,
      offered.id,
      offered.inputFingerprint,
      {
        id: offered.id,
        kind: "wiki",
        title: offered.node!.title,
        markdown: offered.node!.markdown,
        expectedRevision: offered.node!.revision,
        inputVersions: { "source:input": "v1" },
      },
      offered.pendingClaimIds,
      {
        batchId: batch.id,
        runId: batch.runId,
        placementLibrary: { collection: "wiki", revision: 0 },
      },
      { status: "standalone", reason: "Self-contained workshop reference." },
    );
    await engine.next(batch.id, batch.runId);
    expect(getKnowledgeNode(db, "reviewed")!.metadata).toMatchObject({
      lastReviewedAt: now,
      lastVerifiedAt: created,
      nextReviewAt: null,
    });
    now += Math.max(60_000, settings.knowledge.soonDelayMs);
    await engine.tick();
    expect(batchFor("reviewed")).toBeUndefined();
  });

  it("backs off completed unverified reviews without resetting verification age", async () => {
    source();
    const markdown =
      '<claim id="unverified" refs="source:input">The workshop begins Friday.</claim>';
    saveKnowledgeNode(
      db,
      {
        id: "overdue",
        kind: "wiki",
        title: "Overdue context",
        markdown,
        expectedRevision: 0,
        inputVersions: { "source:input": "v1" },
      },
      now - settings.knowledge.maxReviewIntervalMs - 1,
    );
    db.prepare("DELETE FROM knowledge_changes").run();
    await engine.tick();
    const batch = batchFor("overdue");
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "overdue",
    )!;
    await engine.saveNode(
      batch.id,
      batch.runId,
      offered.id,
      offered.inputFingerprint,
      {
        id: "overdue",
        kind: "wiki",
        title: "Overdue context",
        markdown,
        expectedRevision: offered.node!.revision,
        inputVersions: { "source:input": "v1" },
      },
      offered.pendingClaimIds,
      {
        batchId: batch.id,
        runId: batch.runId,
        placementLibrary: { collection: "wiki", revision: 0 },
      },
      { status: "standalone", reason: "Self-contained workshop reference." },
    );
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    const verification = getKnowledgeNode(db, "overdue")!.metadata.lastVerifiedAt;
    await engine.tick();
    expect(batchFor("overdue")).toBeUndefined();
    expect(getKnowledgeNode(db, "overdue")!.metadata.lastVerifiedAt).toBe(verification);
    const retry = Math.max(60_000, settings.knowledge.soonDelayMs);
    now += retry;
    await engine.tick();
    const second = batchFor("overdue");
    expect(second).toBeDefined();
    const again = (await engine.next(second.id, second.runId)).items.find(
      (item) => item.id === "overdue",
    )!;
    await engine.saveNode(
      second.id,
      second.runId,
      again.id,
      again.inputFingerprint,
      {
        id: "overdue",
        kind: "wiki",
        title: "Overdue context",
        markdown,
        expectedRevision: again.node!.revision,
        inputVersions: { "source:input": "v1" },
      },
      again.pendingClaimIds,
      {
        batchId: second.id,
        runId: second.runId,
        placementLibrary: { collection: "wiki", revision: 0 },
      },
      { status: "standalone", reason: "Self-contained workshop reference." },
    );
    expect((await engine.next(second.id, second.runId)).done).toBe(true);
    // A second unverified review waits twice as long before the next attempt.
    now += retry;
    await engine.tick();
    expect(batchFor("overdue")).toBeUndefined();
    now += retry;
    await engine.tick();
    expect(batchFor("overdue")).toBeDefined();
  });

  it("does not return saved prose if privacy deletion lands while settlement yields", async () => {
    source();
    await wiki("project");
    await engine.tick();
    const batch = batchFor("input");
    const first = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    await engine.completeSource(batch.id, batch.runId, first.id, first.inputFingerprint);
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "project",
    )!;
    const settle = engine.deps.writeGate["knowledge.settleFrontier"];
    vi.spyOn(engine.deps.writeGate, "knowledge.settleFrontier").mockImplementation(
      async (...args) => {
        const result = await settle(...args);
        purgeKnowledgeNode(db, "project", now);
        return result;
      },
    );
    await expect(
      engine.saveNode(
        batch.id,
        batch.runId,
        offered.id,
        offered.inputFingerprint,
        {
          id: "project",
          kind: "wiki",
          title: "project",
          markdown: '<claim id="fact" refs="source:input">The workshop begins Friday.</claim>',
          expectedRevision: offered.node!.revision,
          inputVersions: { "source:input": "v1" },
        },
        offered.pendingClaimIds,
      ),
    ).rejects.toMatchObject({ code: "reference_invalid" });
    expect(getKnowledgeNode(db, "project")).toBeNull();
  });

  it("rejects a synthesis write when its batch is abandoned during verification", async () => {
    source();
    await wiki("project");
    await engine.tick();
    const batch = batchFor("input");
    const first = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    await engine.completeSource(batch.id, batch.runId, first.id, first.inputFingerprint);
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "project",
    )!;
    service.deps.getEntailmentVerifier = async () => {
      await engine.deps.writeGate["knowledge.abandonBatch"](
        { batchId: batch.id, notBefore: now },
        now,
      );
      return null;
    };
    await expect(
      engine.saveNode(
        batch.id,
        batch.runId,
        offered.id,
        offered.inputFingerprint,
        {
          id: "project",
          kind: "wiki",
          title: "project",
          markdown: '<claim id="fact" refs="source:input">A late write.</claim>',
          expectedRevision: offered.node!.revision,
          inputVersions: { "source:input": "v1" },
        },
        offered.pendingClaimIds,
      ),
    ).rejects.toMatchObject({ code: "revision_conflict" });
    expect(getKnowledgeNode(db, "project")!.revision).toBe(offered.node!.revision);
  });

  it("reserves the source frontier namespace from synthesis identities", async () => {
    await expect(
      service.save({
        id: "source:ambiguous",
        kind: "wiki",
        title: "Context",
        markdown: '<claim id="fact" refs="">A fictional note.</claim>',
        expectedRevision: 0,
        inputVersions: {},
      }),
    ).rejects.toThrow("Invalid node identity");
  });

  it("does not repair a consumer of an unchanged claim when another claim changes", async () => {
    source("a");
    source("b");
    const markdown =
      '<claim id="changing" refs="source:a">Friday workshop.</claim> <claim id="stable" refs="source:b">Bring a camera.</claim>';
    await service.save({
      id: "parent",
      kind: "wiki",
      title: "Workshop",
      markdown,
      expectedRevision: 0,
      inputVersions: { "source:a": "v1", "source:b": "v1" },
    });
    await wiki("child", "wiki:parent#claim:stable", "Bring a camera.");
    const childRevision = getKnowledgeNode(db, "child")!.revision;
    db.prepare("DELETE FROM knowledge_changes").run();
    source("a", "v2", "Saturday workshop.");
    await engine.tick();
    const batch = batchFor("a");
    const first = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    await engine.completeSource(batch.id, batch.runId, first.id, first.inputFingerprint);
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "parent",
    )!;
    await engine.saveNode(
      batch.id,
      batch.runId,
      offered.id,
      offered.inputFingerprint,
      {
        id: "parent",
        kind: "wiki",
        title: "Workshop",
        markdown: markdown.replace("Friday", "Saturday"),
        expectedRevision: offered.node!.revision,
        inputVersions: { "source:a": service.reference("source:a").revision, "source:b": "v1" },
      },
      offered.pendingClaimIds,
    );
    expect(listKnowledgeFrontier(db, batch.id).some((item) => item.nodeId === "child")).toBe(false);
    expect(getKnowledgeNode(db, "child")).toMatchObject({
      revision: childRevision,
      validity: "current",
    });
  });

  it("repairs synthesis after A→B→A even when restored evidence already has coverage", async () => {
    source("input", "v1", "The workshop begins Friday.");
    await wiki("project");
    const revisions = [
      ["v1", "Friday"],
      ["v2", "Saturday"],
      ["v1", "Friday"],
    ] as const;
    for (const [step, [version, day]] of revisions.entries()) {
      if (step > 0) {
        now++;
        source("input", version, `The workshop begins ${day}.`);
      }
      await engine.tick();
      const batch = batchFor("input");
      expect(batch, `restored ${version} must still maintain existing synthesis`).toBeDefined();
      const discovery = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.source,
      )!;
      await engine.completeSource(batch.id, batch.runId, discovery.id, discovery.inputFingerprint);
      const repair = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === "project",
      )!;
      expect(repair).toBeDefined();
      await engine.saveNode(
        batch.id,
        batch.runId,
        repair.id,
        repair.inputFingerprint,
        {
          id: "project",
          kind: "wiki",
          title: "project",
          markdown: `<claim id="fact" refs="source:input">The workshop begins ${day}.</claim>`,
          expectedRevision: repair.node!.revision,
          inputVersions: { "source:input": discovery.source!.sourceRevision },
        },
        repair.pendingClaimIds,
      );
      expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
      expect(getKnowledgeNode(db, "project")).toMatchObject({
        validity: "current",
        plainText: `The workshop begins ${day}.`,
      });
    }
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM knowledge_work WHERE subject_id='input' AND status='completed'",
        )
        .get(),
    ).toEqual({ count: 3 });
  });

  it("stops propagation after unchanged repair and keeps downstream meaning usable", async () => {
    source();
    await wiki("parent");
    await wiki("child", "wiki:parent#claim:fact");
    await engine.tick();
    // Finish initial source interpretation before introducing a support-only revision.
    let batch = batchFor("input");
    let offered = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    await engine.completeSource(batch.id, batch.runId, offered.id, offered.inputFingerprint);
    let parent = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "parent",
    )!;
    await engine.saveNode(
      batch.id,
      batch.runId,
      parent.id,
      parent.inputFingerprint,
      {
        id: "parent",
        kind: "wiki",
        title: "parent",
        markdown: '<claim id="fact" refs="source:input">The workshop begins Friday.</claim>',
        expectedRevision: parent.node!.revision,
        inputVersions: { "source:input": "v1" },
      },
      parent.pendingClaimIds,
    );
    await engine.next(batch.id, batch.runId);
    source("input", "v2");
    now++;
    await engine.tick();
    batch = batchFor("input");
    offered = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    await engine.completeSource(batch.id, batch.runId, offered.id, offered.inputFingerprint);
    parent = (await engine.next(batch.id, batch.runId)).items.find((item) => item.id === "parent")!;
    const saved = await engine.saveNode(
      batch.id,
      batch.runId,
      parent.id,
      parent.inputFingerprint,
      {
        id: "parent",
        kind: "wiki",
        title: "parent",
        markdown: '<claim id="fact" refs="source:input">The workshop begins Friday.</claim>',
        expectedRevision: parent.node!.revision,
        inputVersions: { "source:input": service.reference("source:input").revision },
      },
      parent.pendingClaimIds,
    );
    expect(saved.meaningChanged).toBe(false);
    expect(listKnowledgeFrontier(db, batch.id).some((item) => item.nodeId === "child")).toBe(false);
    expect(getKnowledgeNode(db, "child")!.validity).toBe("current");
  });
});

it("repairs explicit authored-source dependents without opening source discovery", async () => {
  createKnowledgeSourceTriggers(db);
  db.prepare(
    "INSERT INTO documents(id,source_id,content_hash,content,title) VALUES('chat',?,'v1','Fictional plan','Planning conversation')",
  ).run(OMNESIS_CHAT_SOURCE_ID);
  saveKnowledgeNode(
    db,
    {
      id: "cited-project",
      kind: "wiki",
      title: "Project",
      markdown: '<claim id="plan" refs="source:chat">Fictional plan</claim>',
      expectedRevision: 0,
      inputVersions: { "source:chat": "v1" },
    },
    now,
  );
  db.prepare(
    "UPDATE documents SET content_hash='v2',content='Revised fictional plan' WHERE id='chat'",
  ).run();
  await engine.tick();
  expect(
    db
      .prepare(
        "SELECT 1 FROM knowledge_work WHERE subject_kind='node' AND subject_id='cited-project' AND reason='change'",
      )
      .get(),
  ).toBeDefined();
  expect(
    db.prepare("SELECT 1 FROM knowledge_work WHERE subject_kind='source'").get(),
  ).toBeUndefined();
  expect(
    db.prepare("SELECT 1 FROM knowledge_discovery_coverage WHERE subject_id='chat'").get(),
  ).toBeUndefined();
});

describe("explicit initial inventory admission", () => {
  const inventory = {
    id: "12345678-1234-4234-8234-123456789012",
    startedAt: "2027-01-11T08:00:00.000Z",
  };
  function inventorySource(id: string, at: number) {
    source(id, "v1", "Invented workshop history.", at);
    recordSourceInventoryPage(db, "fictional", "", inventory, false, now);
    recordSourceInventoryDocument(db, {
      documentId: id,
      inventoryId: inventory.id,
      revision: "v1",
      now,
    });
  }
  it.each([
    ["recent", 1, "change", 0],
    ["historical", 40, "discovery", 2],
  ] as const)(
    "keeps the next %s inventory slot for unread evidence when a gated review comes due",
    async (_lane, ageDays, reason, historicalAdmissions) => {
      settings = resolveBrainSettings({
        bootstrap: { enabled: true, maxRunsPerDay: 1, maxRuns: 2 },
      });
      db.prepare(
        "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
      ).run(String(now));
      createSourceInventoryTables(db);
      inventorySource("newer", now - ageDays * 86_400_000);
      inventorySource("older", now - (ageDays + 1) * 86_400_000);
      await engine.tick();
      const first = batchFor("newer");
      score = 0;
      expect((await engine.next(first.id, first.runId)).done).toBe(true);

      // The newest revision is due for review on the next scan. The older
      // revision has never had a turn and there is only one admission left.
      now += settings.knowledge.maxReviewIntervalMs;
      score = 0.9;
      await engine.tick();
      expect(
        db
          .prepare(
            "SELECT subject_id,reason FROM knowledge_work WHERE subject_kind='source' AND status IN ('pending','batched') ORDER BY subject_id",
          )
          .all(),
      ).toEqual([
        { subject_id: "newer", reason: "review" },
        { subject_id: "older", reason },
      ]);
      expect(
        db.prepare("SELECT COALESCE(SUM(count),0) AS n FROM knowledge_historical_admissions").get(),
      ).toEqual({ n: historicalAdmissions });
      const next = batchFor("older");
      const offered = (await engine.next(next.id, next.runId)).items.find(
        (item) => item.id === "source:older",
      );
      expect(offered?.completionRequirements?.requiredPhases).toEqual([
        "interpretation",
        "organization",
      ]);
    },
  );
  it("rechecks a recent inventory page after the reader returns", async () => {
    createSourceInventoryTables(db);
    inventorySource("input", now - 86_400_000);
    const direct = directKnowledgeSelectionReads(db);
    const reads: KnowledgeSelectionReads = {
      ...direct,
      async knowledgeDiscoveryBacklog(options) {
        const records = await direct.knowledgeDiscoveryBacklog(options);
        expect(records.map((d) => d.id)).toEqual(["input"]);
        withdrawInput("record removed");
        return records;
      },
    };
    await new KnowledgeEngine({ ...engine.deps, selectionReads: reads }).tick();
    expect(
      db.prepare("SELECT subject_id FROM knowledge_work WHERE subject_kind='source'").all(),
    ).toEqual([]);
  });
  it("admits recent inventory newest-first while old inventory waits for historical consent", async () => {
    createSourceInventoryTables(db);
    inventorySource("old", now - 60 * 86_400_000);
    inventorySource("recent-older", now - 10 * 86_400_000);
    inventorySource("recent-newer", now - 86_400_000);
    await engine.tick();
    expect(
      db
        .prepare(
          "SELECT subject_id,reason,tier,due_at FROM knowledge_work WHERE subject_kind='source'",
        )
        .all(),
    ).toEqual([{ subject_id: "recent-newer", reason: "change", tier: "routine", due_at: now }]);
    await engine.tick();
    expect(
      db
        .prepare(
          "SELECT subject_id FROM knowledge_work WHERE subject_kind='source' ORDER BY subject_id",
        )
        .all(),
    ).toEqual([{ subject_id: "recent-newer" }, { subject_id: "recent-older" }]);
    settings = resolveBrainSettings({ bootstrap: { enabled: true, maxRuns: 1, maxRunsPerDay: 1 } });
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    await engine.tick();
    expect(db.prepare("SELECT reason FROM knowledge_work WHERE subject_id='old'").get()).toEqual({
      reason: "discovery",
    });
    expect(
      db.prepare("SELECT SUM(count) AS count FROM knowledge_historical_admissions").get(),
    ).toEqual({ count: 1 });
  });
  it("rescans a source with nothing left to admit as soon as its inventory records a later page", async () => {
    createSourceInventoryTables(db);
    inventorySource("first-page", now - 86_400_000);
    await engine.tick();
    // The only inventory document is queued, so this pass finds nothing and rests the source.
    await engine.tick();
    now += 1000;
    inventorySource("second-page", now - 2 * 86_400_000);
    await engine.tick();
    expect(
      db
        .prepare(
          "SELECT subject_id FROM knowledge_work WHERE subject_kind='source' ORDER BY subject_id",
        )
        .all(),
    ).toEqual([{ subject_id: "first-page" }, { subject_id: "second-page" }]);
  });
  it.each([1, 2])(
    "advances both admission cursors only on a scan or rotation (source count %i)",
    async (count) => {
      settings = resolveBrainSettings({
        bootstrap: { enabled: true },
        knowledge: { bootstrapBatchSize: 1 },
      });
      db.prepare(
        "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
      ).run(String(now));
      createSourceInventoryTables(db);
      const old = now - settings.bootstrap.horizonMs - 1;
      inventorySource("first", old);
      if (count === 2) {
        source("second", "v1", "Archived record.", old);
        db.prepare("UPDATE documents SET source_id='later' WHERE id='second'").run();
        recordSourceInventoryPage(
          db,
          "later",
          "",
          { ...inventory, id: "12345678-1234-4234-8234-123456789013" },
          false,
          now,
        );
      }
      db.exec("DELETE FROM knowledge_changes");
      const cursors = () =>
        db
          .prepare(
            `SELECT json_extract(value_json,'$.sourceId') AS source,revision FROM knowledge_checkpoints
             WHERE id IN ('knowledge:inventory:source','knowledge:bootstrap:source')`,
          )
          .all();
      const both = (source: string, revision: number) => [
        { source, revision },
        { source, revision },
      ];
      await engine.tick();
      expect(cursors()).toEqual(both("fictional", 1));
      await engine.tick();
      expect(cursors()).toEqual(count === 1 ? both("fictional", 1) : both("later", 2));
      // Every source is resting. A shorter page still owes the next source its turn.
      await engine.tick();
      expect(cursors()).toEqual(both("fictional", count === 1 ? 1 : 3));
      now += EXHAUSTED_SOURCE_REST_MS;
      await engine.tick();
      expect(cursors()).toEqual(count === 1 ? both("fictional", 2) : both("later", 4));
      await new KnowledgeEngine(engine.deps).tick();
      expect(cursors()).toEqual(both("fictional", count === 1 ? 3 : 5));
    },
  );
  it("does not admit recent inventory dated before the history horizon", async () => {
    createSourceInventoryTables(db);
    settings = resolveBrainSettings({ bootstrap: { enabled: false, horizon: "7d" } });
    inventorySource("inside", now - 2 * 86_400_000);
    inventorySource("beyond", now - 10 * 86_400_000);
    await engine.tick();
    await engine.tick();
    expect(
      db.prepare("SELECT subject_id FROM knowledge_work WHERE subject_kind='source'").all(),
    ).toEqual([{ subject_id: "inside" }]);
  });
  it("keeps old late arrivals and edits reactive while an initial import remains partial", async () => {
    createSourceInventoryTables(db);
    inventorySource("old", Date.parse("2020-01-01T00:00:00Z"));
    source("late", "v1", "A newly received old letter.", Date.parse("2020-01-01T00:00:00Z"));
    source("old", "v2", "A new correction to older evidence.", Date.parse("2020-01-01T00:00:00Z"));
    // The owner's correction: its provider records the edit as recent.
    db.prepare("UPDATE documents SET source_updated_at=? WHERE id='old'").run(
      new Date(now).toISOString(),
    );
    await engine.tick();
    expect(
      db
        .prepare(
          "SELECT subject_id,reason FROM knowledge_work WHERE subject_kind='source' ORDER BY subject_id",
        )
        .all(),
    ).toEqual([
      { subject_id: "late", reason: "change" },
      { subject_id: "old", reason: "change" },
    ]);
    // Real late arrivals and subsequent revisions still use the scripted urgency judge.
    expect(decisionStates).toEqual([
      expect.objectContaining({
        documentId: "old",
        content: "A new correction to older evidence.",
      }),
      expect.objectContaining({ documentId: "late", content: "A newly received old letter." }),
      expect.objectContaining({
        documentId: "old",
        content: "A new correction to older evidence.",
      }),
    ]);
    expect(
      db
        .prepare("SELECT DISTINCT tier,due_at FROM knowledge_work WHERE subject_kind='source'")
        .all(),
    ).toEqual([{ tier: "immediate", due_at: now }]);
  });
  it("anchors recent admission to gateway receipt despite collector clock skew and later retries", async () => {
    createSourceInventoryTables(db);
    const skewed = { ...inventory, startedAt: "2099-01-01T00:00:00.000Z" };
    recordSourceInventoryPage(db, "fictional", "", skewed, false, now);
    source("recent-skew", "v1", "Fictional recent planning.", now - 86_400_000);
    source("old-skew", "v1", "Fictional historical planning.", now - 60 * 86_400_000);
    for (const documentId of ["recent-skew", "old-skew"])
      recordSourceInventoryDocument(db, {
        documentId,
        inventoryId: skewed.id,
        revision: "v1",
        now,
      });
    recordSourceInventoryPage(db, "fictional", "", skewed, false, now + 90 * 86_400_000);
    await engine.tick();
    expect(
      db.prepare("SELECT subject_id FROM knowledge_work WHERE subject_kind='source'").all(),
    ).toEqual([{ subject_id: "recent-skew" }]);
    expect(db.prepare("SELECT first_received_at FROM source_inventories").get()).toEqual({
      first_received_at: now,
    });
  });
  it("uses the configured recent window without swallowing older imports", async () => {
    createSourceInventoryTables(db);
    settings = resolveBrainSettings({
      bootstrap: { enabled: false },
      knowledge: { recentWindowDays: 1 },
    });
    inventorySource("two-days-old", now - 2 * 86_400_000);
    await engine.tick();
    expect(
      db.prepare("SELECT 1 FROM knowledge_work WHERE subject_kind='source'").get(),
    ).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS count FROM source_inventory_documents").get()).toEqual({
      count: 1,
    });
  });
});

it("keeps untouched eligible claims pending, and as they were, after a partial page save", async () => {
  source();
  const markdown =
    '<claim id="first" refs="source:input">The workshop is on Friday.</claim>\n<claim id="second" refs="source:input">Venue provisional.</claim>';
  await service.save({
    id: "partial",
    kind: "wiki",
    title: "Partial review",
    markdown,
    expectedRevision: 0,
    inputVersions: { "source:input": "v1" },
    metadata: { nextReviewAt: now },
  });
  db.exec("DELETE FROM knowledge_changes");
  await engine.tick();
  const batch = batchFor("partial");
  const first = (await engine.next(batch.id, batch.runId)).items.find(
    (item) => item.id === "partial",
  )!;
  expect(first.pendingClaimIds).toEqual(["first", "second"]);
  const changed = markdown.replace("The workshop is on Friday.", "The workshop is on Saturday.");
  await engine.saveNode(
    batch.id,
    batch.runId,
    first.id,
    first.inputFingerprint,
    {
      id: "partial",
      kind: "wiki",
      title: "Partial review",
      markdown: changed,
      expectedRevision: first.node!.revision,
      inputVersions: { "source:input": "v1" },
    },
    [],
  );
  const next = await engine.next(batch.id, batch.runId);
  expect(next.done).toBe(false);
  const second = next.items.find((item) => item.id === "partial")!;
  expect(second.pendingClaimIds).toEqual(["second"]);
  // The save carried the untouched claim's dependencies through unchanged, so
  // it keeps its state and does not make the page stale.
  expect(second.node!.readOnly.claims.find((claim) => claim.id === "second")!.verification).toBe(
    "unverified",
  );
  expect(getKnowledgeNode(db, "partial")!.validity).toBe("current");
  await engine.saveNode(
    batch.id,
    batch.runId,
    second.id,
    second.inputFingerprint,
    {
      id: "partial",
      kind: "wiki",
      title: "Partial review",
      markdown: changed,
      expectedRevision: second.node!.revision,
      inputVersions: { "source:input": "v1" },
    },
    ["second"],
    {
      batchId: batch.id,
      runId: batch.runId,
      placementLibrary: { collection: "wiki", revision: 0 },
    },
    { status: "standalone", reason: "Self-contained workshop reference." },
  );
  expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
  expect(
    db
      .prepare(
        "SELECT claim_id,status FROM knowledge_claim_outcomes WHERE batch_id=? AND input_fingerprint=? ORDER BY claim_id",
      )
      .all(batch.id, first.inputFingerprint),
  ).toEqual([
    { claim_id: "first", status: "changed" },
    { claim_id: "second", status: "deferred" },
  ]);
  expect(
    db
      .prepare(
        "SELECT status FROM knowledge_claim_outcomes WHERE batch_id=? AND input_fingerprint=? AND claim_id='second'",
      )
      .get(batch.id, second.inputFingerprint),
  ).toEqual({ status: "unchanged" });
});

it("marks a still-pending claim stale when a partial save moves its recorded input version", async () => {
  source();
  const markdown =
    '<claim id="first" refs="source:input">The workshop is on Friday.</claim>\n<claim id="second" refs="source:input">Venue provisional.</claim>';
  await service.save({
    id: "refreshed",
    kind: "wiki",
    title: "Refreshed review",
    markdown,
    expectedRevision: 0,
    inputVersions: { "source:input": "v1" },
  });
  db.exec("DELETE FROM knowledge_changes");
  source("input", "v2", "The workshop is on Saturday. Venue provisional.");
  await engine.tick();
  const batch = batchFor("input");
  const discovery = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
  await engine.completeSource(batch.id, batch.runId, discovery.id, discovery.inputFingerprint);
  const offered = (await engine.next(batch.id, batch.runId)).items.find(
    (item) => item.id === "refreshed",
  )!;
  expect(offered.pendingClaimIds).toEqual(["first", "second"]);
  const v2 = service.reference("source:input").revision;
  await engine.saveNode(
    batch.id,
    batch.runId,
    offered.id,
    offered.inputFingerprint,
    {
      id: "refreshed",
      kind: "wiki",
      title: "Refreshed review",
      markdown: markdown.replace("Friday", "Saturday"),
      expectedRevision: offered.node!.revision,
      inputVersions: { "source:input": v2 },
    },
    ["first"],
  );
  // The new version map reached the unreviewed claim too: it is stale until reviewed.
  expect(
    db
      .prepare(
        "SELECT verification FROM knowledge_claims WHERE node_id='refreshed' AND id='second'",
      )
      .get(),
  ).toEqual({ verification: "stale" });
  expect(getKnowledgeNode(db, "refreshed")!.validity).toBe("stale");
});

describe("claims resting on a source excluded from the Brain", () => {
  function session(revision: string) {
    db.prepare(
      `INSERT INTO documents VALUES('session','assistant-log:desk',?,?,'Planning session',?,?) ON CONFLICT(id) DO UPDATE SET content_hash=excluded.content_hash,content=excluded.content`,
    ).run(
      revision,
      `The session chose the north hall (${revision}).`,
      new Date(now).toISOString(),
      new Date(now).toISOString(),
    );
    recordKnowledgeSourceChange(db, { documentId: "session", contentHash: revision }, now);
    advanceKnowledgeCascade(db, 100, now);
  }
  const markdown =
    '<claim id="fact" refs="source:input">The workshop begins Friday.</claim>\n<claim id="log" refs="source:session">The session chose the north hall.</claim>';
  const page = (expectedRevision: number) => ({
    id: "mixed",
    kind: "wiki" as const,
    title: "Workshop planning",
    markdown,
    expectedRevision,
    inputVersions: {
      "source:input": service.reference("source:input").revision,
      "source:session": service.reference("source:session").revision,
    },
  });
  const outcomes = (batchId: string) =>
    db
      .prepare(
        "SELECT claim_id,status FROM knowledge_claim_outcomes WHERE batch_id=? AND node_id='mixed' ORDER BY claim_id,status",
      )
      .all(batchId);
  beforeEach(async () => {
    source();
    session("s1");
    await service.save({ ...page(0), metadata: { nextReviewAt: now } });
    db.exec("DELETE FROM knowledge_changes");
    settings = resolveBrainSettings({
      bootstrap: { enabled: false },
      excludedSources: ["assistant-log"],
    });
  });

  it("are kept as they are rather than offered for review while their references are unchanged", async () => {
    await engine.tick();
    const batch = batchFor("mixed");
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "mixed",
    )!;
    expect(offered.pendingClaimIds).toEqual(["fact"]);
    expect(outcomes(batch.id)).toEqual([
      { claim_id: "fact", status: "pending" },
      { claim_id: "log", status: "skipped" },
    ]);
    // Reviewing the readable claim settles the page; the other claim survives untouched.
    await engine.saveNode(
      batch.id,
      batch.runId,
      offered.id,
      offered.inputFingerprint,
      page(offered.node!.revision),
      ["fact"],
      {
        batchId: batch.id,
        runId: batch.runId,
        placementLibrary: { collection: "wiki", revision: 0 },
      },
      { status: "standalone", reason: "Self-contained workshop reference." },
    );
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    expect(getKnowledgeNode(db, "mixed")!.markdown).toBe(markdown);
    expect(getKnowledgeNode(db, "mixed")!.validity).toBe("current");
  });

  it("are offered when their own excluded source changed", async () => {
    session("s2");
    await engine.tick();
    const batch = batchFor("mixed");
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "mixed",
    )!;
    expect(offered.pendingClaimIds).toContain("log");
    expect(outcomes(batch.id)).not.toContainEqual({ claim_id: "log", status: "skipped" });
  });

  it("are offered as usual once the source is no longer excluded", async () => {
    settings = resolveBrainSettings({ bootstrap: { enabled: false } });
    await engine.tick();
    const batch = batchFor("mixed");
    const offered = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "mixed",
    )!;
    expect(offered.pendingClaimIds).toEqual(["fact", "log"]);
  });
});

it("never offers an observation for repair when its evidence changes, and leaves it unrewritten", async () => {
  source();
  createObservation(
    db,
    {
      id: "past-observation",
      createdByRun: "fixture",
      summary: "The workshop is on Friday.",
      citations: ["input"],
    },
    now,
  );
  convertKnowledgeOwner(db, "observation", "past-observation", now);
  await service.save({
    id: "past-observation",
    ownerId: "past-observation",
    kind: "observation",
    title: "The workshop is on Friday.",
    markdown: '<claim id="fact" refs="source:input">The workshop is on Friday.</claim>',
    expectedRevision: 1,
    inputVersions: { "source:input": "v1" },
  });
  await wiki("durable", "source:input", "The workshop is on Friday.");
  transitionObservation(db, "past-observation", { state: "shipped" }, now);
  const snapshot = getObservation(db, "past-observation")!;
  db.exec("DELETE FROM knowledge_changes");
  source("input", "v2", "The workshop is on Saturday.");
  await engine.tick();
  const batch = batchFor("input");
  const discovery = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
  await engine.completeSource(batch.id, batch.runId, discovery.id, discovery.inputFingerprint);
  const offered = await engine.next(batch.id, batch.runId);
  expect(offered.items.map((item) => item.id)).toContain("durable");
  expect(offered.items.map((item) => item.id)).not.toContain("past-observation");
  expect(getObservation(db, "past-observation")).toEqual(snapshot);
  expect(getKnowledgeNode(db, "past-observation")?.markdown).toBe(
    '<claim id="fact" refs="source:input">The workshop is on Friday.</claim>',
  );
});

describe("durable discovery input context", () => {
  it.each(["changed", "withdrawn", "excluded"] as const)(
    "rejects uncited discovery context %s while the verifier is paused",
    async (change) => {
      source("original");
      await wiki("project", "source:original");
      db.prepare("DELETE FROM knowledge_changes").run();
      source("selected");
      if (change === "excluded")
        db.exec("UPDATE documents SET source_id='secondary:archive' WHERE id='selected'");
      await engine.tick();
      const batch = batchFor("selected");
      const first = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === "source:selected",
      )!;
      await engine.completeSource(
        batch.id,
        batch.runId,
        first.id,
        first.inputFingerprint,
        false,
        undefined,
        ["project"],
      );
      const offered = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === "project",
      )!;
      expect(offered.inputVersions["source:selected"]).toBe("v1");
      const before = getKnowledgeNode(db, "project");
      let enter!: () => void, release!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      const paused = new Promise<void>((resolve) => {
        release = resolve;
      });
      service.deps.getEntailmentVerifier = async () => ({
        verify: async () => {
          enter();
          await paused;
          return { label: "entailment", probability: 1 };
        },
        dispose() {},
      });
      const saving = engine.saveNode(
        batch.id,
        batch.runId,
        "project",
        offered.inputFingerprint,
        {
          id: "project",
          kind: "wiki",
          title: "Project",
          markdown: '<claim id="fact" refs="source:original">The workshop begins Friday.</claim>',
          expectedRevision: offered.node!.revision,
          // The newly selected context is deliberately absent from all citations.
          inputVersions: { "source:original": "v1" },
        },
        offered.pendingClaimIds,
      );
      await entered;
      if (change === "excluded") settings = { ...settings, excludedSources: ["secondary"] };
      else if (change === "changed")
        db.exec("UPDATE documents SET content_hash='v2' WHERE id='selected'");
      else db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='selected'");
      const rejected = expect(saving).rejects.toMatchObject({ code: "revision_conflict" });
      release();
      await rejected;
      expect(getKnowledgeNode(db, "project")).toEqual(before);
      expect(
        listKnowledgeFrontier(db, batch.id).find(
          (item) => item.nodeId === "project" && item.inputFingerprint === offered.inputFingerprint,
        )?.status,
      ).toBe("offered");
    },
  );

  it.each(["changed", "deleted", "removed", "excluded"] as const)(
    "refuses an offered snapshot after a selected source is %s",
    async (change) => {
      source("original");
      await wiki("project", "source:original");
      db.prepare("DELETE FROM knowledge_changes").run();
      source("selected");
      if (change === "excluded")
        db.exec("UPDATE documents SET source_id='secondary:archive' WHERE id='selected'");
      await engine.tick();
      const batch = batchFor("selected");
      const first = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === "source:selected",
      )!;
      await engine.completeSource(
        batch.id,
        batch.runId,
        first.id,
        first.inputFingerprint,
        false,
        undefined,
        ["project"],
      );
      const offered = (await engine.next(batch.id, batch.runId)).items.find(
        (item) => item.id === "project",
      )!;
      expect(offered.inputVersions["source:selected"]).toBe("v1");
      if (change === "excluded") settings = { ...settings, excludedSources: ["secondary"] };
      else if (change === "changed")
        db.prepare("UPDATE documents SET content_hash='v2' WHERE id='selected'").run();
      else if (change === "deleted")
        db.prepare(
          "UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='selected'",
        ).run();
      else {
        db.exec("CREATE TABLE removed_sources(id TEXT PRIMARY KEY)");
        db.prepare("INSERT INTO removed_sources VALUES('fictional')").run();
      }
      expect(() => engine.maintenanceInputs(batch.id, batch.runId, "project")).toThrow(
        /inputs changed/,
      );
    },
  );

  it("omits dormant and newly excluded selections from the offer and paged inputs", async () => {
    source("original");
    await wiki("project", "source:original");
    // An earlier run settled discovery but abandoned the page repair.
    source("hidden", "private-revision");
    db.prepare(
      "INSERT INTO knowledge_discovery_targets VALUES('hidden','private-revision','project',?)",
    ).run(now);
    db.exec(`UPDATE documents SET source_id='secondary:archive' WHERE id='hidden';
      INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
      VALUES('hidden','private-revision','project',1,'fact','subject_update')`);
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "hidden",
        inputRevision: "private-revision",
        phase: "interpretation",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "considered",
      },
      now,
    );
    settings = { ...settings, excludedSources: ["secondary"] };
    source("dormant");
    db.prepare("INSERT INTO knowledge_discovery_targets VALUES('dormant','v1','project',?)").run(
      now,
    );
    db.prepare("DELETE FROM knowledge_changes").run();
    source("selected");
    await engine.tick();
    const batch = batchFor("selected");
    const first = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "source:selected",
    )!;
    await engine.completeSource(
      batch.id,
      batch.runId,
      first.id,
      first.inputFingerprint,
      false,
      undefined,
      ["project"],
    );
    const repair = (await engine.next(batch.id, batch.runId)).items.find(
      (item) => item.id === "project",
    )!;
    expect(repair.inputVersions["source:selected"]).toBe("v1");
    expect(repair.inputVersions["source:dormant"]).toBeUndefined();
    expect(repair.inputVersions["source:original"]).toBe("v1");
    expect(repair.inputVersions["source:hidden"]).toBeUndefined();
    expect(repair.reconciliation).toBeUndefined();
    const page = engine.maintenanceInputs(batch.id, batch.runId, "project");
    expect(page.inputVersions).toEqual(repair.inputVersions);
    expect(service.fetch("project", true)!.markdown).not.toContain("selected");
  });
});

it("refreshes changed parent topology and retains a successor review when a link changes during verification", async () => {
  source();
  await wiki("parent");
  await wiki("child");
  db.exec("DELETE FROM knowledge_changes");
  setKnowledgeLink(
    db,
    { fromId: "child", toId: "parent", kind: "part_of", fromRevision: 1, toRevision: 1 },
    undefined,
    now,
  );
  await engine.tick();
  const batch = batchFor("parent");
  expect(batch).toBeDefined();
  const first = (await engine.next(batch.id, batch.runId)).items.find(
    (item) => item.id === "parent",
  )!;
  expect(first.review).toBe(true);
  expect(first.inputVersions["organization:parent"]).toEqual(expect.any(String));
  let mutated = false;
  service.deps.getEntailmentVerifier = async () => ({
    async verify() {
      if (!mutated) {
        mutated = true;
        setKnowledgeLink(
          db,
          {
            fromId: "child",
            toId: "parent",
            kind: "part_of",
            fromRevision: 1,
            toRevision: 1,
            remove: true,
          },
          undefined,
          now,
        );
      }
      return { label: "entailment" as const, probability: 1 };
    },
    dispose() {},
  });
  const proposal = (item: typeof first) => ({
    id: "parent",
    kind: "wiki" as const,
    title: "parent",
    markdown: item.node!.markdown,
    expectedRevision: item.node!.revision,
    inputVersions: item.inputVersions,
  });
  await expect(
    engine.saveNode(
      batch.id,
      batch.runId,
      "parent",
      first.inputFingerprint,
      proposal(first),
      first.pendingClaimIds,
    ),
  ).rejects.toMatchObject({ code: "revision_conflict" });
  expect(getKnowledgeNode(db, "parent")?.revision).toBe(1);
  expect(
    db
      .prepare(
        "SELECT 1 FROM knowledge_work WHERE subject_id='parent' AND reason='review' AND status='pending'",
      )
      .get(),
  ).toBeDefined();
  const refreshed = (await engine.next(batch.id, batch.runId)).items.find(
    (item) => item.id === "parent",
  )!;
  expect(refreshed.inputFingerprint).not.toBe(first.inputFingerprint);
  await engine.saveNode(
    batch.id,
    batch.runId,
    "parent",
    refreshed.inputFingerprint,
    proposal(refreshed),
    refreshed.pendingClaimIds,
    {
      batchId: batch.id,
      runId: batch.runId,
      placementLibrary: { collection: "wiki", revision: 0 },
    },
    { status: "standalone", reason: "Self-contained workshop reference." },
  );
  expect(getKnowledgeNode(db, "parent")?.revision).toBe(2);
  expect(getKnowledgeNode(db, "parent")?.markdown).toContain('refs="source:input"');
});

it.each([
  { available: true, coalesce: false, oversized: false },
  { available: false, coalesce: false, oversized: false },
  { available: true, coalesce: true, oversized: false },
  { available: true, coalesce: false, oversized: true },
])(
  "records source urgency through engine intake ($available, coalesce=$coalesce, oversized=$oversized)",
  async ({ available, coalesce, oversized }) => {
    createKnowledgeDecisionTable(db);
    source("urgency-source", "v1", "The reserved workshop starts tomorrow.");
    if (coalesce)
      await writeGate["knowledge.enqueue"](
        {
          id: "earlier-work",
          subjectId: "urgency-source",
          subjectKind: "source",
          reason: "change",
          inputRevision: "v1",
          tier: "immediate",
          dueAt: now - 1,
        },
        now - 1,
      );
    const decision: DecisionCapability = {
      modelId: "scripted",
      dispose() {},
      async decide(request) {
        if (oversized) throw new DecisionHttpError(413, "input too large");
        return {
          model: "scripted",
          answers: Object.fromEntries(
            Object.keys(request.questions).map((key) => [
              key,
              { type: "score" as const, score: 1 },
            ]),
          ),
        };
      },
    };
    engine = new KnowledgeEngine({
      db,
      writeGate,
      service,
      getSettings: () => settings,
      clock: () => now,
      log,
      idGen: () => String(++serial),
      decisions: {
        getDecision: () => (available ? decision : null),
        log,
        recordSpend: async () => {},
        record: async (entry) =>
          recordKnowledgeDecision(db, { ...entry, id: entry.id ?? `audit_${++serial}` }, now),
      },
    });
    await engine.tick();
    const row = db
      .prepare<[], { id: string; workId: string }>(
        "SELECT id,work_id AS workId FROM knowledge_decisions WHERE purpose='urgency'",
      )
      .get()!;
    expect(row.workId).toBeTruthy();
    const scored = available && !oversized;
    expect(readKnowledgeDecisionAudit(db, row.id)).toMatchObject({
      score: scored ? 0.5 : null,
      scheduling: {
        status: "scheduled",
        // Both missing scores default to routine. Only an absent role waits for a retry.
        applied: { tier: coalesce ? "immediate" : scored ? "soon" : "routine" },
        awaitingVerdict: !available,
      },
      input: available
        ? {
            availability: "available",
            request: {
              state: {
                documentId: "urgency-source",
                content: "The reserved workshop starts tomorrow.",
              },
            },
          }
        : { availability: "unavailable", request: null, response: null },
    });
    if (coalesce) expect(row.workId).toBe("earlier-work");
  },
);

it.each([
  ["doc_annotation", "none"],
  ["person_annotation", "none"],
  ["doc_annotation", "reactivated"],
  ["person_annotation", "reactivated"],
  ["doc_annotation", "revised"],
  ["person_annotation", "revised"],
] as const)(
  "settles historical %s with dependent traversal and an atomic lifecycle fence (race=%s)",
  async (kind, race) => {
    createAnnotationStorageTables(db);
    createPersonAnnotationStorageTables(db);
    source();
    const table = kind === "doc_annotation" ? "doc_annotations" : "person_annotations";
    const subject = kind === "doc_annotation" ? "doc_id" : "person_id";
    db.prepare(
      `INSERT INTO ${table}(id,${subject},claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(
      "retired-note",
      "input",
      "schedule",
      "The workshop begins Friday.",
      "input",
      "The workshop begins Friday.",
      0.8,
      "fixture",
      now,
    );
    convertKnowledgeOwner(db, kind, "retired-note", now);
    await service.save({
      id: "retired-note",
      ownerId: "retired-note",
      kind,
      title: "schedule",
      markdown: '<claim id="fact" refs="source:input">The workshop begins Friday.</claim>',
      expectedRevision: 1,
      inputVersions: { "source:input": "v1" },
    });
    await wiki("dependent", "annotation:retired-note#claim:fact");
    db.prepare(
      `UPDATE ${table} SET invalidated_at=?,superseded_by='replacement' WHERE id='retired-note'`,
    ).run(now);
    const ownerBefore = db.prepare(`SELECT * FROM ${table} WHERE id='retired-note'`).get();
    db.exec("DELETE FROM knowledge_changes");
    source("input", "v2", "The workshop begins Saturday.");
    await engine.tick();
    const batch = batchFor("input");
    const discovery = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    await engine.completeSource(batch.id, batch.runId, discovery.id, discovery.inputFingerprint);
    if (race !== "none") {
      const settle = writeGate["knowledge.settleFrontier"];
      vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementation(async (input, at) => {
        if (input.historicalOwnerRevision !== undefined) {
          if (race === "reactivated")
            db.prepare(
              `UPDATE ${table} SET invalidated_at=NULL,superseded_by=NULL WHERE id='retired-note'`,
            ).run();
          else
            db.prepare(
              "UPDATE knowledge_nodes SET revision=revision+1 WHERE id='retired-note'",
            ).run();
        }
        return settle(input, at);
      });
      await expect(engine.next(batch.id, batch.runId)).rejects.toThrow("lifecycle changed");
      expect(
        listKnowledgeFrontier(db, batch.id).find((item) => item.nodeId === "retired-note")?.status,
      ).not.toBe("skipped");
      return;
    }
    const offered = await engine.next(batch.id, batch.runId);
    expect(offered.items.map((item) => item.id)).toContain("dependent");
    expect(offered.items.map((item) => item.id)).not.toContain("retired-note");
    expect(
      listKnowledgeFrontier(db, batch.id).find((item) => item.nodeId === "retired-note")?.status,
    ).toBe("skipped");
    expect(db.prepare(`SELECT * FROM ${table} WHERE id='retired-note'`).get()).toEqual(ownerBefore);
    expect(service.reference("annotation:retired-note#claim:fact")).toMatchObject({
      stale: true,
      verified: false,
    });
  },
);

it("does not let historical annotations consume the bounded review nomination window", async () => {
  createAnnotationStorageTables(db);
  source();
  db.prepare(
    `INSERT INTO doc_annotations(id,doc_id,claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at,invalidated_at)
    VALUES('a-retired','input','schedule','The workshop begins Friday.','input','The workshop begins Friday.',0.8,'fixture',?,?)`,
  ).run(now, now);
  convertKnowledgeOwner(db, "doc_annotation", "a-retired", now);
  await wiki("z-live");
  db.prepare(
    "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.nextReviewAt',?) WHERE id IN ('a-retired','z-live')",
  ).run(now - 1);
  db.exec("DELETE FROM knowledge_changes");
  settings = { ...settings, knowledge: { ...settings.knowledge, maxReviewsPerTick: 1 } };
  await engine.tick();
  expect(db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all()).toEqual([
    { subject_id: "z-live" },
  ]);
});

it.each([false, true])(
  "settles an archived loop with dependents and refuses concurrent restoration (race=%s)",
  async (race) => {
    source();
    const loop = createOpenLoop(
      db,
      {
        id: "archived-task",
        createdByRun: "fixture",
        title: "Prepare the workshop",
        description: "The workshop begins Friday.",
        docs: ["input"],
        confidence: 0.8,
        importance: 0.4,
      },
      now,
    );
    convertKnowledgeOwner(db, "loop", loop.id, now);
    await service.save({
      id: loop.id,
      ownerId: loop.id,
      kind: "loop",
      title: loop.title,
      markdown: '<claim id="fact" refs="source:input">The workshop begins Friday.</claim>',
      expectedRevision: 1,
      inputVersions: { "source:input": "v1" },
    });
    await wiki("dependent", "loop:archived-task#claim:fact");
    retireLoop(db, loop, "done", now);
    db.prepare("DELETE FROM open_loops WHERE id=?").run(loop.id);
    const historical = db.prepare("SELECT * FROM retired_loops WHERE id=?").get(loop.id);
    db.exec("DELETE FROM knowledge_changes");
    source("input", "v2", "The workshop begins Saturday.");
    await engine.tick();
    const batch = batchFor("input");
    const discovery = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
    await engine.completeSource(batch.id, batch.runId, discovery.id, discovery.inputFingerprint);
    if (race) {
      const settle = writeGate["knowledge.settleFrontier"];
      vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementation(async (input, at) => {
        if (input.historicalOwnerRevision !== undefined)
          createOpenLoop(db, { ...loop, createdByRun: "restore" }, now);
        return settle(input, at);
      });
      await expect(engine.next(batch.id, batch.runId)).rejects.toThrow("lifecycle changed");
      expect(
        listKnowledgeFrontier(db, batch.id).find((item) => item.nodeId === loop.id)?.status,
      ).not.toBe("skipped");
    } else {
      const offered = await engine.next(batch.id, batch.runId);
      expect(offered.items.map((item) => item.id)).toContain("dependent");
      expect(offered.items.map((item) => item.id)).not.toContain(loop.id);
      expect(
        listKnowledgeFrontier(db, batch.id).find((item) => item.nodeId === loop.id)?.status,
      ).toBe("skipped");
      expect(db.prepare("SELECT * FROM retired_loops WHERE id=?").get(loop.id)).toEqual(historical);
    }
  },
);

it("excludes archived loops before the bounded review nomination window", async () => {
  source();
  const loop = createOpenLoop(
    db,
    {
      id: "a-archived",
      createdByRun: "fixture",
      title: "Prepare supplies",
      docs: ["input"],
      confidence: 0.8,
      importance: 0.4,
    },
    now,
  );
  convertKnowledgeOwner(db, "loop", loop.id, now);
  retireLoop(db, loop, "done", now);
  db.prepare("DELETE FROM open_loops WHERE id=?").run(loop.id);
  await wiki("z-live");
  db.prepare(
    "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.nextReviewAt',?) WHERE id IN ('a-archived','z-live')",
  ).run(now - 1);
  db.exec("DELETE FROM knowledge_changes");
  settings = { ...settings, knowledge: { ...settings.knowledge, maxReviewsPerTick: 1 } };
  await engine.tick();
  expect(db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all()).toEqual([
    { subject_id: "z-live" },
  ]);
});

async function coverIncompleteSearch() {
  source();
  await engine.tick();
  const batch = batchFor("input");
  const input = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
  const boundary = new Date(now).toISOString();
  await engine.completeSource(
    batch.id,
    batch.runId,
    input.id,
    input.inputFingerprint,
    false,
    undefined,
    [],
    boundary,
  );
  await engine.next(batch.id, batch.runId);
  return boundary;
}

it("keeps incomplete-search source coverage and releases its reconsideration only after publication", async () => {
  const boundary = await coverIncompleteSearch();
  const coverage = () =>
    db
      .prepare(
        "SELECT status,retrieval_boundary,retrieval_reconsidered FROM knowledge_discovery_coverage WHERE subject_id='input' AND phase='organization'",
      )
      .get();
  expect(coverage()).toEqual({
    status: "considered",
    retrieval_boundary: boundary,
    retrieval_reconsidered: 0,
  });
  await engine.tick();
  expect(coverage()).toEqual({
    status: "considered",
    retrieval_boundary: boundary,
    retrieval_reconsidered: 0,
  });
  publishedRetrievalBoundary = boundary;
  await engine.tick();
  expect(coverage()).toMatchObject({ retrieval_boundary: null, retrieval_reconsidered: 1 });
  const retry = batchFor("input");
  const review = (await engine.next(retry.id, retry.runId)).items.find(
    (item) => item.source?.id === "input",
  )!;
  expect(review.completionRequirements).toEqual({ requiredPhases: ["organization"] });
  const complete = (phases: Array<"organization">) =>
    engine.completeSource(retry.id, retry.runId, review.id, review.inputFingerprint, false, phases);
  await expect(complete([])).rejects.toThrow(/organization still requires review/u);
  await complete(["organization"]);
  expect(
    db
      .prepare(
        "SELECT reconsider_at FROM knowledge_discovery_coverage WHERE subject_id='input' AND phase='organization'",
      )
      .get(),
  ).toEqual({ reconsider_at: null });
});

it.each(["during offer", "before completion", "at commit"])(
  "requires a fresh offer when incomplete search publishes %s",
  async (when) => {
    const boundary = await coverIncompleteSearch();
    enqueueKnowledgeWork(
      db,
      {
        id: "overlapping-review",
        subjectId: "input",
        subjectKind: "source",
        inputRevision: "v1",
        reason: "review",
        tier: "routine",
        dueAt: now,
      },
      now,
    );
    await engine.tick();
    const batch = batchFor("input");
    const offer = async () =>
      (await engine.next(batch.id, batch.runId)).items.find((item) => item.source?.id === "input")!;
    const before = listKnowledgeFrontier(db, batch.id).find(
      (item) => item.nodeId === "source:input",
    )!;
    const stale = () =>
      engine.completeSource(batch.id, batch.runId, before.nodeId, before.inputFingerprint);
    const publish = () =>
      writeGate["knowledge.reconsiderRetrieval"]({ publishedThrough: boundary, limit: 1 }, now);
    if (when === "during offer") {
      const deliver = writeGate["knowledge.frontierOutcome"];
      vi.spyOn(writeGate, "knowledge.frontierOutcome").mockImplementationOnce(async (...args) => {
        expect(await publish()).toBe(1);
        return deliver(...args);
      });
    } else {
      expect((await offer()).completionRequirements).toEqual({ requiredPhases: [] });
      if (when === "before completion") expect(await publish()).toBe(1);
      else {
        const settle = writeGate["knowledge.settleFrontier"];
        vi.spyOn(writeGate, "knowledge.settleFrontier").mockImplementationOnce(
          async (input, at) => {
            expect(await publish()).toBe(1);
            return settle(input, at);
          },
        );
      }
      await expect(stale()).rejects.toMatchObject({ code: "revision_conflict" });
    }
    const after = await offer();
    expect(after.inputFingerprint).not.toBe(before.inputFingerprint);
    expect(after.completionRequirements).toEqual({ requiredPhases: ["organization"] });
    await expect(stale()).rejects.toMatchObject({ code: "revision_conflict" });
    await engine.completeSource(batch.id, batch.runId, after.id, after.inputFingerprint, false, [
      "organization",
    ]);
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
    expect(await publish()).toBe(0);
  },
);

it("projects a queued canonical update before offering an owner revision", async () => {
  source();
  await engine.tick();
  const batch = batchFor("input");
  const offered = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
  createOpenLoop(
    db,
    {
      id: "pending-owner",
      createdByRun: batch.runId,
      title: "Prepare equipment",
      description: "The workshop begins Friday.",
      confidence: 0.8,
      importance: 0.5,
      docs: ["input"],
    },
    now,
  );
  await engine.completeSource(
    batch.id,
    batch.runId,
    offered.id,
    offered.inputFingerprint,
    false,
    ["interpretation", "organization", "conversion"],
    ["pending-owner"],
  );
  installKnowledgeOwnerTriggers(db);
  const before = getKnowledgeNode(db, "pending-owner")!.revision;
  updateOpenLoop(db, "pending-owner", { importance: 0.9 }, ++now);
  db.prepare(
    "INSERT INTO knowledge_owner_changes(kind,owner_id,operation,changed_at) VALUES('loop','unrelated-pending','update',?)",
  ).run(now);
  let view = await engine.next(batch.id, batch.runId);
  for (let pass = 0; pass < 10 && !view.items.some((item) => item.id === "pending-owner"); pass++)
    view = await engine.next(batch.id, batch.runId);
  const repair = view.items.find((item) => item.id === "pending-owner")!;
  expect(repair.node?.revision).toBeGreaterThan(before);
  expect(repair.node?.canonicalFields.importance).toBe(0.9);
  expect(
    db
      .prepare("SELECT owner_id FROM knowledge_owner_changes WHERE owner_id='unrelated-pending'")
      .get(),
  ).toEqual({ owner_id: "unrelated-pending" });
  db.prepare("DELETE FROM knowledge_owner_changes WHERE owner_id='unrelated-pending'").run();
  expect(await writeGate["knowledge.syncOwners"](10, ++now)).toMatchObject({ updatedNodeIds: [] });
  expect(getKnowledgeNode(db, "pending-owner")!.revision).toBe(repair.node!.revision);
  expect(() =>
    engine.preflightSaveNode(batch.id, batch.runId, repair.id, repair.inputFingerprint),
  ).not.toThrow();
  updateOpenLoop(db, "pending-owner", { importance: 0.6 }, ++now);
  await writeGate["knowledge.syncOwners"](1, ++now, "pending-owner");
  expect(() =>
    engine.preflightSaveNode(batch.id, batch.runId, repair.id, repair.inputFingerprint),
  ).toThrow("Frontier inputs changed");
});

it("does not nominate accepted outcome policy again for unrelated person rubric changes", async () => {
  source();
  settings.annotations.recordCheck = "enforce";
  createOpenLoop(
    db,
    {
      id: "accepted-outcome",
      title: "Prepare the observatory map",
      description: "Print the map for the open evening.",
      createdByRun: "run",
      docs: ["input"],
      importance: 0.3,
      confidence: 0.8,
    },
    now,
  );
  convertKnowledgeOwner(db, "loop", "accepted-outcome", now);
  db.prepare(
    "INSERT INTO knowledge_outcome_assessments(owner_id,policy,fingerprint,decision_id,review_batch_id,status,retry_at,updated_at) VALUES(?,?,?,?,NULL,'pass',0,?)",
  ).run(
    "accepted-outcome",
    JSON.stringify(["record-value-v15", "enforce", "scripted"]),
    "accepted-fingerprint",
    "accepted-decision",
    now,
  );
  db.exec("DELETE FROM knowledge_changes; DELETE FROM knowledge_work");
  await engine.tick();
  expect(db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all()).toEqual(
    [],
  );
});

it("nominates untouched old-policy outcomes within the existing review limit and respects attempt backoff", async () => {
  source();
  settings.annotations.recordCheck = "enforce";
  settings.knowledge.maxReviewsPerTick = 1;
  for (const id of ["policy-a", "policy-b"]) {
    createOpenLoop(
      db,
      {
        id,
        title: "Check the calibration",
        description: "The workshop begins Friday.",
        createdByRun: "run",
        docs: ["input"],
        importance: 0.3,
        confidence: 0.8,
      },
      now,
    );
    convertKnowledgeOwner(db, "loop", id, now);
  }
  db.exec("DELETE FROM knowledge_changes; DELETE FROM knowledge_work");
  await engine.tick();
  const reviews = db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all();
  expect(reviews).toHaveLength(1);
  expect(
    getKnowledgeNode(db, (reviews[0] as { subject_id: string }).subject_id)?.metadata.reviewReason,
  ).toBe("outcome_policy_revalidation");
  const other =
    (reviews[0] as { subject_id: string }).subject_id === "policy-a" ? "policy-b" : "policy-a";
  const fence = captureOutcomeWriteFence(db, other, ["input"]);
  recordOutcomeAssessmentAttempt(
    db,
    {
      fence,
      receipt: makeOutcomeAssessment(
        outcomeRecordPolicyKey("enforce", "scripted", BRAIN_DEFAULTS.thresholds),
        outcomeProposal(getOpenLoop(db, other)!),
        fence.sources,
        "outage",
        null,
      ),
      status: "unavailable",
      retryAt: now + 60_000,
    },
    now,
  );
  await engine.tick();
  expect(
    db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all(),
  ).toHaveLength(1);
  now += 60_001;
  await engine.tick();
  expect(
    db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all(),
  ).toHaveLength(2);
});

it.each(["wiki", "root", "doc_annotation", "person_annotation"] as const)(
  "gradually nominates outdated positive %s proof without a relevance gate",
  async (kind) => {
    source();
    await wiki("proof-policy");
    db.prepare("UPDATE knowledge_nodes SET kind=? WHERE id='proof-policy'").run(kind);
    db.prepare(
      "UPDATE knowledge_claims SET verification='verified',verifier='prior-policy' WHERE node_id='proof-policy'",
    ).run();
    db.exec("DELETE FROM knowledge_changes; DELETE FROM knowledge_work");
    score = 0;
    await engine.tick();
    expect(db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all()).toEqual(
      [{ subject_id: "proof-policy" }],
    );
    expect(getKnowledgeNode(db, "proof-policy")?.metadata.reviewReason).toBe(
      "verifier_policy_revalidation",
    );
    expect(decisionStates).not.toContainEqual(expect.objectContaining({ id: "proof-policy" }));
    await engine.tick();
    expect(
      db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all(),
    ).toHaveLength(1);
  },
);

it.each(["wiki", "root", "doc_annotation", "person_annotation"] as const)(
  "does not nominate current or nonpositive %s proof as policy repair",
  async (kind) => {
    source();
    await wiki("proof-policy");
    db.prepare("UPDATE knowledge_nodes SET kind=? WHERE id='proof-policy'").run(kind);
    db.prepare(
      "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='proof-policy'",
    ).run(kind === "wiki" || kind === "root" ? CONTEXTUAL_VERIFIER : ANNOTATION_CONTEXT_VERIFIER);
    db.exec("DELETE FROM knowledge_changes; DELETE FROM knowledge_work");
    await engine.tick();
    expect(db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all()).toEqual(
      [],
    );
    db.exec(
      "UPDATE knowledge_claims SET verification='unverified',verifier='prior-policy' WHERE node_id='proof-policy'",
    );
    await engine.tick();
    expect(db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all()).toEqual(
      [],
    );
  },
);

it("bounds proof-policy nominations, skips outstanding work, and backs off completed unsuccessful attempts", async () => {
  source();
  settings.knowledge.maxReviewsPerTick = 1;
  for (const id of ["proof-a", "proof-b", "proof-c"]) await wiki(id);
  db.exec(
    "UPDATE knowledge_claims SET verification='verified',verifier=NULL; DELETE FROM knowledge_changes; DELETE FROM knowledge_work",
  );
  await engine.tick();
  expect(
    db
      .prepare("SELECT subject_id FROM knowledge_work WHERE reason='review' ORDER BY subject_id")
      .all(),
  ).toEqual([{ subject_id: "proof-a" }]);
  await engine.tick();
  expect(
    db
      .prepare("SELECT subject_id FROM knowledge_work WHERE reason='review' ORDER BY subject_id")
      .all(),
  ).toEqual([{ subject_id: "proof-a" }, { subject_id: "proof-b" }]);
  db.prepare(
    "UPDATE knowledge_work SET status='completed',updated_at=? WHERE subject_id='proof-a'",
  ).run(now);
  await engine.tick();
  expect(
    db
      .prepare("SELECT subject_id FROM knowledge_work WHERE reason='review' ORDER BY subject_id")
      .all(),
  ).toEqual([{ subject_id: "proof-a" }, { subject_id: "proof-b" }, { subject_id: "proof-c" }]);
  await engine.tick();
  expect(db.prepare("SELECT COUNT(*) n FROM knowledge_work WHERE reason='review'").get()).toEqual({
    n: 3,
  });
  now += Math.max(60_000, settings.knowledge.soonDelayMs) + 1;
  await engine.tick();
  expect(
    db
      .prepare(
        "SELECT COUNT(*) n FROM knowledge_work WHERE reason='review' AND subject_id='proof-a'",
      )
      .get(),
  ).toEqual({ n: 2 });
});

it("does not admit ordinary root reviews or historical annotations for proof-policy repair", async () => {
  createAnnotationStorageTables(db);
  source();
  for (const [id, invalidated, superseded] of [
    ["a-retired", now, null],
    ["b-superseded", null, "other"],
  ] as const) {
    db.prepare(
      `INSERT INTO doc_annotations(id,doc_id,claim_type,claim_text,evidence_doc_id,evidence_quote,confidence,created_by_run,created_at,invalidated_at,superseded_by)
      VALUES(?,'input','schedule','The workshop begins Friday.','input','The workshop begins Friday.',0.8,'fixture',?,?,?)`,
    ).run(id, now, invalidated, superseded);
    convertKnowledgeOwner(db, "doc_annotation", id, now);
  }
  await wiki("ordinary-root");
  db.exec("UPDATE knowledge_nodes SET kind='root' WHERE id='ordinary-root'");
  await wiki("z-active");
  db.exec(
    "UPDATE knowledge_claims SET verification='verified',verifier='prior-policy' WHERE node_id!='ordinary-root'; DELETE FROM knowledge_changes; DELETE FROM knowledge_work",
  );
  db.prepare(
    "UPDATE knowledge_nodes SET metadata_json=json_set(metadata_json,'$.nextReviewAt',?) WHERE id='ordinary-root'",
  ).run(now - 1);
  settings.knowledge.maxReviewsPerTick = 1;
  await engine.tick();
  expect(db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all()).toEqual([
    { subject_id: "z-active" },
  ]);
});

it("holds legacy candidate siblings before offering source work or buying decisions", async () => {
  for (const [index, id] of ["first", "second"].entries()) {
    db.prepare(
      "INSERT INTO documents(id,source_id,content_hash,content,title) VALUES(?,'fictional-source','v1','Equipment instructions','Equipment')",
    ).run(id);
    enqueueKnowledgeWork(
      db,
      {
        id: `work-${id}`,
        subjectId: id,
        subjectKind: "source",
        reason: "review",
        inputRevision: "v1",
        tier: "routine",
        dueAt: now,
      },
      now,
    );
    createKnowledgeBatch(
      db,
      {
        id: `batch-${id}`,
        runId: `run-${id}`,
        tier: "routine",
        work: [{ id: `work-${id}`, generation: 1, inputRevision: "v1" }],
        regionNodeIds: [`source:${id}`],
        frontier: [
          {
            nodeId: `source:${id}`,
            inputFingerprint: "v1",
            inputVersions: { [`source:${id}`]: "v1" },
            depth: 0,
          },
        ],
      },
      now + index,
    );
  }
  db.exec(`INSERT INTO knowledge_candidates(id,identity_key,title,scope,evidence_ids_json,status,created_at,updated_at)
    VALUES('shared-equipment','shared-equipment','Equipment','Equipment reference','["first","second"]','proposed',1,1);
    INSERT INTO knowledge_candidate_decision_work VALUES('shared-equipment',1,'work-first'),('shared-equipment',1,'work-second');`);
  expect(await engine.next("batch-second", "run-second")).toEqual({
    batchId: "batch-second",
    done: false,
    items: [],
  });
  expect(decisions).toBe(0);
  expect(listKnowledgeFrontier(db, "batch-second")[0]!.status).toBe("pending");
});

it.each(["open", "done", "missing"] as const)(
  "retained loop owners receive bounded contextual proof repair: %s",
  async (state) => {
    source();
    await wiki("loop-proof-policy");
    if (state !== "missing") {
      createOpenLoop(
        db,
        {
          id: "loop-proof-policy",
          title: "Prepare display",
          description: "Assembly proposed.",
          createdByRun: "seed",
          docs: ["input"],
          importance: 0.3,
          confidence: 0.8,
        },
        now,
      );
      if (state === "done") updateOpenLoop(db, "loop-proof-policy", { state: "done" }, now);
    }
    db.exec(
      "UPDATE knowledge_nodes SET kind='loop',owner_id='loop-proof-policy' WHERE id='loop-proof-policy'; UPDATE knowledge_claims SET verification='verified',verifier='entailment-verifier' WHERE node_id='loop-proof-policy'; DELETE FROM knowledge_changes; DELETE FROM knowledge_work",
    );
    score = 0;
    await engine.tick();
    const work = db.prepare("SELECT subject_id FROM knowledge_work WHERE reason='review'").all();
    expect(work).toEqual(state !== "missing" ? [{ subject_id: "loop-proof-policy" }] : []);
    if (state !== "missing")
      expect(getKnowledgeNode(db, "loop-proof-policy")?.metadata.reviewReason).toBe(
        "verifier_policy_revalidation",
      );
    expect(decisionStates).not.toContainEqual(expect.objectContaining({ id: "loop-proof-policy" }));
  },
);

it("leaves an owner a source discovery just created to that discovery, not a review of its own", async () => {
  settings = resolveBrainSettings({
    bootstrap: { enabled: false },
    knowledge: { soonDelay: "0s", routineDelay: "0s", maxSeeds: 1, maxFrontierNodes: 1 },
  });
  installKnowledgeOwnerTriggers(db);
  source("input", "v1", "Please confirm the rehearsal slot before Friday.");
  await engine.tick();
  const batch = batchFor("input");
  const offered = (await engine.next(batch.id, batch.runId)).items.find((item) => item.source)!;
  expect(
    writerHandlers["knowledge.canonicalMutation"](
      db,
      captureKnowledgeCanonicalFence(db, { batchId: batch.id, runId: batch.runId }),
      "cognition.openLoopCreate",
      [
        {
          id: "rehearsal",
          createdByRun: batch.runId,
          title: "Confirm the rehearsal slot",
          description: "Please confirm the rehearsal slot before Friday.",
          confidence: 0.9,
          importance: 0.7,
          docs: ["input"],
        },
        { runId: batch.runId, priors: [] },
        now,
      ],
    ),
  ).toMatchObject({ ok: true });
  // The loop is due for review at once, and a scheduler tick runs while the
  // discovery that created it is still in flight.
  await engine.tick();
  expect(
    db.prepare("SELECT 1 FROM knowledge_work WHERE subject_id='rehearsal'").get(),
  ).toBeUndefined();
  await engine.completeSource(batch.id, batch.runId, offered.id, offered.inputFingerprint);
  const view = await engine.next(batch.id, batch.runId);
  expect(view.interrupted).toBeUndefined();
  expect(view.items.map((item) => item.id)).toEqual(["rehearsal"]);
});

describe("rewrites of unread history", () => {
  const archived = Date.parse("2019-06-01T00:00:00Z");
  /** A document already stored before the Brain ran: no journal obligation. */
  function stored(id: string, at = archived) {
    source(id, "v1", "An invented archived workshop invoice.", at);
    db.exec("DELETE FROM knowledge_changes");
  }
  const work = () =>
    db
      .prepare(
        "SELECT subject_id,reason,status FROM knowledge_work WHERE subject_kind='source' ORDER BY subject_id",
      )
      .all();
  const read = (id: string) =>
    recordKnowledgeCoverage(
      db,
      {
        subjectId: id,
        inputRevision: "v1",
        phase: "organization",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "considered",
      },
      now,
    );

  it("leaves a rewrite of an unread old document to historical admission without asking urgency", async () => {
    stored("rewritten");
    source("rewritten", "v2", "An invented archived workshop invoice, renormalized.", archived);
    await engine.tick();
    expect(work()).toEqual([]);
    expect(decisions).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS count FROM knowledge_changes").get()).toEqual({
      count: 0,
    });
    // Historical admission reads it once the operator starts it.
    settings = resolveBrainSettings({ bootstrap: { enabled: true, horizon: "3650d" } });
    db.prepare(
      "INSERT INTO cognition_engine_state(key,value) VALUES('bootstrap_started_at',?)",
    ).run(String(now));
    await engine.tick();
    expect(work()).toEqual([{ subject_id: "rewritten", reason: "discovery", status: "batched" }]);
  });

  it("keeps first arrivals, recent edits and rewrites of read documents reactive", async () => {
    stored("edited");
    stored("read");
    // A first arrival is live whatever its date.
    source("late-arrival", "v1", "An invented letter delivered late.", archived);
    // The provider records an owner's edit within the recent window.
    source("edited", "v2", "An invented workshop note, edited today.", archived);
    db.prepare("UPDATE documents SET source_updated_at=? WHERE id='edited'").run(
      new Date(now).toISOString(),
    );
    // This one was already read at its earlier revision.
    read("read");
    source("read", "v2", "An invented archived workshop invoice, corrected.", archived);
    await engine.tick();
    expect(work()).toEqual([
      { subject_id: "edited", reason: "change", status: "batched" },
      { subject_id: "late-arrival", reason: "change", status: "batched" },
      { subject_id: "read", reason: "change", status: "batched" },
    ]);
  });

  it("retires reactive work a mass rewrite queued earlier, keeping live and read work", async () => {
    stored("backlog");
    source("backlog", "v2", "An invented archived workshop invoice, rewritten.", archived);
    stored("read");
    read("read");
    source("read", "v2", "An invented archived workshop invoice, corrected.", archived);
    stored("recent", now - 86_400_000);
    source("recent", "v2", "An invented workshop plan.", now - 86_400_000);
    db.exec("DELETE FROM knowledge_changes");
    // Queued as the engine did before rewrites of unread history were routed.
    for (const id of ["backlog", "read", "recent"])
      await writeGate["knowledge.enqueue"](
        {
          id: `kw-${id}`,
          subjectId: id,
          subjectKind: "source",
          reason: "change",
          inputRevision: readKnowledgeSourceRevision(db, id)!,
          tier: "soon",
          dueAt: now + 86_400_000,
        },
        now,
      );
    await engine.tick();
    expect(work()).toEqual([
      { subject_id: "read", reason: "change", status: "pending" },
      { subject_id: "recent", reason: "change", status: "pending" },
    ]);
  });
});

describe("urgency without a verdict", () => {
  let available: boolean, failing: boolean, asked: number;
  let oversized: boolean;
  beforeEach(() => {
    available = false;
    failing = false;
    oversized = false;
    asked = 0;
    const decision: DecisionCapability = {
      modelId: "scripted",
      dispose() {},
      async decide(request) {
        asked++;
        if (failing) throw new Error("decision backend unreachable");
        if (oversized && asked === 1) throw new DecisionHttpError(413, "input too large");
        return {
          model: "scripted",
          answers: Object.fromEntries(
            Object.keys(request.questions).map((key) => [
              key,
              { type: "score" as const, score: 1.8 },
            ]),
          ),
        };
      },
    };
    engine = new KnowledgeEngine({
      db,
      writeGate,
      service,
      getSettings: () => settings,
      clock: () => now,
      log,
      idGen: () => String(++serial),
      decisions: {
        getDecision: () => (available ? decision : null),
        log,
        recordSpend: async () => {},
      },
    });
  });
  const pending = () =>
    db
      .prepare(
        "SELECT tier,due_at AS dueAt,status,last_error AS lastError FROM knowledge_work WHERE subject_id='input'",
      )
      .get();

  it("schedules routine work awaiting a verdict and promotes it once the model answers", async () => {
    source();
    await engine.tick();
    expect(pending()).toEqual({
      tier: "routine",
      dueAt: now + settings.knowledge.routineDelayMs,
      status: "pending",
      lastError: "awaiting_urgency",
    });
    // No model: nothing is asked again, and the work keeps waiting.
    await engine.tick();
    expect(pending()).toMatchObject({ tier: "routine", status: "pending" });
    available = true;
    await engine.tick();
    expect(asked).toBe(1);
    expect(pending()).toMatchObject({ tier: "immediate", status: "batched", lastError: null });
  });

  it.each([true, false])(
    "keeps a size refusal routine without retrying it (assigned at intake: %s)",
    async (assigned) => {
      available = assigned;
      oversized = true;
      source();
      await engine.tick();
      if (!assigned) {
        expect(pending()).toMatchObject({ lastError: "awaiting_urgency" });
        available = true;
      }
      await engine.tick();
      expect(pending()).toEqual({
        tier: "routine",
        status: "pending",
        lastError: null,
        dueAt: now + settings.knowledge.routineDelayMs,
      });
      now += settings.knowledge.soonDelayMs;
      await engine.tick();
      expect(asked).toBe(1);
    },
  );

  it("asks an unreachable model again only after a soon delay, and still runs the work as routine", async () => {
    available = true;
    failing = true;
    source();
    await engine.tick();
    expect(pending()).toMatchObject({ tier: "routine", lastError: "awaiting_urgency" });
    // The planner's first retry in the same tick failed too, so it now rests.
    const first = asked;
    await engine.tick();
    await engine.tick();
    expect(asked).toBe(first);
    now += settings.knowledge.soonDelayMs;
    await engine.tick();
    expect(asked - first).toBe(1);
    expect(pending()).toMatchObject({ tier: "routine", status: "pending" });
    // Fail open: the routine deadline still runs it without a verdict.
    now += settings.knowledge.routineDelayMs;
    await engine.tick();
    expect(pending()).toMatchObject({ tier: "routine", status: "batched", lastError: null });
  });
});

describe("unrelated routine source changes", () => {
  let mode: "up" | "down" | "unassigned" | "firstTooLarge";
  let scores: Record<string, number>;
  let asked: string[];
  beforeEach(() => {
    mode = "up";
    // Routine urgency; worth interpreting.
    scores = { urgency: 0.1, discovery: 1, impact: 1 };
    asked = [];
    const decision: DecisionCapability = {
      modelId: "scripted",
      dispose() {},
      async decide(request) {
        asked.push(...Object.keys(request.questions));
        if (mode === "down") throw new Error("decision backend unreachable");
        if (mode === "firstTooLarge") {
          mode = "up";
          throw new DecisionHttpError(413, "input too large");
        }
        return {
          model: "scripted",
          answers: Object.fromEntries(
            Object.keys(request.questions).map((key) => [
              key,
              { type: "score" as const, score: (scores[key] ?? 1) * 2 },
            ]),
          ),
        };
      },
    };
    engine = new KnowledgeEngine({
      db,
      writeGate,
      service,
      getSettings: () => settings,
      clock: () => now,
      log,
      idGen: () => String(++serial),
      decisions: {
        getDecision: () => (mode === "unassigned" ? null : decision),
        log,
        recordSpend: async () => {},
      },
    });
  });
  const ids = ["memo-a", "memo-b", "memo-c"];
  const note = (id: string) => source(id, "v1", `An invented note numbered ${id}.`);
  /** Three unrelated routine changes, due and planned. */
  async function dueRoutine(): Promise<{ id: string; runId: string }> {
    for (const id of ids) note(id);
    return routineGroup(ids);
  }
  async function routineGroup(originals: string[]) {
    await engine.tick();
    now += settings.knowledge.routineDelayMs;
    await engine.tick();
    const batch = batchFor(originals[0]!);
    for (const id of originals) expect(batchFor(id)).toEqual(batch);
    return batch;
  }
  const batches = () =>
    db
      .prepare(
        "SELECT DISTINCT batch_id AS batchId FROM knowledge_work WHERE subject_kind='source' AND status='batched'",
      )
      .all() as Array<{ batchId: string }>;
  const offeredSources = (view: { items: Array<{ source?: { id: string } }> }) =>
    view.items.flatMap((item) => (item.source ? [item.source.id] : [])).sort();

  const markedRecent = (id: string) =>
    db
      .prepare(
        "SELECT 1 FROM cognition_runs WHERE id=? AND json_extract(payload_json,'$.recentSourceWorkId') IS NOT NULL",
      )
      .get(batchFor(id).runId) !== undefined;

  it("marks a mixed routine batch from the provider edit date only once its delay ends", async () => {
    const earlier = now - 90 * 86_400_000;
    for (const id of ids) source(id, "v1", "The archive has a catalogue.", earlier);
    db.prepare("UPDATE documents SET source_updated_at=? WHERE id=?").run(
      new Date(now).toISOString(),
      ids[1],
    );
    await engine.tick();
    now += settings.knowledge.routineDelayMs - 1;
    await engine.tick();
    expect(batches()).toEqual([]);
    now++;
    await engine.tick();
    const batch = batchFor(ids[0]!);
    expect(batches()).toEqual([{ batchId: batch.id }]);
    expect(
      db
        .prepare(
          `SELECT w.subject_id FROM knowledge_work w JOIN cognition_runs r
      ON w.id=json_extract(r.payload_json,'$.recentSourceWorkId') WHERE r.id=?`,
        )
        .get(batch.runId),
    ).toEqual({ subject_id: ids[1] });
    expect(offeredSources(await engine.next(batch.id, batch.runId, { preflight: true }))).toEqual(
      ids,
    );
  });

  it("gives no preference to old, missing, invalid or future dates, but still offers the evidence", async () => {
    for (const id of ids) source(id, "v1", "The paper index is complete.", now - 10 * 86_400_000);
    db.prepare(
      "UPDATE documents SET source_created_at=NULL,source_updated_at='unknown' WHERE id=?",
    ).run(ids[1]);
    db.prepare("UPDATE documents SET source_created_at=?,source_updated_at=NULL WHERE id=?").run(
      new Date(now + 2 * 86_400_000).toISOString(),
      ids[2],
    );
    await engine.tick();
    now += settings.knowledge.routineDelayMs;
    await engine.tick();
    expect(markedRecent(ids[0]!)).toBe(false);
    const batch = batchFor(ids[0]!);
    expect(offeredSources(await engine.next(batch.id, batch.runId, { preflight: true }))).toEqual(
      ids,
    );
  });

  it("does not borrow a recent change from a different batch", async () => {
    settings.knowledge.maxSeeds = 1;
    source("earlier", "v1", "The old manifest.", now - 20 * 86_400_000);
    note("later");
    await engine.tick();
    now += settings.knowledge.routineDelayMs;
    await engine.tick();
    expect(batches()).toHaveLength(2);
    expect(markedRecent("earlier")).toBe(false);
    expect(markedRecent("later")).toBe(true);
  });

  it("can recognize a current source after the routine delay even with no decision role", async () => {
    mode = "unassigned";
    await dueRoutine();
    expect(markedRecent(ids[0]!)).toBe(true);
  });

  it("keeps the contributing change's own deadline when an overlapping review is due first", async () => {
    note("paired");
    await engine.tick();
    enqueueKnowledgeWork(
      db,
      {
        id: "review",
        subjectId: "paired",
        subjectKind: "source",
        inputRevision: "v1",
        reason: "review",
        tier: "routine",
        dueAt: now,
      },
      now,
    );
    await engine.tick();
    expect(
      db
        .prepare("SELECT count(*) n FROM knowledge_work WHERE batch_id=?")
        .get(batchFor("paired").id),
    ).toEqual({ n: 2 });
    expect(markedRecent("paired")).toBe(false);
  });

  it("respects a narrower configured recent window", async () => {
    settings.knowledge.recentWindowMs = 86_400_000;
    source("older", "v1", "A register of specimen numbers.", now - 2 * 86_400_000);
    await engine.tick();
    now += settings.knowledge.routineDelayMs;
    await engine.tick();
    expect(markedRecent("older")).toBe(false);
  });

  it("packs them into one batch that a single run settles", async () => {
    const batch = await dueRoutine();
    expect(batches()).toEqual([{ batchId: batch.id }]);
    expect(db.prepare("SELECT tier FROM knowledge_batches WHERE id=?").get(batch.id)).toEqual({
      tier: "routine",
    });
    const view = await engine.next(batch.id, batch.runId, { preflight: true });
    expect(offeredSources(view)).toEqual(ids);
    for (const item of view.items)
      await engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
  });

  it.each([3, 4])(
    "keeps a published page with its discovering batch across a planner tick (maxSeeds=%i)",
    async (capacity) => {
      settings.knowledge.maxSeeds = capacity;
      source("access", "a1", "The pottery studio still needs a gate key.");
      source("kiln", "k1", "Firing starts on Friday.");
      source("glaze", "g1", "The glaze order has arrived.");
      await engine.tick();
      now += settings.knowledge.routineDelayMs;
      await engine.tick();
      const batch = batchFor("access");
      const view = await engine.next(batch.id, batch.runId);
      expect(offeredSources(view)).toEqual(["access", "glaze", "kiln"]);
      const candidate = proposeKnowledgeCandidate(
        db,
        {
          id: "pottery-candidate",
          identityKey: "studio-firing",
          title: "Pottery studio",
          scope: "Studio supplies and firing schedule",
          evidenceVersions: { kiln: "k1", glaze: "g1" },
        },
        now,
      );
      const id = "pottery-page";
      const tools = buildKnowledgeTools(service, {
        batchId: batch.id,
        runId: batch.runId,
        engine,
        parallel: true,
      });
      const call = (name: string, args: unknown = {}) =>
        tools
          .find((tool) => tool.name === name)!
          .invoke(args, { sessionId: "test", messageId: "test" });
      await call("knowledge_list", { kind: "wiki" });
      await call("knowledge_candidates");
      expect(
        await call("knowledge_save", {
          candidateId: candidate.id,
          creationAssessment: { reason: "First page for studio planning.", relatedPageIds: [] },
          node: {
            id,
            kind: "wiki",
            title: candidate.title,
            expectedRevision: 0,
            markdown:
              '<claim id="schedule" refs="source:kiln">Firing starts on Friday.</claim><claim id="stock" refs="source:glaze">The glaze order has arrived.</claim>',
            inputVersions: { "source:kiln": "k1", "source:glaze": "g1" },
          },
        }),
      ).toMatchObject({ kind: "structured" });

      // The placement review is already due. A separate planner pass must
      // not take this page between publication and the first source settlement.
      await engine.tick();
      const reviews = () =>
        db
          .prepare(
            "SELECT batch_id,status FROM knowledge_work WHERE subject_id=? AND reason='review'",
          )
          .all(id);
      expect(reviews()).toEqual([{ batch_id: null, status: "pending" }]);
      expect(
        db.prepare("SELECT batch_id FROM knowledge_batch_regions WHERE node_id=?").all(id),
      ).toEqual([{ batch_id: batch.id }]);
      for (const sourceId of ["access", "kiln", "glaze"]) {
        const item = view.items.find((entry) => entry.source?.id === sourceId)!;
        expect(
          await call("knowledge_discovery_complete", {
            id: item.id,
            inputFingerprint: item.inputFingerprint,
            targets: [id],
          }),
        ).toMatchObject({ kind: "structured" });
      }
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM knowledge_discovery_coverage WHERE status='considered'",
          )
          .get(),
      ).toEqual({ n: 6 });
      const adopted = capacity > view.items.length;
      expect(await call("knowledge_next_frontier")).toMatchObject({
        data: { items: [{ id, review: adopted, inputVersions: { "source:access": "a1" } }] },
      });
      await call("knowledge_fetch", { id, editing: true });
      await call("knowledge_list", { kind: "wiki" });
      expect(
        await call("knowledge_edit", {
          node: { id, edits: [] },
          reviewedClaimIds: ["schedule", "stock"],
          ...(adopted
            ? { placementAssessment: { status: "standalone", reason: "Only studio page." } }
            : {}),
        }),
      ).toMatchObject({ kind: "structured" });
      expect(await call("knowledge_next_frontier")).toMatchObject({ data: { done: true } });

      // With room the same review served both obligations. At capacity
      // placement stays due until the original reservation releases.
      await engine.tick();
      if (adopted) expect(reviews()).toEqual([{ batch_id: batch.id, status: "completed" }]);
      else {
        const review = batchFor(id);
        expect(review.id).not.toBe(batch.id);
        expect(reviews()).toEqual([{ batch_id: review.id, status: "batched" }]);
        expect(await engine.next(review.id, review.runId)).toMatchObject({
          items: [{ id, maintenanceGoal: "wiki_curation" }],
        });
      }
    },
  );

  it("settles the ones the gate scores low before any agent turn", async () => {
    const batch = await dueRoutine();
    scores.discovery = 0;
    expect(
      knowledgeFrontierPreflight(await engine.next(batch.id, batch.runId, { preflight: true })),
    ).toBe("complete");
    expect(
      db
        .prepare(
          "SELECT DISTINCT status FROM knowledge_discovery_coverage WHERE subject_id IN ('memo-a','memo-b','memo-c')",
        )
        .all(),
    ).toEqual([{ status: "gated" }]);
  });

  it("keeps urgent work, and work not yet due, out of a pack", async () => {
    note("memo-a");
    await engine.tick();
    now += settings.knowledge.routineDelayMs;
    note("memo-c");
    await engine.tick();
    const routine = batchFor("memo-a");
    expect(db.prepare("SELECT status FROM knowledge_work WHERE subject_id='memo-c'").get()).toEqual(
      { status: "pending" },
    );
    scores.urgency = 1;
    note("memo-b");
    await engine.tick();
    expect(batchFor("memo-b").id).not.toBe(routine.id);
    expect(batches()).toHaveLength(2);
  });

  it("retries each source of a failed pack alone", async () => {
    const pack = await dueRoutine();
    // The failed run had every source offered, so each failure is charged.
    expect(offeredSources(await engine.next(pack.id, pack.runId, { preflight: true }))).toEqual(
      ids,
    );
    expect(offeredSources(await engine.next(pack.id, pack.runId))).toEqual(ids);
    db.prepare("UPDATE cognition_runs SET status='failed' WHERE id=?").run(pack.runId);
    await engine.tick();
    expect(db.prepare("SELECT status FROM knowledge_batches WHERE id=?").get(pack.id)).toEqual({
      status: "abandoned",
    });
    now += settings.knowledge.retryBackoffCapMs + settings.knowledge.routineDelayMs;
    await engine.tick();
    const retried = ids.map((id) => batchFor(id).id);
    expect(new Set(retried).size).toBe(ids.length);
    expect(retried).not.toContain(pack.id);
    expect(ids.some(markedRecent)).toBe(false);
  });

  it("presents large originals in order without spending a discovery check on a deferred sibling", async () => {
    const originals = ["atlas", "catalog", "index", "map"];
    settings = { ...settings, documentReadChars: 6_000 };
    source("atlas", "v1", "Tile ".repeat(22_000));
    source("catalog", "v1", "Pattern\0" + "色".repeat(30_000));
    source("index");
    source("map", "v1", "Legend ".repeat(50_000));
    const batch = await routineGroup(originals);
    asked = [];
    const preflight = await engine.next(batch.id, batch.runId, { preflight: true });
    expect(preflight.items.map((item) => item.id)).toEqual(["source:atlas"]);
    expect(asked).toEqual(["discovery"]);
    expect(
      db
        .prepare(
          "SELECT status,attempts FROM knowledge_frontier WHERE batch_id=? AND node_id='source:catalog'",
        )
        .get(batch.id),
    ).toEqual({ status: "pending", attempts: 0 });
    for (const expected of [["atlas"], ["catalog", "index"], ["map"]]) {
      const view = await engine.next(batch.id, batch.runId);
      expect(view.items.map((item) => item.source?.id)).toEqual(expected);
      expect(JSON.stringify(view)).not.toContain("sourceBytes");
      for (const item of view.items)
        await engine.completeSource(batch.id, batch.runId, item.id, item.inputFingerprint);
    }
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM knowledge_frontier WHERE batch_id=? AND node_id LIKE 'source:%' AND status IN ('pending','offered')",
        )
        .get(batch.id),
    ).toEqual({ n: 0 });
    // The first three originals are scored exactly once. The map is
    // larger than the classifier accepts, but still needs a full read.
    expect(asked).toEqual(["discovery", "discovery", "discovery"]);
  });

  it("charges no original reading allowance for a gated source", async () => {
    settings = { ...settings, documentReadChars: 1_024 };
    for (const id of ids) source(id, "v1", "Sketches. ".repeat(4_000));
    const batch = await routineGroup(ids);
    scores.discovery = 0;
    asked = [];
    const skipped = await engine.next(batch.id, batch.runId, { preflight: true });
    expect(asked).toEqual(["discovery", "discovery", "discovery"]);
    expect(skipped.items).toEqual([]);
    expect((await engine.next(batch.id, batch.runId)).done).toBe(true);
  });

  it("uses the configured read size for long originals and gives unseen sources a turn on retry", async () => {
    settings = { ...settings, documentReadChars: 1024 };
    for (const id of ["pine", "spruce"]) source(id, "v1", "Needles ".repeat(3_000));
    const batch = await routineGroup(["pine", "spruce"]);
    const first = await engine.next(batch.id, batch.runId);
    expect(first.items.map((item) => item.id)).toEqual(["source:pine"]);
    db.prepare("UPDATE cognition_runs SET attempts=2 WHERE id=?").run(batch.runId);
    const retry = await engine.next(batch.id, batch.runId);
    expect(retry.items.map((item) => item.id)).toEqual(["source:spruce"]);
  });

  it("offers an oversized source for interpretation and still gates its siblings", async () => {
    const batch = await dueRoutine();
    mode = "firstTooLarge";
    scores.discovery = 0;
    asked = [];
    const view = await engine.next(batch.id, batch.runId, { preflight: true });
    expect(view.heldUntil).toBeUndefined();
    expect(offeredSources(view)).toHaveLength(1);
    expect(asked).toEqual(["discovery", "discovery", "discovery"]);
  });

  it("holds a routine batch during a decision outage and asks once per retry", async () => {
    const batch = await dueRoutine();
    mode = "down";
    asked = [];
    const held = await engine.next(batch.id, batch.runId, { preflight: true });
    expect(held).toMatchObject({ done: false, items: [] });
    expect(held.heldUntil).toBe(now + settings.knowledge.soonDelayMs);
    expect(knowledgeFrontierPreflight(held)).toEqual({ deferUntil: held.heldUntil });
    // One failed question for the batch, not one per source; nothing offered.
    expect(asked).toEqual(["discovery"]);
    expect(listKnowledgeFrontier(db, batch.id).map((row) => row.status)).toEqual([
      "pending",
      "pending",
      "pending",
    ]);
    // Within the retry delay the model is not asked again.
    await engine.next(batch.id, batch.runId, { preflight: true });
    expect(asked).toHaveLength(1);
    // Once it answers, the gate settles the batch without an agent turn.
    now = held.heldUntil!;
    mode = "up";
    scores.discovery = 0;
    await engine.next(batch.id, batch.runId, { preflight: true });
    expect(await engine.next(batch.id, batch.runId, { preflight: true })).toMatchObject({
      done: true,
    });
  });

  it("fails open once an outage outlasts the routine delay", async () => {
    const batch = await dueRoutine();
    mode = "down";
    const start = now;
    let view = await engine.next(batch.id, batch.runId, { preflight: true });
    while (view.heldUntil !== undefined) {
      expect(view.heldUntil).toBeLessThanOrEqual(start + settings.knowledge.routineDelayMs);
      now = view.heldUntil;
      view = await engine.next(batch.id, batch.runId, { preflight: true });
    }
    expect(now).toBe(start + settings.knowledge.routineDelayMs);
    expect(offeredSources(view)).toEqual(ids);
  });

  it("never holds when no decision model is assigned, inside a run, or for urgent work", async () => {
    const batch = await dueRoutine();
    mode = "unassigned";
    expect(offeredSources(await engine.next(batch.id, batch.runId, { preflight: true }))).toEqual(
      ids,
    );

    mode = "up";
    note("memo-d");
    await engine.tick();
    now += settings.knowledge.routineDelayMs;
    await engine.tick();
    const inRun = batchFor("memo-d");
    mode = "down";
    // An agent turn already paid for: the gate fails open as before.
    expect(offeredSources(await engine.next(inRun.id, inRun.runId))).toEqual(["memo-d"]);

    mode = "up";
    scores.urgency = 1;
    note("memo-e");
    await engine.tick();
    const urgent = batchFor("memo-e");
    expect(db.prepare("SELECT tier FROM knowledge_batches WHERE id=?").get(urgent.id)).toEqual({
      tier: "immediate",
    });
    mode = "down";
    expect(offeredSources(await engine.next(urgent.id, urgent.runId, { preflight: true }))).toEqual(
      ["memo-e"],
    );
  });
});

it("reoffers a live challenge to the same claim after an independent sibling edit", async () => {
  source("original");
  await wiki("project", "source:original");
  source("reply", "r2", "Opening arrangements have changed.");
  db.exec(`INSERT INTO knowledge_discovery_targets VALUES('reply','r2','project',1);
   INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
   VALUES ('reply','r2','project',1,'fact','subject_update')`);
  recordKnowledgeCoverage(
    db,
    {
      subjectId: "reply",
      inputRevision: "r2",
      phase: "interpretation",
      policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
      status: "considered",
    },
    now,
  );
  now++;
  const markdown =
    service.fetch("project", true)!.markdown +
    '\n<claim id="colour" refs="source:original">Blue carpet.</claim>';
  await service.save({
    id: "project",
    kind: "wiki",
    title: "project",
    expectedRevision: 1,
    markdown,
    inputVersions: { "source:original": "v1" },
  });
  db.exec("DELETE FROM knowledge_changes");
  source("selected");
  await engine.tick();
  const batch = batchFor("selected");
  const item = (await engine.next(batch.id, batch.runId)).items.find(
    (i) => i.id === "source:selected",
  )!;
  await engine.completeSource(
    batch.id,
    batch.runId,
    item.id,
    item.inputFingerprint,
    false,
    undefined,
    ["project"],
  );
  const repair = (await engine.next(batch.id, batch.runId)).items.find((i) => i.id === "project")!;
  expect(repair.inputVersions["source:reply"]).toBe("r2");
  expect(repair.reconciliation).toEqual([
    { sourceId: "reply", claimId: "fact", reason: "subject_update" },
  ]);
  await engine.saveNode(
    batch.id,
    batch.runId,
    "project",
    repair.inputFingerprint,
    {
      id: "project",
      kind: "wiki",
      title: "project",
      expectedRevision: 2,
      inputVersions: repair.inputVersions,
      markdown: markdown
        .replace('id="fact" refs="source:original"', 'id="fact" refs="source:reply"')
        .replace("The workshop begins Friday.", "Opening arrangements have changed."),
    },
    ["fact"],
  );
  expect(
    db
      .prepare("SELECT disposition,basis FROM knowledge_routing_hints WHERE source_id='reply'")
      .get(),
  ).toEqual({ disposition: "revise", basis: "source_cited" });
});

it.each([
  ["changed witness", "replacement", "The workshop begins Friday.", true],
  ["dropped witness", "replacement", "The workshop begins Friday.", true],
  ["current witness", "reply", "The workshop begins Friday.", false],
  ["spacing change", "original", "The  workshop begins\nFriday.", true],
  ["punctuation change and new witness", "replacement", "The workshop begins Friday!", true],
  ["rewrite", "replacement", "The class has moved to Monday.", false],
] as const)(
  "explicit review checks whether a live challenge still affects the statement after a %s",
  async (change, target, updated, challenged) => {
    source("original");
    source("replacement", "v3", "There is an earlier plan for Friday.");
    source("reply", "r2", "Check with the workshop before Friday.");
    const cited = change === "dropped witness" || change === "current witness";
    await wiki("project", cited ? "source:reply" : "source:original");
    db.exec(`INSERT INTO knowledge_discovery_targets VALUES('reply','r2','project',1);
   INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,claim_id,reason)
   VALUES ('reply','r2','project',1,'fact','subject_update')`);
    if (cited)
      db.exec(
        "UPDATE knowledge_routing_hints SET disposition='preserve',basis='source_cited',result_revision=1",
      );
    recordKnowledgeCoverage(
      db,
      {
        subjectId: "reply",
        inputRevision: "r2",
        phase: "interpretation",
        policyVersion: KNOWLEDGE_DISCOVERY_POLICY,
        status: "considered",
      },
      now,
    );
    now++;
    const markdown = '<claim id="fact" refs="source:' + target + '">' + updated + "</claim>";
    await service.save({
      id: "project",
      kind: "wiki",
      title: "Workshop",
      expectedRevision: 1,
      markdown,
      inputVersions: {
        ["source:" + target]: { original: "v1", replacement: "v3", reply: "r2" }[target],
      },
    });
    db.exec("DELETE FROM knowledge_changes");
    db.prepare(
      "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='project'",
    ).run(CONTEXTUAL_VERIFIER);
    expect(readQualifiedKnowledgeSupport(db, "project").verifiedSupport).toHaveLength(
      challenged ? 0 : 1,
    );
    now++;
    enqueueKnowledgeWork(
      db,
      {
        id: "explicit",
        subjectId: "project",
        subjectKind: "node",
        reason: "review",
        inputRevision: "2",
        tier: "immediate",
        dueAt: now,
      },
      now,
    );
    await engine.tick();
    const batch = batchFor("project");
    const repair = (await engine.next(batch.id, batch.runId)).items.find(
      (i) => i.id === "project",
    )!;
    if (!challenged) {
      expect(repair.reconciliation).toBeUndefined();
      return;
    }
    expect(repair.reconciliation).toEqual([
      { sourceId: "reply", claimId: "fact", reason: "subject_update" },
    ]);
    const tools = buildKnowledgeTools(service, { runId: batch.runId, batchId: batch.id, engine });
    const call = (name: string, args: unknown = {}) =>
      tools.find((t) => t.name === name)!.invoke(args, { sessionId: "fixture", messageId: "test" });
    await call("knowledge_next_frontier");
    await call("knowledge_fetch", { id: "project", editing: true });
    await call("knowledge_list", { kind: "wiki" });
    await call("knowledge_reference", { ref: "source:reply" });
    expect(
      await call("knowledge_edit", {
        node: { id: "project", edits: [] },
        reviewedClaimIds: ["fact"],
        reconciliationReasons: [{ sourceId: "reply", claimId: "fact", reason: "earlier_state" }],
        placementAssessment: { status: "standalone", reason: "One subject." },
      }),
    ).toMatchObject({ kind: "structured" });
    expect(
      db
        .prepare("SELECT disposition,basis FROM knowledge_routing_hints WHERE source_id='reply'")
        .get(),
    ).toEqual({ disposition: "preserve", basis: "earlier_state" });
  },
);
