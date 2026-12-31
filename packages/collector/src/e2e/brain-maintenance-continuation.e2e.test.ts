// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import {
  BrainBench,
  call,
  compressCognitionCadences,
  email,
  preserveCurrentOwner,
  structuredData,
  waitFor,
} from "./brain-bench/index.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";

compressCognitionCadences();
const createdLoop = z.object({ loop: z.object({ id: z.string() }) });
let bench: BrainBench | undefined;

afterEach(async () => {
  await bench?.destroy();
  bench = undefined;
}, 60_000);

function workshopPlan(loopCount: number) {
  return knowledgePuppet({
    plan(item, ctx, steps) {
      if (item.source)
        return {
          calls: Array.from({ length: loopCount }, (_, index) => {
            const title = `Prepare workshop station ${index + 1}`;
            return [
              call("open_loop_search", { query: title }),
              call("open_loop_create", {
                title,
                description: `${title} before the workshop opens.`,
                docs: [item.source!.id],
                confidence: 0.9,
                importance: 0.5,
              }),
            ];
          }).flat(),
        };
      const preserved = preserveCurrentOwner(item, ctx, steps);
      if (item.node?.kind !== "loop") return preserved;
      // Each owner is read alongside its evidence before its terminal save.
      // Together with discovery this is over 50 useful calls in one batch.
      return {
        calls: [
          call("knowledge_fetch", { id: item.id, editing: true }),
          ...Object.keys(item.inputVersions)
            .filter((ref) => ref.startsWith("source:"))
            .map((ref) => call("knowledge_reference", { ref })),
          ...preserved.calls,
        ],
      };
    },
    targets(_item, steps) {
      return steps.flatMap((step) => {
        if (step.name !== "open_loop_create") return [];
        const parsed = createdLoop.safeParse(structuredData(step.result));
        return parsed.success ? [parsed.data.loop.id] : [];
      });
    },
  });
}

type Plan = ReturnType<typeof knowledgePuppet>;

// Stop after a successful owner save. On the successor, read the remaining
// frontier and stop again, this time without settling anything. The two
// identical final messages must have different consequences.
function pauseTwice(proceed: Plan): Plan {
  let batchId: string | undefined;
  let stalled = false;
  return (ctx, steps) => {
    if (ctx.flavour === "synthesis.knowledge" && ctx.attempt === 1) {
      const last = steps.at(-1);
      const frontier = steps.find((step) => step.name === "knowledge_next_frontier");
      const pause = {
        kind: "final" as const,
        text: "I will leave the remaining station for later.",
      };
      if (
        !batchId &&
        last?.name === "knowledge_save" &&
        steps.some((s) => s.name === "open_loop_create")
      ) {
        batchId = z.object({ batchId: z.string() }).parse(structuredData(frontier!.result)).batchId;
        return pause;
      }
      if (
        batchId &&
        !stalled &&
        steps.length === 1 &&
        frontier &&
        structuredData(frontier.result)?.batchId === batchId
      ) {
        stalled = true;
        return pause;
      }
    }
    return proceed(ctx, steps);
  };
}

function startWorkshop(loopCount: number, earlyStops = false) {
  const plan = workshopPlan(loopCount);
  return BrainBench.start({
    ...(earlyStops ? { clock: "virtual" as const } : {}),
    experimental: true,
    syncSources: false,
    entailment: "accept-all",
    decision: {
      policy: (request) =>
        Object.fromEntries(
          Object.entries(request.questions).map(([key, question]) => {
            if (question.type !== "score") throw new Error(`Unexpected decision ${key}`);
            return [
              key,
              { type: "score" as const, score: question.criteria.length - 1, confidence: 1 },
            ];
          }),
        ),
    },
    brain: {
      bootstrap: { enabled: false },
      derivationBarrier: "0s",
      knowledge: { soonDelay: earlyStops ? "0s" : "1s", routineDelay: "6h", maxStalledHandoffs: 2 },
    },
    behaviors: { dynamic: earlyStops ? pauseTwice(plan) : plan },
  });
}

async function pushWorkshop(bench: BrainBench, loopCount: number) {
  await bench.push(
    email({
      externalId: "continuation-workshop-stations",
      title: "Workshop station preparation",
      content: Array.from(
        { length: loopCount },
        (_, index) => `Prepare workshop station ${index + 1} before the workshop opens.`,
      ).join("\n"),
    }),
  );
  const sourceId = await bench.docId("continuation-workshop-stations");
  // Intake can precede the first batch. Observe admission before asking whether
  // the due queue is quiet so this test cannot pass over future parked work.
  await expect
    .poll(
      () =>
        bench.sql
          .prepare("SELECT 1 FROM knowledge_work WHERE subject_id=? AND batch_id IS NOT NULL")
          .get(sourceId),
      { timeout: 60_000 },
    )
    .toBeDefined();
  return sourceId;
}

