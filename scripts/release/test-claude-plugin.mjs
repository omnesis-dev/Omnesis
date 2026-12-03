#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Runs the omnesis-watches Claude Code plugin's engine tests: `claude plugin test` reads every
// *.test.ts under a mod's folder, and test files must not ship inside the
// plugin, so the plugin and its engine test are put together in a temporary
// folder for the run.
//
//   node scripts/release/test-claude-plugin.mjs

import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const plugin = join(repoRoot, "plugins", "omnesis-watches");
const engineTest = join(
  repoRoot,
  "scripts",
  "release",
  "omnesis-watches",
  "register.engine-test.ts",
);

const scratch = mkdtempSync(join(tmpdir(), "omnesis-watches-plugin-"));
try {
  const mod = join(scratch, "omnesis-watches");
  cpSync(plugin, mod, { recursive: true });
  cpSync(engineTest, join(mod, "hooks", "register.test.ts"));
  execFileSync("claude", ["plugin", "test", mod], { stdio: "inherit" });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
