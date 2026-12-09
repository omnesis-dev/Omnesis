#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Counts hardcoded SwiftUI `Text("...")` literals under `ios/Sources/`
 * and compares per-file counts against `scripts/i18n/ios-baseline.json`.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..");
const iosSourcesRoot = join(repoRoot, "ios", "Sources");
const baselinePath = join(__dirname, "ios-baseline.json");

const TEXT_LITERAL_RE = /\bText\(\s*"(?:[^"\\]|\\.)*"/g;

function walkSwiftFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSwiftFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".swift")) {
      out.push(full);
    }
  }
  return out;
}

const files = walkSwiftFiles(iosSourcesRoot).sort();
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
  console.error("iOS i18n ratchet failed — hardcoded Text() count increased:");
  console.error(regressions.join("\n"));
  process.exit(1);
}

console.log(
  `ios-audit: ${total} hardcoded Text() literals in ${Object.keys(current).length} files (baseline ${baseline.total})`,
);
