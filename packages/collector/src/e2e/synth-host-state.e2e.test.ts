// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { SOURCE_FILTERS_LAB } from "./source-filter-corpus.js";

const reads = vi.hoisted(() => ({
  armed: false,
  paths: [] as string[],
  gate: Promise.resolve(),
  release: () => {},
}));

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async readFile(...args: unknown[]) {
      const path = String(args[0]);
      if (reads.armed && path.split(/[\\/]/u).at(-1) === "file-identities.json") {
        reads.paths.push(path);
        if (reads.paths.length === 2) reads.release();
        // Both real providers have begun reading before either can publish.
        await reads.gate;
      }
      return Reflect.apply(actual.readFile, actual, args);
    },
  };
});

const SOURCE = "local-files:files-maya";
let harness: SyntheticE2EHarness;
beforeAll(async () => {
  harness = new SyntheticE2EHarness({
    gatewayMode: "synthetic-experimental",
    universe: "folder-filters",
    labFeatures: SOURCE_FILTERS_LAB,
  });
  await harness.start();
}, 240_000);
afterAll(async () => {
  reads.armed = false;
  reads.release();
  await harness?.destroy();
}, 30_000);

test("concurrent simulated collectors own independent durable source state", async () => {
  const devices = harness.devicesForSource(SOURCE);
  expect(devices).toHaveLength(2);
  const identities = async () => {
    const result = await harness.gatewayJson<{ rows: Array<[string, string]> }>("/sql", {
      method: "POST",
      body: JSON.stringify({
        sql: `SELECT id, stream_id FROM documents WHERE source_id = '${SOURCE}' ORDER BY id`,
      }),
    });
    return result.rows;
  };
  let previous: Array<[string, string]> | undefined;
  for (let round = 0; round < 2; round++) {
    const events: Array<{ event: string; rosterId: string }> = [];
    const unlisten = harness.onStatusChange((change, device) => {
      if (change.sourceId === SOURCE)
        events.push({ event: change.event, rosterId: device.rosterId });
    });
    reads.paths = [];
    let timedOut = false;
    reads.gate = new Promise<void>((resolve) => {
      reads.release = resolve;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      reads.release();
    }, 10_000);
    reads.armed = true;
    try {
      await harness.triggerSyncAndWait(SOURCE, 90_000);
    } finally {
      reads.armed = false;
      clearTimeout(timer);
      reads.release();
      unlisten();
    }
    expect(timedOut, "Both collector journal reads must overlap").toBe(false);
    expect(events.filter((event) => event.event === "sync.error")).toEqual([]);
    expect(
      new Set(
        events.filter((event) => event.event === "sync.completed").map((event) => event.rosterId),
      ),
    ).toEqual(new Set(devices.map((device) => device.rosterId)));
    expect(reads.paths).toHaveLength(2);
    expect(new Set(reads.paths).size).toBe(2);
    for (const path of reads.paths) {
      const journal = JSON.parse(await readFile(path, "utf8")) as {
        fileMap: Record<string, unknown>;
      };
      expect(Object.keys(journal.fileMap)).toHaveLength(6);
    }
    const current = await identities();
    expect(current).toHaveLength(12);
    const streams = new Map<string, number>();
    for (const [, stream] of current) streams.set(stream, (streams.get(stream) ?? 0) + 1);
    expect([...streams.values()].sort()).toEqual([6, 6]);
    if (previous) expect(current).toEqual(previous);
    previous = current;
  }
}, 240_000);