it("continues a paid maintenance batch beyond the tool cap without replaying settled frontiers", async () => {
  const loopCount = 12;
  bench = await startWorkshop(loopCount);
  const sourceId = await pushWorkshop(bench, loopCount);
  await bench.drainUntilQuiet({ includeUpcoming: false, timeoutMs: 120_000 });
  const sourceBatch = bench.sql
    .prepare<[string], { batch_id: string; status: string }>(
      `SELECT w.batch_id,b.status FROM knowledge_work w
       JOIN knowledge_batches b ON b.id=w.batch_id
       WHERE w.subject_kind='source' AND w.subject_id=? ORDER BY w.created_at LIMIT 1`,
    )
    .get(sourceId)!;
  expect(sourceBatch.status).toBe("completed");
  const runs = (await bench.obs.runs({ kind: "synthesis" })).items.filter((run) => {
    const trigger = z.object({ batchId: z.string() }).safeParse(run.trigger);
    return trigger.success && trigger.data.batchId === sourceBatch.batch_id;
  });
  expect(runs.length).toBeGreaterThanOrEqual(2);
  for (const run of runs) {
    expect(run.status).toBe("completed");
    expect(run.usage?.promptTokens).toBeGreaterThan(0);
    expect(run.usage?.completionTokens).toBeGreaterThan(0);
    expect((await bench.obs.run(run.id)).transcripts.length).toBeGreaterThan(0);
  }
  const attempts = await Promise.all(
    runs.flatMap(async (run) => {
      const detail = await bench!.obs.run(run.id);
      return Promise.all(
        detail.transcripts.map(
          async ({ fileName }) => (await bench!.obs.transcript(fileName)).transcript,
        ),
      );
    }),
  );
  // A capped attempt keeps its paid usage/transcript even though durable progress
  // settles its queue row and continues the same batch in a new segment.
  expect(attempts.flat().some((attempt) => attempt.outcome === "failed")).toBe(true);
  expect(attempts.flat().every((attempt) => attempt.usage !== null)).toBe(true);
  const segments = await Promise.all(runs.map((run) => bench!.obs.executedTools(run.id)));
  const tools = segments.flat();
  expect(tools.length).toBeGreaterThan(50);
  expect(segments.every((segment) => segment.length <= 50)).toBe(true);
  const discoveries = tools.filter((step) => step.tool === "knowledge_discovery_complete");
  expect(discoveries).toHaveLength(1);
  expect(discoveries[0]!.args.targets).toHaveLength(loopCount);
  const saves = tools.filter((step) => step.tool === "knowledge_save");
  expect(saves).toHaveLength(loopCount);
  expect(new Set(saves.map((step) => step.args.inputFingerprint)).size).toBe(loopCount);
  expect((await bench.obs.loops()).items).toHaveLength(loopCount);
}, 180_000);

const paidUsage = z.object({
  promptTokens: z.number().positive(),
  completionTokens: z.number().positive(),
  toolCalls: z.number().positive().lt(50),
  toolErrors: z.literal(0),
});

async function maintenanceSpend(b: BrainBench) {
  return (await b.obs.mechanismSpend()).rows
    .filter((row) => row.mechanism === "knowledge-maintenance")
    .reduce(
      (total, row) => ({
        runs: total.runs + row.runs,
        promptTokens: total.promptTokens + row.promptTokens,
        completionTokens: total.completionTokens + row.completionTokens,
      }),
      { runs: 0, promptTokens: 0, completionTokens: 0 },
    );
}

