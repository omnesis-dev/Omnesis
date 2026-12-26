// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { MATCH_THRESHOLD, matchStrength, matchingSlots, meanVector } from "./relevance.js";

describe("relevance", () => {
  it("keeps the slots over the threshold, best first, up to the limit", () => {
    const scores = Float32Array.of(5, MATCH_THRESHOLD - 0.1, 9, MATCH_THRESHOLD, 5);
    expect(matchingSlots(scores, 10).map((m) => m.slot)).toEqual([2, 0, 4, 3]);
    expect(matchingSlots(scores, 2).map((m) => m.slot)).toEqual([2, 0]);
  });

  it("counts a doubtful match for less than a sure one, and never for nothing", () => {
    const strengths = [MATCH_THRESHOLD, 4, 5, 20].map(matchStrength);
    expect(strengths[0]).toBeCloseTo(0.2);
    expect(strengths[1]).toBeGreaterThan(strengths[0]!);
    expect(strengths[1]).toBeLessThan(1);
    expect(strengths.slice(2)).toEqual([1, 1]);
  });

  it("averages vectors element by element", () => {
    expect([...meanVector([Float32Array.of(1, 0), Float32Array.of(0, 1)])]).toEqual([0.5, 0.5]);
  });
});
