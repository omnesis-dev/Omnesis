// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Brain reconcile-quality E2E — the permanent regression net for the
 * make-or-break algorithm.
 *
 * A real spawned gateway runs the whole engine end-to-end on the
 * `loops-test-life` universe: the scripted fake OpenAI server
 * (`fake-loop-model.ts`) is assigned as the `background-agent` model, so
 * every queued run executes the REAL pipeline — waker → queue → run
 * driver → HttpAgentBackend → tool layer → write gate — with zero model
 * tokens. The planted arcs (`briefs-arcs.ts`, frozen seed) are delivered
 * over time via the harness push path (the sidecar-driver pattern —
 * universes have no timeline mechanism).
 *
 * Covered here:
 *  - inert-when-off, the (experimental unset, model assigned) prong,
 *    end-to-end on a spawned gateway (the other prong — experimental on,
 *    no model — is covered by cli.e2e.test.ts + the feature-gate units);
 *  - historical context does not manufacture canonical obligations;
 *  - a scripted run creates a REAL open-loop row + its mirror document
 *    (the spec's mandated scripted-backend assert);
 *  - reconcile: a later resolving datum closes the tracked loop instead
 *    of minting a duplicate; ambiguous resolutions note a confirmation
 *    observation;
 *  - near-duplicate bait stays its own loop;
 *  - the diff engine: two rapid edits fold into ONE updated run whose
 *    prompt carries a diff spanning both edits; settled payloads are
 *    cleared (no prior version outlives the queue row);
 *  - the N>=2 concurrent-arrival case: same commitment twice at
 *    workerConcurrency 2 mints exactly one loop (queue serialization +
 *    the open_loop_search fresh-reads overlay);
 *  - waker heuristics: bulk mail / stale data / web ephemera never wake;
 *    conversations debounce into one run;
 *  - cost accounting: scripted usage lands in the per-day spend totals.
 */

import "./synth-env.js";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createLogger } from "@omnesis/core";
import Database from "better-sqlite3";
import { enqueueKnowledgeWork } from "../../../gateway/src/brain/knowledge/work.js";
import { knowledgeSourceRevisionSql } from "../../../gateway/src/brain/knowledge/source-revision.js";
import { BrainObs } from "./brain-bench/obs.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import {
  arcById,
  generateArcSet,
  generateDatedReminderArcs,
  generateThreadReconcileArc,
  FROZEN_ARC_SEED,
} from "./briefs-arcs.js";
import {
  docIdByExternal,
  enqueueCrashedDataRun,
  loopsWithMarker,
  openHarnessDb,
  pushArcDoc,
  pushEditsTogether,
  runsForDoc,
  seedLoopAndEnqueueDailyRun,
  sleep,
  waitFor,
} from "./briefs-scorecard.js";
import { startScriptedLoopModelServer, type ScriptedLoopModelServer } from "./fake-loop-model.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

// A test here boots a gateway in its body, and that boot may take the whole
// shared boot budget; the fixed part covers the rest of the test's work.
vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 30_000 });

// Compress the engine cadences (read by the spawned gateway from its env,
// which inherits ours). Durations like debounce come from the `brain`
// config block instead — see `extraGatewayConfig` below.
process.env.OMNESIS_COGNITION_WAKER_INTERVAL_MS = "100";
process.env.OMNESIS_COGNITION_WAKER_IDLE_MS = "200";
process.env.OMNESIS_COGNITION_WAKER_START_DELAY_MS = "300";
process.env.OMNESIS_COGNITION_DRAIN_INTERVAL_MS = "150";
process.env.OMNESIS_COGNITION_DRAIN_IDLE_MS = "300";
process.env.OMNESIS_COGNITION_DRAIN_START_DELAY_MS = "500";

const ARCS = generateArcSet(FROZEN_ARC_SEED);
// Point-in-time surfacing arcs — computed at module load so the scheduled
// day is genuinely in the future (the dated observation's window opens then).
const DATED = generateDatedReminderArcs(Date.now());
// The same-thread reconcile arc (identity-based reconcile candidates).
const THREAD = generateThreadReconcileArc();

interface ObservationRow {
  id: string;
  summary: string;
  state: string;
  window_start: number | null;
  relevant_until: number | null;
}

/** Observations whose summary carries an arc marker, oldest first. */
function observationsWithMarker(db: Database.Database, marker: string): ObservationRow[] {
  return db
    .prepare<[string], ObservationRow>(
      `SELECT id, summary, state, window_start, relevant_until FROM observations
        WHERE instr(summary, ?) > 0 ORDER BY created_at, id`,
    )
    .all(marker);
}

/** The documents an observation cites, in order. */
function observationCitations(db: Database.Database, id: string): string[] {
  return db
    .prepare<[string], { doc_id: string }>(
      "SELECT doc_id FROM observation_citations WHERE observation_id = ? ORDER BY position",
    )
    .all(id)
    .map((row) => row.doc_id);
}

const isOpen = (o: ObservationRow): boolean => o.state === "live" || o.state === "held";

describe("Brain inert-when-off (experimental unset, model assigned)", () => {
  let harness: SyntheticE2EHarness;
  let server: ScriptedLoopModelServer;

  beforeAll(async () => {
    server = await startScriptedLoopModelServer({ behaviors: ARCS.behaviors });
    harness = new SyntheticE2EHarness({
      gatewayMode: "stable",
      universe: "loops-test-life",
      extraInference: {
        backends: { scripted: { type: "http", url: server.url } },
        assignments: { "background-agent": `scripted/${server.modelId}` },
      },
    });
    await harness.start();
  }, 240_000);

  afterAll(async () => {
    await harness?.destroy();
    await server?.close();
  }, 30_000);

  test("routes 404, /status says inactive, and an eligible datum enqueues nothing", async () => {
    const status = (await harness.gatewayJson("/status")) as {
      brain: { active: boolean; modelAssigned: boolean };
    };
    expect(status.brain.modelAssigned).toBe(true);
    expect(status.brain.active).toBe(false);

    for (const path of ["/admin/brain/observations", "/admin/brain/loops", "/admin/brain/runs"]) {
      const res = await fetch(`${harness.gatewayUrl}${path}`, {
        headers: { Authorization: `Bearer ${harness.apiKey}` },
      });
      expect(res.status, path).toBe(404);
    }

    // An eligible fresh datum must not reach the queue: the waker is not
    // even subscribed when the gate is off.
    const invoice = arcById(ARCS, "invoice").steps[0]!.doc;
    await pushArcDoc(harness, invoice);
    await sleep(2_500);
    const db = openHarnessDb(harness);
    try {
      const rows = db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM cognition_runs").get();
      expect(rows?.n).toBe(0);
      expect(server.calls).toHaveLength(0);
    } finally {
      db.close();
    }
  }, 60_000);
});

