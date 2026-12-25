// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { attributeRuns, longestOwnMs, stalledMsWithin } from "./machine-stalls.js";

const T = 1_800_000_000_000;

describe("stalledMsWithin", () => {
  test("counts only the part of each stall inside the window", () => {
    expect(stalledMsWithin([T, T + 100], [[T - 50, T + 30]])).toBe(30);
    expect(stalledMsWithin([T, T + 100], [[T + 90, T + 400]])).toBe(10);
    expect(stalledMsWithin([T, T + 100], [[T - 500, T - 1]])).toBe(0);
    expect(stalledMsWithin([T, T + 100], [[T + 101, T + 200]])).toBe(0);
  });

  test("counts time several stalls overlap once", () => {
    const stalls = [
      [T + 10, T + 60],
      [T + 40, T + 80],
      [T + 20, T + 30],
      [T + 90, T + 95],
    ] as const;
    expect(stalledMsWithin([T, T + 100], stalls)).toBe(75);
  });
});

describe("attributeRuns", () => {
  // A 1,131 ms checkpoint, the one a hosted runner reported, while the control
  // thread's own one-page flush took 1,100 ms of it.
  const checkpoint = { endMs: T + 1_131, ms: 1_131 };

  test("a checkpoint the machine stalled with is charged only its own time", () => {
    const [run] = attributeRuns([checkpoint], [[T + 20, T + 1_120]]);
    expect(run).toEqual({ ...checkpoint, stalledMs: 1_100, ownMs: 31 });
  });

  test("a slow checkpoint while the control thread kept going is charged in full", () => {
    const quiet = [
      [T - 2_000, T - 1_900],
      [T + 2_000, T + 2_100],
    ] as const;
    expect(attributeRuns([checkpoint], quiet)[0]!.ownMs).toBe(1_131);
  });

  test("a stall that overlaps only the start forgives only that part", () => {
    expect(attributeRuns([checkpoint], [[T - 1_000, T + 40]])[0]!.ownMs).toBe(1_091);
  });

  test("slack widens the window at its start, and never forgives more than the run took", () => {
    const late = { endMs: T + 1_160, ms: 1_131 };
    expect(attributeRuns([late], [[T - 100, T + 1_120]])[0]!.stalledMs).toBe(1_091);
    expect(attributeRuns([late], [[T - 100, T + 1_120]], 50)[0]!.stalledMs).toBe(1_131);
  });

  // Write probes every 60 ms for 6 s: 10 ms each, except that ten in a row wait
  // 300 ms. The p95 of what each probe is charged tells a machine stall from a
  // writer that held on.
  const probes = Array.from({ length: 100 }, (_, i) => {
    const ms = i >= 40 && i < 50 ? 300 : 10;
    return { endMs: T + i * 60 + ms, ms };
  });
  const p95 = (runs: ReturnType<typeof attributeRuns>) =>
    runs.map((r) => r.ownMs).sort((a, b) => a - b)[95]!;

  test("write probes that waited through a machine stall are charged only their own time", () => {
    const stall = [[T + 40 * 60, T + 50 * 60 + 300]] as const;
    expect(p95(attributeRuns(probes, stall))).toBe(10);
  });

  test("write probes held up while the control thread kept going are charged in full", () => {
    const elsewhere = [[T + 80 * 60, T + 90 * 60]] as const;
    expect(p95(attributeRuns(probes, elsewhere))).toBe(300);
  });
});

describe("longestOwnMs", () => {
  // A background reader's statements: short ones, then the 1,052 ms one a hosted
  // runner reported while its control thread was held up for most of it.
  const statements = [
    { endMs: T + 200, ms: 120 },
    { endMs: T + 1_400, ms: 1_052 },
    { endMs: T + 2_000, ms: 300 },
  ];

  test("a statement that ran through a machine stall is charged only its own time", () => {
    expect(longestOwnMs(statements, [[T + 400, T + 1_300]], 40)).toBe(300);
  });

  test("a slow statement while the control thread kept going is charged in full", () => {
    expect(longestOwnMs(statements, [[T + 2_100, T + 3_000]], 40)).toBe(1_052);
  });

  test("the longest unrecorded statement counts when nothing recorded is longer", () => {
    expect(longestOwnMs([], [], 40)).toBe(40);
    expect(longestOwnMs([{ endMs: T + 1_000, ms: 900 }], [[T, T + 1_000]], 40)).toBe(40);
  });
});
