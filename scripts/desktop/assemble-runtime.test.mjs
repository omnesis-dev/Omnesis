// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { removeScratch } from "../runtime/assemble-runtime.mjs";

test("the build folder is removed", () => {
  const scratch = mkdtempSync(join(tmpdir(), "omnesis-assemble-"));
  mkdirSync(join(scratch, "input", "node_modules"), { recursive: true });
  const said = [];
  removeScratch(scratch, undefined, (line) => said.push(line));
  expect(existsSync(scratch)).toBe(false);
  expect(said).toEqual([]);
});

test("a build folder that can't be removed is named, and the build's own error stays", () => {
  const said = [];
  const build = () => {
    try {
      throw new Error("npm ci failed");
    } finally {
      removeScratch(
        "held",
        () => {
          throw new Error("ENOTEMPTY, Directory not empty");
        },
        (line) => said.push(line),
      );
    }
  };
  expect(build).toThrow("npm ci failed");
  expect(said).toEqual(["Could not remove the build folder held: ENOTEMPTY, Directory not empty"]);
});
