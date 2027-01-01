// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, writeFileSync } from "node:fs";
import { mock } from "node:test";
import { CLOCK, type Archive } from "./schema.mjs";
import { measure } from "./measure.mjs";
import type { Hybrid } from "./store.mjs";

// One child per arm. The data, synthetic clock and tool receipts never
// persist across runs. The parent owns the private output pipe.
if (process.env.NODE_ENV !== "test" || process.env.ARCHIVE_EVAL_WORKER !== "1")
  throw Error("Use run.mts");
const { archive, hybrid, survey } = JSON.parse(readFileSync(0, "utf8")) as {
  archive: Archive;
  hybrid?: Hybrid;
  survey: boolean;
};
mock.timers.enable({ apis: ["Date"], now: CLOCK });
try {
  const result = await measure(archive, survey, hybrid);
  writeFileSync(3, JSON.stringify(result));
} finally {
  mock.timers.reset();
}
