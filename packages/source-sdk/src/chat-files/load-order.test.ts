// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";

// `@omnesis/core` and this package load each other. A program that starts with
// core evaluates this package while core's own exports are not set yet, so
// nothing here may read one while its module loads. Only a fresh process has
// that order: the test runner has loaded both already.
test("a program that starts with core loads", async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      'import "@omnesis/core"; console.log("loaded");',
    ],
    { cwd: fileURLToPath(new URL(".", import.meta.url)) },
  );
  expect(stdout.trim()).toBe("loaded");
}, 30_000);
