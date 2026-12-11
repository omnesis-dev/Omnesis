// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { SYNTHETIC_INPUTS_DIR_ENV, materializeSyntheticFiles } from "./files.js";
let root: string;
const host = () => ({ stateDir: root, configDir: root });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "synthetic-materializer-test-"));
});
afterEach(() => {
  delete process.env[SYNTHETIC_INPUTS_DIR_ENV];
  rmSync(root, { recursive: true, force: true });
});
describe("isolated synthetic input files", () => {
  test("unchanged contents retain mtime for real source incremental scans", () => {
    const path = materializeSyntheticFiles(host(), "fixture", [
      { path: "notes/sample.txt", content: "Invented sample text" },
    ]);
    const at = statSync(join(path, "notes/sample.txt")).mtimeMs;
    materializeSyntheticFiles(host(), "fixture", [
      { path: "notes/sample.txt", content: "Invented sample text" },
    ]);
    expect(readFileSync(join(path, "notes/sample.txt"), "utf8")).toBe("Invented sample text");
    expect(statSync(join(path, "notes/sample.txt")).mtimeMs).toBe(at);
  });
  test("removed fixtures retire only previously owned files", () => {
    const path = materializeSyntheticFiles(host(), "fixture", [
      { path: "retired.txt", content: "Invented old input" },
    ]);
    materializeSyntheticFiles(host(), "fixture", []);
    expect(existsSync(join(path, "retired.txt"))).toBe(false);
  });
  test.each(["../escape", "/absolute", "nested/../escape", ".", "nested//file"])(
    "rejects escaping or ambiguous path %s",
    (path) => {
      expect(() =>
        materializeSyntheticFiles(host(), "fixture", [{ path, content: "forbidden" }]),
      ).toThrow();
    },
  );
  test("existing symlink cannot redirect a file write outside owned tree", () => {
    const path = materializeSyntheticFiles(host(), "fixture", []);
    symlinkSync(root, join(path, "redirect"));
    expect(() =>
      materializeSyntheticFiles(host(), "fixture", [
        { path: "redirect/escape.txt", content: "forbidden" },
      ]),
    ).toThrow("owned directory");
  });
  test("missing state dir refuses operator-default fallback", () => {
    expect(() => materializeSyntheticFiles(undefined, "fixture", [])).toThrow(
      "host state directory",
    );
  });
  test("collectors hosting one account share inputs while keeping their own state", () => {
    process.env[SYNTHETIC_INPUTS_DIR_ENV] = join(root, "inputs");
    const collector = (name: string) => {
      const configDir = join(root, "collectors", name);
      return { configDir, stateDir: join(configDir, "notes", "maya") };
    };
    const files = [{ path: "sample.txt", content: "Invented sample text" }];
    const laptop = materializeSyntheticFiles(collector("laptop"), "fixture", files);
    const desktop = materializeSyntheticFiles(collector("desktop"), "fixture", files);
    expect(laptop).toBe(join(root, "inputs", "notes", "maya", "synthetic-fixture"));
    expect(desktop).toBe(laptop);
    expect(existsSync(join(root, "collectors"))).toBe(false);
  });
  test("shared inputs refuse a state directory outside the config directory", () => {
    process.env[SYNTHETIC_INPUTS_DIR_ENV] = join(root, "inputs");
    expect(() =>
      materializeSyntheticFiles(
        { configDir: join(root, "config"), stateDir: join(root, "elsewhere") },
        "fixture",
        [],
      ),
    ).toThrow("inside the host config directory");
  });
});