describe("Conversation debounce without historical discovery", () => {
  test("conversation updates debounce into a single run", async () => {
    const server = await startScriptedLoopModelServer({ behaviors: ARCS.behaviors });
    const harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { brain: true, tasks: true, watches: true },
      universe: "loops-test-life",
      embedderBackend: "fake",
      extraInference: {
        backends: { scripted: { type: "http", url: server.url } },
        assignments: { "background-agent": `scripted/${server.modelId}` },
      },
      extraGatewayConfig: {
        brain: {
          workerConcurrency: 2,
          // Historical admission intentionally bypasses live-edit debounce.
          bootstrap: { enabled: false },
          knowledge: { soonDelay: "1s", routineDelay: "1s", maxSeeds: 1, maxFrontierNodes: 1 },
          conversationDebounce: "2s",
          documentUpdateDebounce: "2s",
        },
      },
    });
    let db: Database.Database | undefined;
    try {
      await harness.start();
      db = openHarnessDb(harness);
      await harness.pushDocument({
        externalId: "arc-conversation",
        documentType: "conversation",
        title: "Group chat: camping",
        content: "first message",
      });
      await sleep(150);
      await harness.pushDocument({
        externalId: "arc-conversation",
        documentType: "conversation",
        title: "Group chat: camping",
        content: "first message\nsecond message",
      });
      const docId = await waitFor("conversation document row", () =>
        docIdByExternal(db!, "arc-conversation"),
      );
      await waitFor("debounced conversation work completed", () => {
        const runs = runsForDoc(db!, docId);
        const pending = db!
          .prepare(
            "SELECT 1 FROM knowledge_work WHERE subject_kind='source' AND subject_id=? AND status IN ('pending','batched') LIMIT 1",
          )
          .get(docId);
        return runs.some((run) => run.status === "completed") && !pending ? true : null;
      });
      const runs = runsForDoc(db, docId);
      expect(runs).toHaveLength(1);
      const tools = await new BrainObs(harness).executedTools(runs[0]!.id);
      expect(tools).toContainEqual(
        expect.objectContaining({
          tool: "fetch_many",
          result: expect.objectContaining({
            kind: "document.batch",
            items: expect.arrayContaining([
              expect.objectContaining({
                document: expect.objectContaining({
                  id: docId,
                  content: "first message\nsecond message",
                }),
              }),
            ]),
          }),
        }),
      );
    } finally {
      db?.close();
      await harness.destroy();
      await server.close();
    }
  });
});