it("continues a clean early stop after durable progress but retries a read-only stop on the same successor", async () => {
  const b = await startWorkshop(2, true);
  bench = b;
  await b.drainUntilQuiet();
  const { now } = await b.clock.now();
  const sourceId = await pushWorkshop(b, 2);
  // The frozen clock keeps the retry parked. A successful handoff, in
  // contrast, must admit its successor without advancing the clock.
  const paused = b.sql.prepare<[string, number], { batchId: string; id: string; due: number }>(
    `SELECT b.id AS batchId,r.id,r.next_attempt_at AS due
     FROM knowledge_work w JOIN knowledge_batches b ON w.batch_id=b.id
     JOIN cognition_runs r ON b.run_id=r.id
     WHERE w.subject_kind='source' AND w.subject_id=? AND r.status='pending'
       AND r.attempts>0 AND r.last_error IS NOT NULL AND r.next_attempt_at>?`,
  );
  const retry = await waitFor(
    "the read-only attempt to enter backoff",
    () => paused.get(sourceId, now) ?? null,
    90_000,
  );
  const batchRuns = async () =>
    (await b.obs.runs({ kind: "synthesis" })).items.filter(
      (r) => z.object({ batchId: z.literal(retry.batchId) }).safeParse(r.trigger).success,
    );
  const runs = await batchRuns();
  expect(runs).toHaveLength(2);
  const first = runs.find((r) => r.id !== retry.id)!;
  expect(first).toMatchObject({
    status: "completed",
    attempts: 1,
    context: { handoffReason: "partial_progress" },
  });
  expect(b.runPayload(first.id)).toMatchObject({
    continuedByRunId: retry.id,
    batchId: retry.batchId,
  });
  expect(b.runPayload(retry.id)).toMatchObject({
    continuedFromRunId: first.id,
    batchId: retry.batchId,
  });
  expect(b.runPayload(retry.id)).not.toHaveProperty("stalledHandoffs");
  expect(runs.find((r) => r.id === retry.id)).toMatchObject({ status: "pending", attempts: 1 });

  const segment = await b.obs.executedTools(first.id);
  const discoveries = segment.filter((step) => step.tool === "knowledge_discovery_complete");
  const saved = segment.filter((step) => step.tool === "knowledge_save");
  expect(discoveries).toHaveLength(1);
  expect(discoveries[0]!.args.targets).toHaveLength(2);
  expect(saved).toHaveLength(1);
  const firstSave = saved[0]!.args.inputFingerprint;
  const frontier = b.sql.prepare<
    [string],
    { fingerprint: string; settled: number; attempts: number }
  >(
    `SELECT input_fingerprint AS fingerprint,attempts,status IN ('changed','unchanged','skipped') AS settled
     FROM knowledge_frontier WHERE batch_id=?`,
  );
  const offered = frontier.all(retry.batchId);
  expect(offered.filter((row) => row.settled).map((row) => row.fingerprint)).toEqual(
    expect.arrayContaining([discoveries[0]!.args.inputFingerprint, firstSave]),
  );
  const left = offered.filter((row) => !row.settled);
  expect(left).toHaveLength(1);
  // A probe, a read and a retry still represent just one presented input.
  expect(left[0]!.attempts).toBe(1);
  const readOnly = await b.obs.executedTools(retry.id, 1);
  expect(readOnly.map((step) => step.tool)).toEqual(["knowledge_next_frontier"]);
  expect(readOnly[0]!.result?.data?.items).toEqual([
    expect.objectContaining({ inputFingerprint: left[0]!.fingerprint }),
  ]);

  const attempt = async (runId: string, n: number) => {
    const entries = (await b.obs.transcripts({ runId })).items.filter(
      (entry) => entry.attempt === n,
    );
    expect(entries).toHaveLength(1);
    return (await b.obs.transcript(entries[0]!.fileName)).transcript;
  };
  const progress = await attempt(first.id, 1);
  const stall = await attempt(retry.id, 1);
  expect(progress.finalText).toBe(stall.finalText);
  expect(stall.outcome).toBe("failed");
  const progressUsage = paidUsage.parse(progress.usage);
  const stallUsage = paidUsage.parse(stall.usage);
  expect(first.usage).toMatchObject(progressUsage);
  expect(stallUsage.toolCalls).toBe(1);
  // Independent maintenance batches can settle during intake. Account for
  // their recorded usage separately. Our handoff must add exactly one run
  // plus the tokens from both attempts, even while the retry is parked.
  const other = (await b.obs.runs({ kind: "synthesis" })).items.filter((run) => {
    const parsed = z.object({ batchId: z.string() }).safeParse(run.trigger);
    return parsed.success && parsed.data.batchId !== retry.batchId && run.status === "completed";
  });
  const before = other.reduce(
    (sum, run) => {
      expect(run.attempts).toBe(1);
      const usage = paidUsage.parse(run.usage);
      return {
        runs: sum.runs + 1,
        promptTokens: sum.promptTokens + usage.promptTokens,
        completionTokens: sum.completionTokens + usage.completionTokens,
      };
    },
    { runs: 0, promptTokens: 0, completionTokens: 0 },
  );
  expect(await maintenanceSpend(b)).toEqual({
    runs: before.runs + 1,
    promptTokens: before.promptTokens + progressUsage.promptTokens + stallUsage.promptTokens,
    completionTokens:
      before.completionTokens + progressUsage.completionTokens + stallUsage.completionTokens,
  });

  await b.clock.set(retry.due);
  await b.drainUntilQuiet({ includeUpcoming: false, timeoutMs: 90_000 });
  const final = await batchRuns();
  expect(final).toHaveLength(2);
  const resumed = final.find((r) => r.id === retry.id)!;
  expect(resumed).toMatchObject({ status: "completed", attempts: 2 });
  expect(b.runPayload(resumed.id)).not.toHaveProperty("continuedByRunId");
  const completed = await attempt(resumed.id, 2);
  expect(completed.outcome).toBe("completed");
  expect(resumed.usage).toMatchObject(paidUsage.parse(completed.usage));
  const rest = await b.obs.executedTools(resumed.id, 2);
  expect(
    rest.some((s) => s.tool === "knowledge_discovery_complete" || s.tool === "open_loop_create"),
  ).toBe(false);
  expect(
    rest.filter((s) => s.tool === "knowledge_save").map((s) => s.args.inputFingerprint),
  ).toEqual([left[0]!.fingerprint]);
  expect(frontier.all(retry.batchId)).toHaveLength(offered.length);
  expect(frontier.all(retry.batchId).every((row) => row.settled)).toBe(true);
  expect(
    frontier.all(retry.batchId).find((row) => row.fingerprint === left[0]!.fingerprint)?.attempts,
  ).toBe(2);
  expect(
    b.sql.prepare("SELECT run_id,status FROM knowledge_batches WHERE id=?").get(retry.batchId),
  ).toEqual({ run_id: retry.id, status: "completed" });
  expect((await b.obs.loops()).items).toHaveLength(2);
}, 240_000);
