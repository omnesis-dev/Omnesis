// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { matchBar, matchStrength, matchingSlots, meanVector } from "./relevance.js";

describe("relevance", () => {
  it("keeps the slots over the bar, best first, up to the limit", () => {
    const scores = Float32Array.of(5, 2.9, 9, 3, 5);
    expect(matchingSlots(scores, 3, 10).map((m) => m.slot)).toEqual([2, 0, 4, 3]);
    expect(matchingSlots(scores, 3, 2).map((m) => m.slot)).toEqual([2, 0]);
  });

  it("counts a doubtful match for less than a sure one, and never for nothing", () => {
    const strengths = [6, 8, 10, 40].map((score) => matchStrength(score, 6));
    expect(strengths[0]).toBeCloseTo(0.2);
    expect(strengths[1]).toBeCloseTo(0.6);
    expect(strengths.slice(2)).toEqual([1, 1]);
  });

  /** `count` scores that vary by 1, but for every 500th, which is `outlier`. */
  const ordinary = (count: number, outlier: number) =>
    Float32Array.from({ length: count }, (_, i) =>
      i % 500 === 0 ? outlier : i % 2 === 0 ? 1 : -1,
    );

  it("raises the bar for a model that scores unrelated pictures high now and then", () => {
    expect(matchBar(ordinary(5000, 1))).toBeCloseTo(3);
    expect(matchBar(ordinary(5000, 4))).toBeCloseTo(4);
    // Were the ordinary searches answered by the library, the bar would still be in reach.
    expect(matchBar(ordinary(5000, 9))).toBeCloseTo(5 * Math.sqrt(1 + 80 / 500));
  });

  it("asks a small library for the lowest bar, and matches nothing without a scale", () => {
    expect(matchBar(ordinary(900, 4))).toBeCloseTo(3 * Math.sqrt(1 + 30 / 900));
    expect(matchBar(new Float32Array(2000))).toBe(0);
    expect(matchBar(new Float32Array(0))).toBe(0);
  });

  it("averages vectors element by element", () => {
    expect([...meanVector([Float32Array.of(1, 0), Float32Array.of(0, 1)])]).toEqual([0.5, 0.5]);
  });
});
