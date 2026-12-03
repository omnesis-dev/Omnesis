// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { TestSpacing } from "./test-spacing.js";

describe("TestSpacing", () => {
  it("lets one test per key through each window, and each key on its own", () => {
    const spacing = new TestSpacing(1_000);
    expect(spacing.take("watch-1", 0)).toBe(true);
    expect(spacing.take("watch-1", 999)).toBe(false);
    expect(spacing.take("watch-2", 999)).toBe(true);
    expect(spacing.take("watch-1", 1_000)).toBe(true);
  });

  it("forgets a key once its window has passed", () => {
    const spacing = new TestSpacing(1_000);
    for (let i = 0; i < 50; i += 1) spacing.take(`watch-${i}`, 0);
    spacing.take("watch-late", 5_000);
    expect((spacing as unknown as { lastAt: Map<string, number> }).lastAt.size).toBe(1);
  });
});
