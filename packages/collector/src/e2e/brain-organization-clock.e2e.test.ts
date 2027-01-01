// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { expect, it } from "vitest";
import {
  BrainBench,
  compressCognitionCadences,
  email,
  preserveCurrentOwner,
} from "./brain-bench/index.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";

compressCognitionCadences();
const minute = 60_000;

it("organizes delayed arrivals together on a clock that starts before wall time", async () => {
  const arrival = Date.parse("2025-04-16T13:00:00Z");
  const bench = await BrainBench.start({
    experimental: true,
    universe: "e2e-minimal",
    syncSources: false,
    clock: "virtual",
    initialClockMs: arrival,
    brain: {
      bootstrap: { enabled: false },
      mergeAdjudication: { enabled: false },
      derivationBarrier: "0s",
      documentUpdateDebounce: "0s",
      workerConcurrency: 1,
      knowledge: { soonDelay: "5m", routineDelay: "8m" },
    },
    behaviors: { dynamic: knowledgePuppet({ plan: preserveCurrentOwner }) },
  });
  try {
    expect(await bench.clock.now()).toEqual({ virtual: true, now: arrival });
    const docs = [
      email({
        at: arrival - 11 * minute,
        externalId: "truss",
        title: "Lantern gallery floor plan TL-9906",
        content: "The frame for the hanging lantern must clear the skylight by 12 cm.",
      }),
      email({
        at: arrival - minute,
        externalId: "glass",
        title: "Skylight adjustment",
        content: "The new pane projects 3 cm below the old frame. Measure lantern clearance again.",
      }),
    ];
    await bench.pushAll(docs);
    const ids = await Promise.all(docs.map((doc) => bench.docId(doc.externalId)));
    const quiet = () => bench.drainUntilQuiet({ includeUpcoming: false, timeoutMs: 60_000 });
    const queued = bench.sql.prepare<[string, string], { due: number }>(
      `SELECT due_at AS due FROM knowledge_work WHERE subject_kind='source'
        AND subject_id IN (?, ?) AND reason='change' AND status='pending'`,
    );
    await expect
      .poll(() => queued.all(ids[0]!, ids[1]!), { timeout: 60_000 })
      .toEqual([{ due: arrival + 8 * minute }, { due: arrival + 8 * minute }]);
    await quiet();
    const coverage = bench.sql.prepare<[string, string, string], { id: string }>(
      `SELECT DISTINCT subject_id AS id FROM knowledge_discovery_coverage
        WHERE subject_id IN (?, ?) AND phase=? AND status='considered' ORDER BY subject_id`,
    );
    const covered = (phase: string) => coverage.all(ids[0]!, ids[1]!, phase).map(({ id }) => id);
    expect(covered("interpretation")).toEqual([]);
    await bench.clock.advance(8 * minute);
    const sorted = [...ids].sort();
    await expect.poll(() => covered("interpretation"), { timeout: 60_000 }).toEqual(sorted);
    await quiet();

    // Let the selector run once more even if its first scan saw no ready sources.
    await bench.clock.advance(2 * minute);
    const organized = bench.sql.prepare<[], { runId: string; source: string }>(
      `SELECT b.run_id AS runId, m.source_id AS source FROM knowledge_organization_cohorts c
       JOIN knowledge_batches b ON b.id=c.batch_id JOIN knowledge_organization_members m ON m.cohort_id=c.id
       WHERE c.status='completed' ORDER BY m.source_id`,
    );
    await expect
      .poll(() => organized.all().map(({ source }) => source), { timeout: 60_000 })
      .toEqual(sorted);
    await quiet();
    const runs = new Set(organized.all().map(({ runId }) => runId));
    expect(runs.size).toBe(1);
    expect(covered("organization")).toEqual(sorted);
    const [id] = runs;
    const outcome = async () =>
      (await bench.obs.executedTools(id!)).find((s) => s.tool === "knowledge_organization_complete")
        ?.args;
    await expect
      .poll(outcome, { timeout: 30_000 })
      .toMatchObject({ outcome: "no_page", reasonCode: "insufficient_shared_context" });
    for (const key of ids) expect(await bench.obs.interpretationsForSource(key)).toHaveLength(1);

    // One later measurement changes the meaning of an inconclusive original.
    // An unrelated new arrival must not hide it or force an extra pass.
    const next = [
      email({
        at: arrival + 9 * minute,
        externalId: "ruler",
        title: "Measurement complete",
        content: "TL9906 now clears the skylight by 14 cm after moving the hook.",
      }),
      email({
        at: arrival + 10 * minute,
        externalId: "sails",
        title: "Sailing lesson",
        content: "The instructor will demonstrate how to adjust the jib.",
      }),
    ];
    await bench.pushAll(next);
    const [measurement, other] = await Promise.all(next.map((doc) => bench.docId(doc.externalId)));
    await expect
      .poll(() => queued.all(measurement!, other!), { timeout: 60_000 })
      .toEqual([{ due: arrival + 18 * minute }, { due: arrival + 18 * minute }]);
    await quiet();
    await bench.clock.advance(8 * minute);
    await expect
      .poll(() => coverage.all(measurement!, other!, "interpretation").map(({ id }) => id), {
        timeout: 60_000,
      })
      .toEqual([measurement, other].sort());
    await quiet();
    await bench.clock.advance(2 * minute);
    const second = () => organized.all().filter(({ runId }) => runId !== id);
    await expect
      .poll(() => second().map(({ source }) => source), { timeout: 60_000 })
      .toEqual([measurement, other, ids[0]].sort());
    await quiet();
    expect(new Set(second().map(({ runId }) => runId)).size).toBe(1);
    for (const key of [...ids, measurement!, other!])
      expect(await bench.obs.interpretationsForSource(key)).toHaveLength(1);

    // A later reader must never inherit the writer's model. Verify the
    // rendered configuration and the running gateway after a real restart.
    const inference = () =>
      z
        .object({ inference: z.record(z.string(), z.unknown()) })
        .parse(JSON.parse(readFileSync(join(bench.harness.getConfigDir(), "omnesis.json"), "utf8")))
        .inference;
    expect(inference()).toHaveProperty("assignments.background-agent");
    await bench.harness.restartGateway({ extraInference: { allowRemoteInference: false } });
    expect(inference()).toEqual({ allowRemoteInference: false });
    expect(await bench.harness.gatewayJson("/status")).toMatchObject({
      lab: { brain: true },
      brain: { active: false },
    });
  } finally {
    await bench.destroy();
  }
}, 300_000);

