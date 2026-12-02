// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { attributeRuns, stalledMsWithin } from "./machine-stalls.js";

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
});
