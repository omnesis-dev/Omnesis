// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
// @ts-expect-error — portal modules are plain JavaScript.
import { watchFiringEstimateCaveats, watchFiringEstimateText } from "./firing-estimate.js";

test("distinguishes exact firing forecasts from semantic nomination upper bounds", () => {
  expect(watchFiringEstimateText({ perDay: 12, basis: "firings" })).toBe("About 12 a day, judging by recent history.");
  const judged = watchFiringEstimateText({ perDay: 12, basis: "nominations" });
  expect(judged).toContain("Up to about 12 a day");
  expect(judged).toContain("likely fewer");
  expect(watchFiringEstimateText({ perDay: NaN })).toBeNull();
  expect(watchFiringEstimateText({ perDay: null })).toContain("not enough history");
});

test("a rate that rounds to nothing reads as rarely, never as about 0", () => {
  expect(watchFiringEstimateText({ perDay: 0, basis: "firings" })).toBe("Rarely: it would not have fired in recent history.");
  expect(watchFiringEstimateText({ perDay: 0.01, basis: "nominations" })).toContain("Rarely");
  expect(watchFiringEstimateText({ perDay: 0.4, basis: "firings" })).toContain("About 0.4 a day");
});

test("caveats are plain sentences without replay jargon or counts of revisions", () => {
  const caveats = watchFiringEstimateCaveats({ perDay: 0, unavailableRevisions: 2, shortWindowDays: 0.5 });
  expect(caveats).toEqual([
    "Some older documents could not be read, so this is a rough guess.",
    "Based on less than a day of history.",
  ]);
  expect(caveats.join(" ")).not.toMatch(/revision|incomplete|replay/i);
  expect(watchFiringEstimateCaveats({ perDay: 1 })).toEqual([]);
});
