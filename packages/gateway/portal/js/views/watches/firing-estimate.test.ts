// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
// @ts-expect-error — portal modules are plain JavaScript.
import { watchFiringEstimateText } from "./firing-estimate.js";

test("distinguishes exact firing forecasts from semantic nomination upper bounds", () => {
  expect(watchFiringEstimateText({ perDay: 12, basis: "firings" })).toContain("12 firings per day");
  const judged = watchFiringEstimateText({ perDay: 12, basis: "nominations" });
  expect(judged).toContain("12 candidates per day");
  expect(judged).toContain("actual firing rate may be lower");
  expect(watchFiringEstimateText({ perDay: NaN })).toBeNull();
  expect(watchFiringEstimateText({ perDay: null })).toContain("could not estimate");
});