describe("Brain reconcile quality on loops-test-life (scripted backend)", () => {
  let harness: SyntheticE2EHarness;
  let server: ScriptedLoopModelServer;
  let db: Database.Database;

  // A successful turn may only hand contested work back to the queue. Wait
  // for the source work itself to complete before asserting its side effects.
  function completedSourceRuns(docId: string) {
    return runsForDoc(db, docId).filter(
      (run) =>
        run.status === "completed" &&
        db
          .prepare(
            `SELECT 1 FROM knowledge_work w
             JOIN knowledge_batches batch ON batch.id=w.batch_id
             WHERE w.subject_kind='source' AND w.subject_id=? AND w.status='completed'
             AND batch.run_id=?`,
          )
          .get(docId, run.id),
    );
  }

  beforeAll(async () => {
    // Merge the dated-reminder arc behaviors (keyed by unique titles) so the
    // scripted model can drive the point-in-time surfacing scenario too.
    server = await startScriptedLoopModelServer({
      behaviors: new Map([...ARCS.behaviors, ...DATED.behaviors, ...THREAD.behaviors]),
    });
    harness = new SyntheticE2EHarness({
      gatewayMode: "experimental",
      labFeatures: { brain: true, tasks: true, watches: true },
      universe: "loops-test-life",
      embedderBackend: "fake",
      extraInference: {
        backends: { scripted: { type: "http", url: server.url } },
        assignments: { "background-agent": `scripted/${server.modelId}` },
      },
      extraGatewayConfig: {
        brain: {
          // Same-commitment arrivals reconcile safely with two workers.
          workerConcurrency: 2,
          bootstrap: {
            enabled: true,
            maxRuns: 256,
            maxRunsPerDay: 256,
            backlogTarget: 32,
            batchSize: 32,
            // The universe's fixed dates lie beyond the default history
            // horizon; this suite reads the whole ambient corpus.
            horizon: "100y",
          },
          knowledge: { soonDelay: "1s", routineDelay: "1s", maxSeeds: 1, maxFrontierNodes: 1 },
          conversationDebounce: "2s",
          documentUpdateDebounce: "2s",
        },
      },
    });
    await harness.start();
    for (const id of harness.getSourceIds()) {
      await harness.triggerSyncAndWait(id, 60_000);
    }
    await harness.refreshSearchSnapshot();
    db = openHarnessDb(harness);
  }, 240_000);

  afterAll(async () => {
    db?.close();
    await harness?.destroy();
    await server?.close();
  }, 30_000);

  afterEach(async ({ task }) => {
    if (task.result?.state !== "fail" || !db || !harness) return;
    const obs = new BrainObs(harness);
    const runs = db
      .prepare<[], { id: string }>(
        "SELECT id FROM cognition_runs WHERE kind='synthesis' ORDER BY enqueued_at DESC LIMIT 12",
      )
      .all();
    createLogger("collector:brain-bench").error(
      `Loop reconciliation failure: ${JSON.stringify({
        test: task.name,
        coverage: db
          .prepare(
            "SELECT phase,status,COUNT(*) AS n FROM knowledge_discovery_coverage GROUP BY phase,status",
          )
          .all(),
        work: db
          .prepare(
            "SELECT subject_id,reason,status,batch_id,last_error FROM knowledge_work WHERE status IN ('pending','batched') LIMIT 64",
          )
          .all(),
        runs: db
          .prepare(
            "SELECT id,kind,status,attempts,last_error FROM cognition_runs ORDER BY enqueued_at DESC LIMIT 24",
          )
          .all(),
        loops: db.prepare("SELECT id,title,state FROM open_loops").all(),
        tools: await Promise.all(
          runs.map(async (run) => ({ id: run.id, tools: await obs.executedTools(run.id) })),
        ),
      })}`,
    );
  });

  test("ambient historical discovery does not invent canonical obligations", async () => {
    const status = (await harness.gatewayJson("/status")) as { brain: { active: boolean } };
    expect(status.brain.active).toBe(true);
    // Historical discovery is operator-started; enabling its budget alone does
    // not authorize scanning the already synced ambient corpus.
    await new BrainObs(harness).startBootstrap();
    // The ambient corpus really landed; discovery may inspect historical
    // evidence without manufacturing an obligation.
    const ambient = db
      .prepare<[string], { id: string }>(
        "SELECT id FROM documents WHERE source_id IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT 257",
      )
      .all(JSON.stringify(harness.getSourceIds()));
    expect(ambient.length).toBeGreaterThanOrEqual(10);
    expect(ambient.length).toBeLessThanOrEqual(256);
    const ids = JSON.stringify(ambient.map((row) => row.id));
    await waitFor(
      "captured ambient sources interpreted at their current revisions",
      () => {
        const pending = db
          .prepare<[string], { n: number }>(
            `SELECT COUNT(*) AS n FROM documents d
        WHERE d.id IN (SELECT value FROM json_each(?)) AND NOT EXISTS (
          SELECT 1 FROM knowledge_discovery_coverage c WHERE c.subject_id=d.id
          AND c.input_revision=${knowledgeSourceRevisionSql("d")} AND c.phase='interpretation' AND c.status='considered'
        )`,
          )
          .get(ids);
        return pending?.n === 0 ? true : null;
      },
      55_000,
    );
    const row = db
      .prepare<[], { n: number }>(
        "SELECT (SELECT COUNT(*) FROM open_loops) + (SELECT COUNT(*) FROM observations) AS n",
      )
      .get();
    expect(row?.n).toBe(0);
  }, 60_000);

  test("a scripted run creates a real open loop, its mirror document, and an observation", async () => {
    const arc = arcById(ARCS, "invoice");
    const marker = arc.marker!;
    await pushArcDoc(harness, arc.steps[0]!.doc);

    const loop = await waitFor(`open loop for ${marker}`, () => {
      const hits = loopsWithMarker(db, marker);
      return hits.length > 0 ? hits[0]! : null;
    });
    expect(loop.state).toBe("open");

    // Stamped with the run that created it — the exact completed data run.
    const docId = docIdByExternal(db, arc.steps[0]!.doc.externalId)!;
    const run = await waitFor(`completed run for ${docId}`, () => {
      const rows = completedSourceRuns(docId);
      return rows.length > 0 ? rows[0]! : null;
    });
    expect(loop.created_by_run).toBe(run.id);

    // The searchable mirror document exists (external_id = loop id).
    expect(docIdByExternal(db, loop.id)).not.toBeNull();

    // The observation waits for the morning brief, citing the source email
    // and attached to the loop.
    const noted = observationsWithMarker(db, marker);
    expect(noted, `observation for ${marker}`).toHaveLength(1);
    expect(noted[0]!.state).toBe("live");
    expect(observationCitations(db, noted[0]!.id)).toContain(docId);
    const detail = (await harness.gatewayJson(`/admin/brain/loops/${loop.id}`)) as {
      observations: Array<{ id: string }>;
    };
    expect(detail.observations.map((o) => o.id)).toEqual([noted[0]!.id]);
  }, 90_000);

  test("a resolving datum closes the tracked loop instead of minting a duplicate (its observation drops)", async () => {
    const arc = arcById(ARCS, "invoice");
    const marker = arc.marker!;
    await pushArcDoc(harness, arc.steps[1]!.doc);

    // Gate on the resolution RUN settling, not on the loop state: the
    // state flips to done one tool round before the ledger note lands, and
    // asserting mid-run is a race.
    const resolutionDocId = await waitFor(`document row for ${arc.steps[1]!.doc.externalId}`, () =>
      docIdByExternal(db, arc.steps[1]!.doc.externalId),
    );
    await waitFor(`completed resolution run for ${marker}`, () => {
      const done = completedSourceRuns(resolutionDocId);
      return done.length >= 1 ? true : null;
    });
    expect(loopsWithMarker(db, marker).some((l) => l.state === "done")).toBe(true);

    // Reconcile, not duplicate: exactly one loop carries the marker.
    const hits = loopsWithMarker(db, marker);
    expect(hits).toHaveLength(1);

    // Closing the loop dropped its observation as superseded: it never ships.
    const noted = observationsWithMarker(db, marker);
    expect(noted.filter(isOpen)).toEqual([]);
    expect(
      db
        .prepare<[string], { close_reason: string | null }>(
          "SELECT close_reason FROM observations WHERE id = ?",
        )
        .get(noted[0]!.id)?.close_reason,
    ).toBe("superseded");

    // The resolution run stamped the ledger; the loop was created by a
    // DIFFERENT run (run-id stamping across the arc).
    const detail = (await harness.gatewayJson(`/admin/brain/loops/${hits[0]!.id}`)) as {
      loop: { createdByRun: string };
      ledger: Array<{ runId: string; note: string }>;
    };
    expect(detail.ledger.length).toBeGreaterThanOrEqual(1);
    const ledgerRunIds = new Set(detail.ledger.map((e) => e.runId));
    expect(ledgerRunIds.has(detail.loop.createdByRun)).toBe(false);
  }, 90_000);

  test("a near-duplicate commitment becomes its own loop and stays open", async () => {
    const twin = arcById(ARCS, "invoice-twin");
    const marker = twin.marker!;
    await pushArcDoc(harness, twin.steps[0]!.doc);

    await waitFor(`open loop for ${marker}`, () => {
      const hits = loopsWithMarker(db, marker);
      return hits.length > 0 ? hits[0]! : null;
    });
    expect(loopsWithMarker(db, marker)).toHaveLength(1);

    const twinDocId = docIdByExternal(db, twin.steps[0]!.doc.externalId)!;
    await waitFor(`completed interpretation for ${marker}`, () =>
      completedSourceRuns(twinDocId).length > 0 ? true : null,
    );

    // The resolved first-invoice loop was not resurrected or touched.
    const first = loopsWithMarker(db, arcById(ARCS, "invoice").marker!);
    expect(first).toHaveLength(1);
    expect(first[0]!.state).toBe("done");
  }, 90_000);

  test("criterion 5: a worker killed after its first create re-claims to exactly one loop and one observation", async () => {
    const twin = arcById(ARCS, "invoice-twin");
    const marker = twin.marker!;
    let docId = docIdByExternal(db, twin.steps[0]!.doc.externalId);
    if (!docId) {
      await pushArcDoc(harness, twin.steps[0]!.doc);
      docId = await waitFor(`doc row ${twin.steps[0]!.doc.externalId}`, () =>
        docIdByExternal(db, twin.steps[0]!.doc.externalId),
      );
    }
    await waitFor(`open loop for ${marker}`, () => {
      const hits = loopsWithMarker(db, marker);
      return hits.length === 1 ? true : null;
    });
    await waitFor(`settled initial data run for ${marker}`, () => {
      const rows = runsForDoc(db, docId);
      return completedSourceRuns(docId).length > 0 && rows.every((r) => r.status !== "pending")
        ? true
        : null;
    });
    expect(loopsWithMarker(db, marker)).toHaveLength(1);
    const createsFor = () =>
      server.calls.filter(
        (c) =>
          c.emitted.kind === "tool" && c.emitted.name === "open_loop_create" && c.docId === docId,
      ).length;
    const createsBefore = createsFor();
    const completedBefore = runsForDoc(db, docId).filter((r) => r.status === "completed").length;

    // The crash: the create attempt's loop + observation landed durably but the run
    // never settled, so a re-claimable pending run for the same datum reappears.
    enqueueCrashedDataRun(harness, {
      runId: `run_crash_c5_${Date.now()}`,
      docId,
      datumAt: Date.now(),
      now: Date.now(),
    });

    // The drainer re-claims and re-runs it; reconcile-before-create finds the
    // loop the crashed attempt created and adopts it instead of duplicating.
    await waitFor("the re-attempt over the crashed run completes", () => {
      const done = runsForDoc(db, docId).filter((r) => r.status === "completed").length;
      return done > completedBefore ? true : null;
    });

    // EXACTLY one loop and one observation — the re-attempt duplicated
    // neither, and emitted no second open_loop_create.
    expect(loopsWithMarker(db, marker)).toHaveLength(1);
    expect(createsFor()).toBe(createsBefore);
    expect(observationsWithMarker(db, marker).filter(isOpen)).toHaveLength(1);
  }, 90_000);

  test("an ambiguous fulfilment notes a confirmation observation and leaves the loop open", async () => {
    const arc = arcById(ARCS, "request");
    const marker = arc.marker!;
    await pushArcDoc(harness, arc.steps[0]!.doc);
    const loop = await waitFor(`open loop for ${marker}`, () => {
      const hits = loopsWithMarker(db, marker);
      return hits.length > 0 ? hits[0]! : null;
    });
    const requestDocId = await waitFor(`document row for ${arc.steps[0]!.doc.externalId}`, () =>
      docIdByExternal(db, arc.steps[0]!.doc.externalId),
    );
    await waitFor(`completed request run for ${marker}`, () => {
      const done = completedSourceRuns(requestDocId);
      return done.length >= 1 ? true : null;
    });

    await pushArcDoc(harness, arc.steps[1]!.doc);
    const fulfilmentDocId = await waitFor(`document row for ${arc.steps[1]!.doc.externalId}`, () =>
      docIdByExternal(db, arc.steps[1]!.doc.externalId),
    );
    await waitFor(`completed ambiguous-fulfilment run for ${marker}`, () => {
      const done = completedSourceRuns(fulfilmentDocId);
      return done.length >= 1 ? true : null;
    });

    // Initial interpretation can hand work to another run before it commits.
    // Count successful writes across every source run and attempt, rather than
    // model emissions that may have received a control-flow refusal.
    const obs = new BrainObs(harness);
    const committedConfirmationNotes = async () =>
      (await Promise.all(runsForDoc(db, fulfilmentDocId).map((run) => obs.executedTools(run.id))))
        .flat()
        .filter(
          (step) =>
            step.tool === "observation_note" &&
            step.result?.kind === "structured" &&
            step.result.resultType === "observation.noted",
        );
    const notesBeforeReview = await committedConfirmationNotes();
    expect(notesBeforeReview).toHaveLength(1);
    expect(notesBeforeReview[0]!.result?.data?.id).toEqual(expect.any(String));
    const fulfilmentAction = arc.steps[1]!.doc.behavior.onCreated;
    if (fulfilmentAction.kind !== "resolve") {
      throw new Error("request arc fulfilment step must be a resolution");
    }
    expect(notesBeforeReview[0]!.args.summary).toBe(fulfilmentAction.confirmObservation);
    expect(notesBeforeReview[0]!.args.citations).toContain(fulfilmentDocId);

    // Reoffer the already interpreted source explicitly. A repeated frontier
    // must adopt the current confirmation, without another observation write.
    let reviewId: string;
    const writer = new Database(harness.getDbPath(), { fileMustExist: true });
    writer.pragma("busy_timeout = 10000");
    try {
      reviewId = writer
        .transaction(() => {
          const now = Date.now();
          const source = writer
            .prepare<[string], { revision: string }>(
              `SELECT ${knowledgeSourceRevisionSql("d")} AS revision FROM documents d WHERE d.id=?`,
            )
            .get(fulfilmentDocId)!;
          return enqueueKnowledgeWork(
            writer,
            {
              id: `confirmation-review-${fulfilmentDocId}`,
              subjectId: fulfilmentDocId,
              subjectKind: "source",
              reason: "review",
              inputRevision: String(source.revision),
              tier: "immediate",
              dueAt: now,
            },
            now,
          ).id;
        })
        .immediate();
    } finally {
      writer.close();
    }
    // Frontier completion settles the work before the model turn is finalized.
    // Observe the exact review's run, rather than only its completed work receipt.
    const completedReview = await waitFor("completed confirmation source review", () => {
      const review = db
        .prepare<[string, string], { runId: string }>(
          `SELECT batch.run_id AS runId FROM knowledge_work work
           JOIN knowledge_batches batch ON batch.id=work.batch_id
           JOIN cognition_runs run ON run.id=batch.run_id
           WHERE work.id=? AND work.subject_kind='source' AND work.subject_id=?
           AND work.status='completed' AND run.status='completed'`,
        )
        .get(reviewId, fulfilmentDocId);
      return review && completedSourceRuns(fulfilmentDocId).length >= 2 ? review : null;
    });
    expect(completedSourceRuns(fulfilmentDocId).length).toBeGreaterThanOrEqual(2);
    expect(completedSourceRuns(fulfilmentDocId).map((run) => run.id)).toContain(
      completedReview.runId,
    );
    // A review must retain the exact same single committed confirmation.
    expect(await committedConfirmationNotes()).toEqual(notesBeforeReview);

    const detail = (await harness.gatewayJson(`/admin/brain/loops/${loop.id}`)) as {
      observations: Array<{ state: string; summary: string; closeReason: string | null }>;
    };
    // The confirmation superseded the request's observation: one open item.
    const active = detail.observations.filter((o) => o.state === "live" || o.state === "held");
    expect(active).toHaveLength(1);
    expect(detail.observations.filter((o) => o.closeReason === "superseded")).toHaveLength(1);
    expect(active[0]!.summary).toBe(fulfilmentAction.confirmObservation);

    // Still exactly one loop, still open — ambiguity never closes silently.
    const hits = loopsWithMarker(db, marker);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.state).toBe("open");
  }, 90_000);

  test("a dated to-do is windowed on its scheduled day: observation window + a re-verify run tied to the loop", async () => {
    const arc = DATED.dated;
    const marker = arc.marker!;
    const taskDoc = arc.steps[0]!.doc;
    await pushArcDoc(harness, taskDoc);

    // The agent tracks the dated item as an open loop...
    const loop = await waitFor(`open loop for ${marker}`, () => {
      const hits = loopsWithMarker(db, marker);
      return hits.length > 0 ? hits[0]! : null;
    });
    expect(loop.state).toBe("open");

    // ...and the data run that built it has fully settled (loop + observation +
    // scheduled run all landed).
    const taskDocId = docIdByExternal(db, taskDoc.externalId)!;
    await waitFor(`completed run for ${taskDoc.externalId}`, () => {
      const done = completedSourceRuns(taskDocId);
      return done.length > 0 ? true : null;
    });

    // The observation is attached to the loop and matters from the
    // scheduled-day morning (windowStart) until the appointed time.
    const noted = db
      .prepare<
        [string],
        { id: string; window_start: number | null; relevant_until: number | null }
      >(
        `SELECT o.id, o.window_start, o.relevant_until
           FROM observations o JOIN observation_related_loops rl ON rl.observation_id = o.id
          WHERE rl.loop_id = ?`,
      )
      .get(loop.id);
    expect(noted, "dated observation attached to the loop").toBeDefined();
    expect(noted!.window_start).toBe(Date.parse(DATED.windowStartIso));
    expect(noted!.relevant_until).toBe(Date.parse(DATED.relevantUntilIso));

    // A re-verify run is scheduled for that day, tied to the loop via loopId
    // (never claimed today — its next_attempt_at is in the future), so
    // resolving the loop early can cascade-retract it.
    const scheduledRun = () =>
      db
        .prepare<
          [string],
          { id: string; status: string; attempts: number; next_attempt_at: number }
        >(
          `SELECT id, status, attempts, next_attempt_at FROM cognition_runs
            WHERE kind = 'time_based' AND json_extract(payload_json, '$.loopId') = ?`,
        )
        .get(loop.id);
    const run = scheduledRun();
    expect(run, "scheduled re-verify run tied to the loop").toBeDefined();
    expect(run!.status).toBe("pending");
    expect(run!.attempts).toBe(0);
    expect(run!.next_attempt_at).toBeGreaterThan(Date.now());

    // Completing the task early resolves the loop; its cascade retracts the
    // never-fired scheduled run and drops the windowed observation.
    await pushArcDoc(harness, arc.steps[1]!.doc);
    const doneDocId = await waitFor(`document row for ${arc.steps[1]!.doc.externalId}`, () =>
      docIdByExternal(db, arc.steps[1]!.doc.externalId),
    );
    await waitFor(`completed resolution run for ${marker}`, () => {
      const done = completedSourceRuns(doneDocId);
      return done.length > 0 ? true : null;
    });
    expect(loopsWithMarker(db, marker).some((l) => l.state === "done")).toBe(true);
    expect(scheduledRun(), "scheduled run cascade-retracted on resolve").toBeUndefined();
    expect(observationsWithMarker(db, marker).filter(isOpen)).toEqual([]);
  }, 90_000);

  test("an undated to-do is read but never noted (dated-only scope)", async () => {
    const arc = DATED.undated;
    const marker = arc.marker!;
    const doc = arc.steps[0]!.doc;
    await pushArcDoc(harness, doc);
    const docId = await waitFor(`document row for ${doc.externalId}`, () =>
      docIdByExternal(db, doc.externalId),
    );
    await waitFor(`completed run for ${doc.externalId}`, () => {
      const done = completedSourceRuns(docId);
      return done.length > 0 ? true : null;
    });

    // No natural moment to resurface → no loop and no observation.
    expect(loopsWithMarker(db, marker)).toHaveLength(0);
    expect(observationsWithMarker(db, marker)).toHaveLength(0);

    // The transcript confirms the agent fetched it, then declined to note it.
    const calls = server.calls.filter((c) => c.docId === docId);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) {
      if (call.emitted.kind === "tool")
        expect(["fetch_many", "knowledge_discovery_complete"]).toContain(call.emitted.name);
    }
  }, 90_000);

  test("rapid edits fold into one current-source interpretation; no prior version outlives the settle", async () => {
    const arc = arcById(ARCS, "doc-edit");
    const doc = arc.steps[0]!.doc;
    const [rev1, rev2] = ARCS.docEditRevisions;

    await pushArcDoc(harness, doc);
    const docId = await waitFor(`document row for ${doc.externalId}`, () =>
      docIdByExternal(db, doc.externalId),
    );
    await waitFor(`created run for ${doc.externalId}`, () => {
      const done = completedSourceRuns(docId);
      return done.length >= 1 ? true : null;
    });

    // Edits fold while the source's change work is still pending: the second
    // revision joins the first one's work instead of getting its own run. That
    // window is the maintenance delay (1s here), so a slow second push could
    // land after the first edit was batched; both land while dispatch is held.
    await pushEditsTogether(harness, async () => {
      await pushArcDoc(harness, doc, { content: rev1 });
      await pushArcDoc(harness, doc, { content: rev2 });
    });

    // Runs that carried this source's change work. Ambient historical
    // discovery (started earlier in this suite) may also read the source
    // for organization at any time; those runs are not edit interpretations.
    const changeRuns = () =>
      runsForDoc(db, docId).filter((run) =>
        db
          .prepare(
            `SELECT 1 FROM knowledge_work w JOIN knowledge_batches b ON b.id=w.batch_id
             WHERE w.subject_kind='source' AND w.subject_id=? AND w.reason='change'
             AND (b.run_id=? OR b.id=json_extract(?,'$.batchId'))`,
          )
          .get(docId, run.id, run.payload_json),
      );
    // Settled means the current revision is interpreted and no change work
    // for the source is still waiting or running, so a late successor run
    // cannot appear after the count below.
    await waitFor(
      () =>
        `current revision of ${doc.externalId} interpreted — work at timeout: ${JSON.stringify(
          db
            .prepare(
              "SELECT reason,status,input_revision,batch_id FROM knowledge_work WHERE subject_id=?",
            )
            .all(docId),
        )}; model calls for doc: ${JSON.stringify(
          server.calls.filter((c) => c.docId === docId).map((c) => c.emitted),
        )}`,
      () =>
        db
          .prepare(
            `SELECT 1 FROM knowledge_discovery_coverage c JOIN documents d ON d.id=c.subject_id
             WHERE d.id=? AND c.phase='interpretation' AND c.input_revision=${knowledgeSourceRevisionSql("d")} AND c.status='considered'`,
          )
          .get(docId) &&
        !db
          .prepare(
            "SELECT 1 FROM knowledge_work WHERE subject_kind='source' AND subject_id=? AND reason='change' AND status IN ('pending','batched')",
          )
          .get(docId) &&
        changeRuns().every((run) => run.status === "completed")
          ? true
          : null,
    );
    const runs = changeRuns();
    expect(runs).toHaveLength(2);

    // Current maintenance delivers the latest exact source snapshot, rather
    // than the retired data-run diff envelope. Its interpretation coverage
    // must match the final semantic source revision after the folded edits.
    expect(
      db
        .prepare(
          `SELECT 1 FROM knowledge_discovery_coverage c JOIN documents d ON d.id=c.subject_id
      WHERE d.id=? AND c.phase='interpretation' AND c.input_revision=${knowledgeSourceRevisionSql("d")} AND c.status='considered'`,
        )
        .get(docId),
    ).toBeDefined();
    expect(db.prepare("SELECT content FROM documents WHERE id=?").get(docId)).toMatchObject({
      content: rev2,
    });
    // No prior version outlives the queue row: settling strips the fold
    // snapshot + diff text; the reference-shaped rest is retained. This holds
    // for every run that touched the source, including ambient discovery.
    for (const run of runs) expect(run.status).toBe("completed");
    for (const run of runsForDoc(db, docId)) {
      expect(run.payload_json).not.toContain("snapshot");
      expect(run.payload_json).not.toContain("diff");
      expect(run.payload_json).not.toContain("rev-alpha");
      expect(run.payload_json).not.toContain("rev-beta");
      expect(JSON.parse(run.payload_json as string)).toMatchObject({
        focus: "knowledge-maintenance",
        batchId: expect.any(String),
      });
    }
  }, 90_000);

  test("concurrent same-commitment arrival at N>=2 mints exactly one loop (criterion 4)", async () => {
    const arc = arcById(ARCS, "concurrent");
    const marker = arc.marker!;
    const [a, b] = [arc.steps[0]!.doc, arc.steps[1]!.doc];
    await harness.pushDocuments([
      {
        externalId: a.externalId,
        documentType: a.documentType,
        title: a.title,
        content: a.content,
      },
      {
        externalId: b.externalId,
        documentType: b.documentType,
        title: b.title,
        content: b.content,
      },
    ]);

    const completedBySource = new Map<string, string[]>();
    // Both source interpretations complete, including any contention handoff.
    for (const doc of [a, b]) {
      const docId = await waitFor(`document row for ${doc.externalId}`, () =>
        docIdByExternal(db, doc.externalId),
      );
      await waitFor(`completed run for ${doc.externalId}`, () => {
        const settled = completedSourceRuns(docId);
        if (!settled.length) return null;
        completedBySource.set(
          docId,
          settled.map((run) => run.id),
        );
        return true;
      });
    }

    // ...but exactly ONE loop exists: the losing run's reconciliation saw the
    // winning run's loop and routes its source to that exact canonical owner.
    // An adoption needs no redundant ledger mutation.
    expect(loopsWithMarker(db, marker)).toHaveLength(1);
    const creates = server.calls.filter(
      (c) =>
        c.emitted.kind === "tool" &&
        c.emitted.name === "open_loop_create" &&
        String((c.emitted.args as { title?: unknown }).title ?? "").includes(marker),
    );
    expect(creates.length).toBeGreaterThanOrEqual(1);
    const winner = loopsWithMarker(db, marker)[0]!;
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM observation_related_loops WHERE observation_id IN (SELECT id FROM observations WHERE state IN ('live','held')) AND loop_id=?",
        )
        .get(winner.id),
    ).toEqual({ n: 1 });
    const obs = new BrainObs(harness);
    const adoptedBy = new Set<string>();
    for (const [sourceId, runs] of completedBySource) {
      for (const runId of runs) {
        if (runId === winner.created_by_run) continue;
        const attempts = new Set(
          (await obs.transcripts({ runId })).items.map((row) => row.attempt),
        );
        for (const attempt of attempts) {
          const steps = await obs.executedTools(runId, attempt);
          const fetched = steps.findIndex(
            (step) =>
              step.tool === "open_loop_fetch" &&
              step.args.id === winner.id &&
              step.result?.kind === "structured" &&
              step.result.data?.id === winner.id &&
              step.result.data?.title === winner.title,
          );
          if (fetched < 0) continue;
          for (let index = fetched + 1; index < steps.length; index++) {
            const step = steps[index]!;
            if (
              step.tool !== "knowledge_discovery_complete" ||
              step.args.id !== `source:${sourceId}` ||
              step.result?.kind !== "structured" ||
              !Array.isArray(step.args.targets) ||
              !step.args.targets.includes(winner.id)
            )
              continue;
            const offered = steps
              .slice(0, index)
              .reverse()
              .flatMap((prior) => {
                const items =
                  prior.tool === "knowledge_next_frontier" && prior.result?.kind === "structured"
                    ? prior.result.data?.items
                    : undefined;
                return Array.isArray(items) ? items : [];
              })
              .find((item) => item?.id === step.args.id);
            if (
              !offered ||
              typeof offered.inputFingerprint !== "string" ||
              offered.inputFingerprint !== step.args.inputFingerprint
            )
              continue;
            const sourceRevision = offered.source?.sourceRevision ?? offered.source?.contentHash;
            expect(typeof sourceRevision).toBe("string");
            expect(
              db
                .prepare(
                  `SELECT 1 FROM knowledge_discovery_targets
              WHERE source_id=? AND source_revision=? AND node_id=?`,
                )
                .get(sourceId, sourceRevision, winner.id),
            ).toBeDefined();
            adoptedBy.add(runId);
          }
        }
      }
    }
    expect(
      adoptedBy.size,
      "a non-creator must freshly read the winner and complete its offered source against that owner",
    ).toBeGreaterThanOrEqual(1);
  }, 90_000);

  test("bulk mail, old reference material and web ephemera create no obligations", async () => {
    const bulk = arcById(ARCS, "distractor-bulk").steps[0]!.doc;
    const stale = arcById(ARCS, "distractor-stale").steps[0]!.doc;
    await pushArcDoc(harness, bulk);
    await pushArcDoc(harness, stale);
    await harness.pushDocument({
      externalId: "arc-distractor-webpage",
      documentType: "webpage",
      title: "Some article",
      content: "web ephemera the waker must skip",
    });

    await sleep(2_500);
    for (const externalId of [bulk.externalId, stale.externalId, "arc-distractor-webpage"]) {
      const docId = docIdByExternal(db, externalId);
      expect(docId, externalId).not.toBeNull();
      await waitFor(`current negative-source interpretation ${externalId}`, () =>
        db
          .prepare(
            `SELECT 1 FROM knowledge_discovery_coverage c JOIN documents d ON d.id=c.subject_id
         WHERE d.id=? AND c.input_revision=${knowledgeSourceRevisionSql("d")} AND c.phase='interpretation' AND c.status IN ('considered','gated')`,
          )
          .get(docId)
          ? true
          : null,
      );
      expect(
        db
          .prepare(
            "SELECT (SELECT COUNT(*) FROM open_loop_docs WHERE doc_id=?) + (SELECT COUNT(*) FROM observation_citations WHERE doc_id=?) AS n",
          )
          .get(docId, docId),
      ).toEqual({ n: 0 });
    }
  }, 60_000);

  test("an eligible but unimportant datum completes a run with zero mutations", async () => {
    const boring = arcById(ARCS, "distractor-boring").steps[0]!.doc;
    const loopsBefore = (
      db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM open_loops").get() ?? { n: 0 }
    ).n;
    const observationsBefore = (
      db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM observations").get() ?? { n: 0 }
    ).n;

    await pushArcDoc(harness, boring);
    const docId = await waitFor(`document row for ${boring.externalId}`, () =>
      docIdByExternal(db, boring.externalId),
    );
    await waitFor(`completed run for ${boring.externalId}`, () => {
      const done = completedSourceRuns(docId);
      return done.length >= 1 ? true : null;
    });

    const after = {
      loops: (
        db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM open_loops").get() ?? { n: 0 }
      ).n,
      observations: (
        db.prepare<[], { n: number }>("SELECT COUNT(*) AS n FROM observations").get() ?? { n: 0 }
      ).n,
    };
    expect(after.loops).toBe(loopsBefore);
    expect(after.observations).toBe(observationsBefore);

    // The scripted transcript confirms: fetch, then done — no mutations.
    const calls = server.calls.filter((c) => c.docId === docId);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) {
      if (call.emitted.kind === "tool") {
        expect(["fetch_many", "knowledge_discovery_complete"]).toContain(call.emitted.name);
      }
    }
  }, 90_000);

  test("a bare same-thread confirmation reconciles onto its loop via identity (no duplicate)", async () => {
    // The confirmation has no lexical marker: the actual thread edge must
    // let current maintenance adopt the already tracked obligation.
    const [requestDoc, confirmDoc] = [THREAD.arc.steps[0]!.doc, THREAD.arc.steps[1]!.doc];
    await pushArcDoc(harness, requestDoc);
    const reqDocId = await waitFor(`request doc row ${requestDoc.externalId}`, () =>
      docIdByExternal(db, requestDoc.externalId),
    );
    const loop = await waitFor(
      `open loop for ${THREAD.marker}`,
      () => loopsWithMarker(db, THREAD.marker)[0] ?? null,
    );
    await waitFor("request interpretation completed", () =>
      completedSourceRuns(reqDocId).length > 0 ? true : null,
    );
    const creatingRun = loop.created_by_run;
    await pushArcDoc(harness, confirmDoc);
    const confDocId = await waitFor("confirmation document", () =>
      docIdByExternal(db, confirmDoc.externalId),
    );
    // Link extraction resolves the two messages into a part-of-thread edge.
    await waitFor("resolved part-of-thread edge between the two thread messages", () => {
      const row = db
        .prepare<[string, string, string, string], { c: number }>(
          `SELECT COUNT(*) AS c FROM document_links WHERE link_type = 'part-of-thread'
             AND ((source_doc_id = ? AND target_doc_id = ?)
                OR (source_doc_id = ? AND target_doc_id = ?))`,
        )
        .get(reqDocId, confDocId, confDocId, reqDocId);
      return (row?.c ?? 0) > 0 ? true : null;
    });

    await waitFor("confirmation run completed", () =>
      completedSourceRuns(confDocId).length > 0 ? true : null,
    );

    // Reconciled, not duplicated: still exactly one loop, now closed, and the
    // confirmation run did NOT create it — it adopted the existing loop.
    const hits = loopsWithMarker(db, THREAD.marker);
    expect(
      hits,
      JSON.stringify(
        server.calls
          .filter((c) => c.docId === reqDocId || c.docId === confDocId)
          .map((c) => ({ runId: c.runId, docId: c.docId, emitted: c.emitted })),
      ),
    ).toHaveLength(1);
    expect(hits[0]!.state).toBe("done");
    expect(hits[0]!.created_by_run).toBe(creatingRun);

    // The confirmation run minted nothing and closed the existing loop — its
    // transcript shows an open_loop_update, never an open_loop_create.
    const confCalls = server.calls.filter((c) => c.docId === confDocId);
    const created = confCalls.filter(
      (c) => c.emitted.kind === "tool" && c.emitted.name === "open_loop_create",
    );
    expect(created).toHaveLength(0);
    const updated = confCalls.some(
      (c) => c.emitted.kind === "tool" && c.emitted.name === "open_loop_update",
    );
    expect(updated).toBe(true);
  }, 120_000);

  test("cost accounting: scripted usage lands in the per-day spend totals", async () => {
    const spend = (await harness.gatewayJson("/admin/brain/spend")) as {
      items: Array<{ day: string; runs: number; promptTokens: number; completionTokens: number }>;
    };
    expect(spend.items.length).toBeGreaterThanOrEqual(1);
    const today = spend.items[0]!;
    expect(today.runs).toBeGreaterThan(0);
    expect(today.promptTokens).toBeGreaterThan(0);
    expect(today.completionTokens).toBeGreaterThan(0);
  }, 60_000);

  test("cost accounting: real runs attribute to their cognitive workflow, not their queue kind", async () => {
    // The end-to-end proof of the workflow split: runs driven through the real
    // queue must land in per-workflow buckets. `daily` in particular carries
    // three different procedures, and blending them is what makes a
    // per-workload model decision unanswerable.
    const spend = (await harness.gatewayJson("/admin/cognition/spend")) as {
      rows: Array<{ mechanism: string; mechanismLabel: string; runs: number }>;
    };
    const mechanisms = new Set(spend.rows.map((r) => r.mechanism));
    expect(mechanisms.size).toBeGreaterThan(0);

    // No row may carry a bare queue kind — that is the pre-split attribution.
    const queueKinds = ["data", "daily", "time_based", "feedback", "synthesis", "sweep"];
    expect([...mechanisms].filter((m) => queueKinds.includes(m))).toEqual([]);

    // Nor may a run land in the could-not-decode bucket: every payload this
    // suite enqueues is one the vocabulary is supposed to recognise.
    expect(mechanisms).not.toContain("unrecognized");

    // Current source intake attributes paid work to maintenance.
    expect(mechanisms).toContain("knowledge-maintenance");

    // A `daily` row resolved to a specific procedure rather than the kind —
    // the split's whole point, and `daily` is the kind that multiplexes.
    // Seeded here rather than relying on another test having driven one, so
    // the assertion does not depend on file order.
    const probeDoc = db
      .prepare<[], { id: string; source_id: string }>(
        "SELECT id, source_id FROM documents WHERE source_id NOT LIKE '%open-loop%' ORDER BY id LIMIT 1",
      )
      .get();
    expect(probeDoc, "the synced universe produced at least one source document").toBeDefined();
    const dailyRunId = "run_daily_spend_probe";
    seedLoopAndEnqueueDailyRun(harness, {
      runId: dailyRunId,
      loopId: "loop_daily_spend_probe",
      loopTitle: "Probe loop: reconcile the spend attribution",
      docId: probeDoc!.id,
      sourceId: probeDoc!.source_id,
      now: Date.now(),
    });
    // Waited for on the row itself rather than on the model call that precedes
    // it. The call is recorded when the backend answers; the row is written by
    // the accounting that follows, and nothing bounds the gap between them —
    // so a read taken the moment the call lands is a race the busiest machine
    // loses.
    type SpendRow = { mechanism: string; mechanismLabel: string; runs: number };
    const after = await waitFor(
      () => `daily run ${dailyRunId} to be accounted for`,
      async () => {
        const spend = (await harness.gatewayJson("/admin/cognition/spend")) as {
          rows: SpendRow[];
        };
        return spend.rows.some((r) => r.mechanism === "daily-source-review") ? spend : null;
      },
      30_000,
    );
    expect(after.rows.map((r) => r.mechanism)).toContain("daily-source-review");
    for (const row of after.rows) expect(row.mechanismLabel).toBeTruthy();
  }, 90_000);

  test("a daily run's prompt delta-primes the batched source's own loops", async () => {
    // A real universe document + its source (never the open-loop mirror source).
    const doc = db
      .prepare<[], { id: string; source_id: string }>(
        "SELECT id, source_id FROM documents WHERE source_id NOT LIKE '%open-loop%' ORDER BY id LIMIT 1",
      )
      .get();
    expect(doc, "the synced universe produced at least one source document").toBeDefined();

    const runId = "run_daily_prime_probe";
    const loopTitle = "Probe loop: reconcile the quarterly figures";
    seedLoopAndEnqueueDailyRun(harness, {
      runId,
      loopId: "loop_daily_prime_probe",
      loopTitle,
      docId: doc!.id,
      sourceId: doc!.source_id,
      now: Date.now(),
    });

    // The drainer claims and drives the daily run; the scripted model records
    // its prompt (it has no scripted behaviour for `daily`, but the prompt —
    // built with the delta-prime block — is still captured).
    const call = await waitFor(
      () => `daily run ${runId} to be driven (calls: ${server.calls.map((c) => c.runId)})`,
      () => server.calls.find((c) => c.runId === runId) ?? null,
      30_000,
    );
    expect(call.kind).toBe("daily");
    expect(call.prompt).toContain(`Daily batch review for source "${doc!.source_id}"`);
    // The delta-prime block is present and names THIS source's tracked loop —
    // the agent's own derived state, never inlined source data.
    expect(call.prompt).toContain(loopTitle);
  }, 60_000);
});