it("spaces identical deferrals across restarts and still pairs a new record before the next review", async () => {
  const start = Date.parse("2027-02-11T11:00:00Z");
  const bench = await BrainBench.start({
    experimental: true,
    universe: "e2e-minimal",
    syncSources: false,
    clock: "virtual",
    initialClockMs: start,
    brain: {
      bootstrap: { enabled: false },
      mergeAdjudication: { enabled: false },
      derivationBarrier: "0s",
      documentUpdateDebounce: "0s",
      workerConcurrency: 1,
      knowledge: { soonDelay: "5m", routineDelay: "8m" },
    },
    behaviors: {
      dynamic: knowledgePuppet({
        plan: preserveCurrentOwner,
        organizationOutcome: () => ({ outcome: "deferred", reasonCode: "awaiting_more_evidence" }),
      }),
    },
  });
  try {
    const group = () =>
      bench.sql
        .prepare<[], { id: string; retry: number; at: number }>(
          `SELECT id,retry_at retry,updated_at at
     FROM knowledge_organization_cohorts WHERE status='deferred' ORDER BY rowid`,
        )
        .all();
    const until = async (n: number) => {
      await expect.poll(() => group().length, { timeout: 60_000 }).toBe(n);
      await bench.drainUntilQuiet({ includeUpcoming: false, timeoutMs: 60_000 });
      return group()[n - 1]!;
    };
    async function interpret(docs: ReturnType<typeof email>[], at: number) {
      await bench.pushAll(docs);
      const ids = await Promise.all(docs.map((d) => bench.docId(d.externalId)));
      await expect
        .poll(
          () =>
            bench.sql
              .prepare<[number], { n: number }>(
                "SELECT COUNT(*) n FROM knowledge_work WHERE reason='change' AND subject_kind='source' AND status='pending' AND due_at=?",
              )
              .get(at + 8 * minute)?.n,
          { timeout: 60_000 },
        )
        .toBe(ids.length);
      await bench.clock.advance(8 * minute);
      await expect
        .poll(
          () =>
            bench.sql
              .prepare<[string], { n: number }>(
                `SELECT count(DISTINCT subject_id) n
        FROM knowledge_discovery_coverage WHERE phase='organization' AND status='considered'
        AND subject_id IN (SELECT value FROM json_each(?))`,
              )
              .get(JSON.stringify(ids))?.n,
          { timeout: 60_000 },
        )
        .toBe(ids.length);
      await bench.drainUntilQuiet({ includeUpcoming: false, timeoutMs: 60_000 });
      await bench.clock.advance(2 * minute);
      return ids;
    }
    const ids = await interpret(
      [
        email({
          at: start - minute,
          externalId: "ink",
          title: "Trial card QK8613",
          content: "Can the pigment survive direct daylight?",
        }),
        email({
          at: start - minute,
          externalId: "shade",
          title: "Porch awning",
          content: "The school has requested a new awning.",
        }),
      ],
      start,
    );
    const first = await until(1);
    expect(first.retry - first.at).toBe(8 * minute);
    await bench.restartGateway();
    await bench.clock.set(first.retry);
    const next = await until(2);
    expect(next.retry - next.at).toBe(16 * minute);
    await bench.restartGateway();
    expect(group()).toHaveLength(2);
    const [latest] = await interpret(
      [
        email({
          at: next.at,
          externalId: "ink-review",
          title: "Pigment test",
          content: "The QK8613 card faded after five hours of sunlight.",
        }),
      ],
      next.at,
    );
    const newGroup = await until(3);
    expect(newGroup.at).toBeLessThan(next.retry);
    expect(newGroup.retry - newGroup.at).toBe(8 * minute);
    const members = bench.sql
      .prepare<[string], { id: string }>(
        "SELECT source_id id FROM knowledge_organization_members WHERE cohort_id=?",
      )
      .all(newGroup.id);
    expect(members.map((r) => r.id).sort()).toEqual([ids[0], latest].sort());
    for (const key of [...ids, latest!])
      expect(await bench.obs.interpretationsForSource(key)).toHaveLength(1);
  } finally {
    await bench.destroy();
  }
}, 300_000);
