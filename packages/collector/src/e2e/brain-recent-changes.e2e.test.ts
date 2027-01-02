// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { expect, it } from "vitest";
import { BrainBench, compressCognitionCadences, note, waitFor } from "./brain-bench/index.js";
import { knowledgePuppet } from "./brain-bench/knowledge-puppet.js";

compressCognitionCadences();

it("reads a current arrival between two older routine changes without skipping either", async () => {
  const now = Date.parse("2031-04-07T11:00:00Z");
  const earlier = now - 45 * 86_400_000;
  const release = Promise.withResolvers<void>();
  const offered: string[] = [];
  const bench = await BrainBench.start({
    experimental: true,
    syncSources: false,
    clock: "virtual",
    initialClockMs: now,
    brain: {
      bootstrap: { enabled: false },
      derivationBarrier: "0s",
      workerConcurrency: 1,
      knowledge: { routineDelay: "0s", soonDelay: "0s", maxSeeds: 1 },
    },
    behaviors: {
      dynamic: knowledgePuppet({ plan: () => ({ calls: [] }) }),
      beforeReply(id, turn) {
        if (!id || turn.kind !== "tool" || turn.name !== "knowledge_discovery_complete") return;
        offered.push(id);
        return offered.length === 1 ? release.promise : undefined;
      },
    },
  });
  try {
    const queue = async (externalId: string, title: string, at: number) => {
      await bench.push(note({ externalId, title, at }));
      const doc = await bench.docId(externalId);
      const row = await waitFor(
        `a routine batch for ${title}`,
        () =>
          bench.sql
            .prepare<[string], { id: string; tier: string; batchId: string; createdAt: number }>(
              `SELECT b.run_id id,b.tier,b.id batchId,b.created_at createdAt
         FROM knowledge_work w JOIN knowledge_batches b ON b.id=w.batch_id
         WHERE w.subject_kind='source' AND w.subject_id=? AND w.reason='change' AND w.status='batched'`,
            )
            .get(doc) ?? null,
      );
      expect(row.tier).toBe("routine");
      return { doc, run: row.id, batch: row.batchId, createdAt: row.createdAt };
    };
    // Hold the only worker until the other two batches have distinct, past
    // deadlines. Their actual claim order must come from the gateway.
    const first = await queue("dyes", "Pigment sample register", earlier);
    await waitFor("the first interpretation to reach the puppet", () =>
      offered[0] === first.run ? true : null,
    );
    await bench.clock.advance(1_000);
    const second = await queue("index", "Archive shelf index", earlier);
    await bench.clock.advance(1_000);
    const current = await queue("volunteer", "Weekend workshop roster", now);
    expect(offered).toEqual([first.run]);
    const path = "/admin/brain/knowledge/batches";
    const { items } = await bench.harness.gatewayJson<{ items: { id: string }[] }>(
      `${path}?status=all`,
    );
    const marker = {
      id: current.batch,
      recentSourceUntil: current.createdAt + 86_400_000,
      lastAttemptAt: null,
    };
    expect(items.find((item) => item.id === second.batch)).toMatchObject({
      recentSourceUntil: null,
      lastAttemptAt: null,
    });
    const pending = items.find((item) => item.id === current.batch);
    expect(pending).toMatchObject(marker);
    expect(pending).not.toHaveProperty("recentSourceWorkId");
    const inspect = () => bench.harness.gatewayJson(`${path}/${current.batch}`);
    expect(await inspect()).toMatchObject(marker);
    release.resolve();
    await bench.drainUntilQuiet({ includeUpcoming: false });
    const expected = [first, current, second];
    expect(offered.filter((run) => expected.some((row) => row.run === run))).toEqual(
      expected.map((row) => row.run),
    );
    const settled = await inspect();
    expect(settled).toMatchObject({ ...marker, lastAttemptAt: expect.any(Number) });
    expect(settled).not.toHaveProperty("recentSourceWorkId");
    for (const row of expected)
      expect((await bench.obs.interpretationsForSource(row.doc)).map((run) => run.id)).toEqual([
        row.run,
      ]);
  } finally {
    release.resolve();
    await bench.destroy();
  }
}, 180_000);
