// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
import { addCycleGaps, openReadCycle, readCycleFrontier } from "./read-cycle.js";

const NOW = "2026-04-02T08:00:00.000Z";
const EARLIER = "2026-04-01T20:00:00.000Z";

afterEach(() => {
  vi.useRealTimers();
});

test("a new walk starts now and a resumed one keeps its start and its gaps", () => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
  const stored = { startedAt: EARLIER, gaps: ["Archive"] };
  expect(openReadCycle(stored, false)).toEqual({ startedAt: NOW });
  const resumed = addCycleGaps(openReadCycle(stored, true), ["Archive", "Shared"]);
  expect(readCycleFrontier(resumed, "read-start")).toEqual({
    cycleStartedAt: EARLIER,
    vouchedThrough: "read-start",
    gaps: ["Archive", "Shared"],
  });
});

test("a resumed walk with no readable start moves no date, whatever it claims", () => {
  for (const stored of [undefined, null, "x", {}, { startedAt: 7 }, { startedAt: "soon" }]) {
    const cycle = addCycleGaps(openReadCycle(stored, true), ["Archive"]);
    expect(readCycleFrontier(cycle, "read-start")).toEqual({ upstreamRead: false });
  }
});
