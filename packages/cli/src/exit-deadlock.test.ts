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

  it.each(["index.ts", "desktop/data-operation.ts", "desktop/snapshot-retention-host.ts"])(
    "%s calls it before it loads the program",
    (entry) => {
      const source = readFileSync(new URL(entry, import.meta.url), "utf8");
      const call = source.indexOf("compileOnMainThread();");
      expect(call).toBeGreaterThan(0);
      expect(call).toBeLessThan(source.indexOf("await "));
    },
  );
});
