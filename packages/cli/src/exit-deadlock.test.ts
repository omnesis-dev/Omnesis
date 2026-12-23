// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileOnMainThread } from "./exit-deadlock.js";

describe("compileOnMainThread", () => {
  it("sets flags that this Node knows", () => {
    const flags: string[] = [];
    compileOnMainThread((flag) => flags.push(flag));
    // Node ends with an error when it does not know a V8 flag given on its command line.
    const run = spawnSync(process.execPath, [...flags, "-e", "process.exit(3)"], {
      encoding: "utf8",
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(3);
    expect(flags).toEqual(["--no-concurrent-sparkplug", "--no-concurrent-recompilation"]);
  });

  it.each([
    ["index.ts", "compileOnMainThread();"],
    ["desktop/data-operation.ts", "compileOnMainThread();"],
    ["desktop/snapshot-retention-host.ts", 'setFlagsFromString("--no-concurrent-sparkplug");'],
    ["desktop/snapshot-retention-host.ts", 'setFlagsFromString("--no-concurrent-recompilation");'],
  ])("%s runs %s before it loads the program", (entry, call) => {
    const source = readFileSync(new URL(entry, import.meta.url), "utf8");
    expect(source.indexOf(call)).toBeGreaterThan(0);
    expect(source.indexOf(call)).toBeLessThan(source.indexOf("await "));
  });
});
