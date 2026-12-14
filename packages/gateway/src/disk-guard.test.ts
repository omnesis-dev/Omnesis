// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { tmpdir } from "node:os";
import { describe, it, expect } from "vitest";
import { hasFreeDiskSpace } from "./disk-guard.js";
import { freeDiskBytes } from "./system-info.js";

describe("hasFreeDiskSpace", () => {
  it("is ok when minFreeBytes is 0 (any real volume has ≥0 free)", () => {
    const res = hasFreeDiskSpace(tmpdir(), 0);
    expect(res.ok).toBe(true);
    expect(res.freeBytes).toBeGreaterThanOrEqual(0);
  });

  it("is not ok when the minimum exceeds any plausible free space", () => {
    const res = hasFreeDiskSpace(tmpdir(), Number.MAX_SAFE_INTEGER);
    expect(res.ok).toBe(false);
    // Real volume → a finite, non-negative free figure below the absurd min.
    expect(res.freeBytes).toBeLessThan(Number.MAX_SAFE_INTEGER);
  });

  it("pauses writes if the volume disappears, even with no free space reserve", () => {
    const bogus = "/this/path/does/not/exist/anywhere-omnesis-15";
    expect(freeDiskBytes(bogus)).toBeNull();
    expect(hasFreeDiskSpace(bogus, 0)).toEqual({ ok: false, freeBytes: 0 });
  });
});
