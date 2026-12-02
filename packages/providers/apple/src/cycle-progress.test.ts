// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { cycleProcessedAfter, cycleProcessedBefore } from "./cycle-progress.js";

describe("cycle progress", () => {
  test("a continuing cycle resumes from the stored position", () => {
    expect(cycleProcessedBefore(true, 200)).toBe(200);
  });

  test("a new cycle starts from 0 whatever the cursor holds", () => {
    expect(cycleProcessedBefore(false, 200)).toBe(0);
  });

  test("a missing or malformed stored position reads as 0", () => {
    for (const stored of [undefined, null, "200", -5, Number.NaN, Infinity, { rows: 1 }]) {
      expect(cycleProcessedBefore(true, stored)).toBe(0);
    }
  });

  test("the position after a page adds its rows and never passes the total", () => {
    expect(cycleProcessedAfter(100, 50, 200)).toBe(150);
    expect(cycleProcessedAfter(180, 50, 200)).toBe(200);
  });
});
