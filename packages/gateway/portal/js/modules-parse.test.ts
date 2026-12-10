// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// Every portal script, parsed the way a browser parses it.
//
// The portal ships its JavaScript as native ES modules with no build step.
// Vitest transforms each file before running it, and that transform accepts
// some programs a browser rejects outright — a name imported twice, for
// example, is an early SyntaxError in a real module, so the page that loads it
// never renders, while every unit test of that view still passes. This test
// hands every file to V8's own module parser in a child process, which reports
// exactly the errors a browser would.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const PORTAL_JS = fileURLToPath(new URL(".", import.meta.url));

function portalModules(): string[] {
  return readdirSync(PORTAL_JS, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".js"))
    .map((path) => join(PORTAL_JS, path))
    .sort();
}

const PARSE_EACH = `
const { readFileSync } = require("node:fs");
const { SourceTextModule } = require("node:vm");
const failures = [];
for (const file of JSON.parse(readFileSync(0, "utf8"))) {
  try {
    new SourceTextModule(readFileSync(file, "utf8"), { identifier: file });
  } catch (error) {
    failures.push(file + ": " + (error && error.message));
  }
}
process.stdout.write(JSON.stringify(failures));
`;

function parseFailures(files: readonly string[]): string[] {
  const child = spawnSync(
    process.execPath,
    ["--experimental-vm-modules", "--no-warnings", "-e", PARSE_EACH],
    { input: JSON.stringify(files), encoding: "utf8", timeout: 60_000 },
  );
  if (child.status !== 0) throw new Error(`module parser exited ${child.status}: ${child.stderr}`);
  return JSON.parse(child.stdout) as string[];
}

describe("portal ES modules", () => {
  test("every portal script parses as a browser ES module", () => {
    const files = portalModules();
    expect(files.length).toBeGreaterThan(100);
    expect(parseFailures(files)).toEqual([]);
  });

  test("the parser reports a name imported twice", () => {
    const dir = mkdtempSync(join(tmpdir(), "portal-parse-"));
    try {
      const file = join(dir, "twice.js");
      writeFileSync(file, 'import { t } from "./a.js";\nimport { t } from "./a.js";\nexport { t };\n');
      const failures = parseFailures([file]);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatch(/already been declared/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
