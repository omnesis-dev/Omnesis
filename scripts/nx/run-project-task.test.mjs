// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { shardArgs } from "./run-project-task.mjs";

describe("sharded affected unit runs", () => {
  test("a project runs only its slice, and an empty slice is not a failure", () => {
    expect(shardArgs({})).toEqual([]);
    expect(shardArgs({ OMNESIS_UNIT_SHARD: "2/6" })).toEqual(["--shard=2/6", "--passWithNoTests"]);
  });

  test("a malformed shard is refused rather than running everything or nothing", () => {
    for (const shard of ["rest", "0/6", "7/6", "2", "2/6/1"])
      expect(() => shardArgs({ OMNESIS_UNIT_SHARD: shard }), shard).toThrow(/K\/N/u);
  });

  test("each shard keeps its own Nx cache entry", () => {
    // Without the shard among the inputs, one slice's cached result would
    // stand in for another's and the other files would never run.
    const nx = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "nx.json"), "utf8"));
    expect(nx.targetDefaults["nx-unit"].inputs).toContainEqual({ env: "OMNESIS_UNIT_SHARD" });
  });
});
