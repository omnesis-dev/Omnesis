// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { expect, test } from "vitest";
import {
  BrainBench,
  compressCognitionCadences,
  seedHistory,
  waitFor,
} from "./brain-bench/index.js";

compressCognitionCadences();

const hour = 3_600_000;
const boot = Date.parse("2034-02-07T08:00:00Z");
const claimed = boot + 60_000;
const interrupted = claimed + hour;
const recovered = interrupted + hour;
const expired = recovered + hour;
const iso = (at: number) => new Date(at).toISOString();
const oldId = "run_courtyard";
const liveKey = "synthesis:collision:ta_courier,ta_roof";
const restrictedKey = "synthesis:collision:ta_key,ta_room";
const hidden = "The kiln room key is in the grey pouch.";
const payload = {
  focus: "collision",
  temporalAnnotationIds: ["ta_courier", "ta_roof"],
  temporalVersions: [2, 1],
  matchedBy: ["time-overlap:2034-02-07..2034-02-07"],
};

test("a live final overlap attempt survives the sweep, then recovers once after a crash", async () => {
  const release = Promise.withResolvers<void>();
  const bench = await BrainBench.start({
    experimental: true,
    universe: "e2e-minimal",
    syncSources: false,
    clock: "virtual",
    initialClockMs: boot,
    brain: {
      bootstrap: { enabled: false },
      derivationBarrier: "0s",
      excludedSources: ["synthetic:keys"],
      collision: {
        enabled: true,
        cadenceHours: 1,
        maxPerSweep: 2,
        annotationContradictions: { enabled: false },
      },
    },
    behaviors: {
      beforeReply: (id) => (id === oldId ? release.promise : undefined),
      behaviors: [
        {
          flavour: "synthesis.collision.temporal",
          plan: { calls: [], finalText: "time-overlap ta_courier ta_roof unrelated" },
        },
      ],
    },
  });
  const pass = async (at: number) => {
    await bench.clock.set(at);
    await bench.markers.waitFor("collision_last_run_at", (v) => v === String(at));
  };
  const reviews = async (key: string) =>
    (await bench.obs.runs({ kind: "synthesis" })).items.filter((r) => r.dedupeKey === key);
  // Persist the same inputs the scheduler would see on an existing installation.
  function entries(
    rows: [id: string, start: number, end: number, revision: number, sentence: string][],
    keyDoc?: string,
  ) {
    bench.withWriteHandle((db) => {
      const add = db.prepare(`INSERT INTO temporal_annotations
        (id,interval_start_ms,interval_end_ms,revision,sentence,precision,created_by_run,created_at,updated_at)
        VALUES (?,?,?,?,?,'range','run_seed',?,?)`);
      for (const row of rows) add.run(...row, boot, boot);
      if (keyDoc)
        db.prepare(
          "INSERT INTO temporal_annotation_documents (annotation_id,document_id) VALUES ('ta_key',?)",
        ).run(keyDoc);
    });
  }

  try {
    await pass(boot);
    entries([
      [
        "ta_courier",
        boot + 6 * hour,
        boot + 7 * hour,
        2,
        "The courier collects the screens at reception.",
      ],
      ["ta_roof", boot + 5 * hour, boot + 8 * hour, 1, "The roof inspection needs no escort."],
    ]);
    // Supply only the retry history. The real drainer must take the fifth claim.
    await bench.clock.set(claimed);
    bench.seedRun({
      id: oldId,
      kind: "synthesis",
      dedupeKey: liveKey,
      payload,
      attempts: 4,
      enqueuedAt: boot,
      nextAttemptAt: claimed,
    });
    await waitFor(
      "the last attempt to reach the puppet",
      () => bench.puppetCalls.find((c) => c.runId === oldId) ?? null,
    );
    await pass(interrupted);
    expect(await reviews(liveKey)).toMatchObject([
      {
        id: oldId,
        attempts: 5,
        status: "pending",
        running: true,
        lastAttemptAt: iso(claimed),
      },
    ]);

    await bench.restartGateway({ signal: "SIGKILL", whileStopped: () => release.resolve() });
    expect((await bench.clock.now()).now).toBe(interrupted);
    expect(await reviews(liveKey)).toMatchObject([
      {
        id: oldId,
        attempts: 5,
        status: "pending",
        running: false,
        lastAttemptAt: iso(claimed),
      },
    ]);

    const doc = seedHistory(bench, {
      id: "doc_key",
      title: "Kiln access",
      content: hidden,
      at: boot,
      sourceId: "synthetic:keys",
    });
    // Still restricted at the last shared millisecond. Only one side ends.
    entries(
      [
        ["ta_key", interrupted, recovered, 1, hidden],
        ["ta_room", interrupted, expired + hour, 1, "The kiln room has been reserved for glazing."],
      ],
      doc,
    );
    await pass(recovered);
    const rows = await reviews(liveKey);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === oldId)).toMatchObject({
      status: "failed",
      attempts: 5,
      completedAt: iso(recovered),
      lastAttemptAt: iso(claimed),
    });
    const successor = rows.find((r) => r.id !== oldId)!;
    expect(successor.enqueuedAt).toBe(iso(recovered));
    expect(bench.runPayload(successor.id)).toEqual(payload);
    await bench.drainUntilQuiet({ includeUpcoming: false });
    expect((await bench.obs.run(successor.id)).run).toMatchObject({
      status: "completed",
      attempts: 1,
      completedAt: iso(recovered),
    });
    const deferred = await reviews(restrictedKey);
    expect(deferred).toMatchObject([
      {
        status: "pending",
        attempts: 0,
        lastAttemptAt: iso(recovered),
        nextAttemptAt: iso(expired),
      },
    ]);

    await pass(expired);
    await bench.drainUntilQuiet();
    expect(await reviews(restrictedKey)).toMatchObject([
      {
        id: deferred[0]!.id,
        status: "completed",
        completedAt: iso(expired),
        usage: null,
      },
    ]);
    expect(await reviews(liveKey)).toHaveLength(2);
    const calls = bench.puppetCalls.filter((c) => c.flavour === "synthesis.collision.temporal");
    expect(calls.map((c) => c.runId)).toEqual([oldId, successor.id]);
    expect(calls[1]!.prompt).toContain("The roof inspection needs no escort.");
    for (const call of bench.puppetCalls) {
      expect(call.runId).not.toBe(deferred[0]!.id);
      expect(call.prompt).not.toContain(hidden);
      expect(call.systemPrompt).not.toContain(hidden);
    }
  } finally {
    release.resolve();
    await bench.destroy();
  }
}, 300_000);
