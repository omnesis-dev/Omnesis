#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Counts hardcoded `Text("...")` literals in Android Compose source files
 * and compares per-file counts against `scripts/i18n/android-baseline.json`.
 *
 * Usage:
 *   node scripts/i18n/android-audit.mjs           # fail if any file exceeds baseline
 *   node scripts/i18n/android-audit.mjs --update  # rewrite baseline with current counts
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..");
const androidRoot = join(repoRoot, "android");
const baselinePath = join(__dirname, "android-baseline.json");

const TEXT_LITERAL_RE = /\bText\(\s*"(?:[^"\\]|\\.)*"/g;

function walkKotlinMainFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "build" || entry.name === ".gradle") continue;
      walkKotlinMainFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".kt") && full.includes("/src/main/kotlin/")) {
      out.push(full);
    }
  }
  return out;
}

const files = walkKotlinMainFiles(androidRoot).sort();
const current = {};
let total = 0;

for (const file of files) {
  const text = readFileSync(file, "utf8");
  const matches = text.match(TEXT_LITERAL_RE);
  const count = matches ? matches.length : 0;
  if (count > 0) {
    const rel = relative(repoRoot, file).replace(/\\/g, "/");
    current[rel] = count;
    total += count;
  }
}

if (process.argv.includes("--update")) {
  writeFileSync(baselinePath, `${JSON.stringify({ total, files: current }, null, 2)}\n`, "utf8");
  console.log(
    `Updated ${relative(repoRoot, baselinePath)}: ${total} hardcoded Text() literals in ${Object.keys(current).length} files`,
  );
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const regressions = [];

for (const [file, count] of Object.entries(current)) {
  const prev = baseline.files[file] ?? 0;
  if (count > prev) {
    regressions.push(`  ${file}: ${count} > baseline ${prev}`);
  }
}

if (regressions.length > 0) {
  console.error("Android i18n ratchet failed — hardcoded Text() count increased:");
  console.error(regressions.join("\n"));
  process.exit(1);
}

console.log(
  `android-audit: ${total} hardcoded Text() literals in ${Object.keys(current).length} files (baseline ${baseline.total})`,
);
