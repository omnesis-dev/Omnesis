#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Test-stability guard: finds, in test files, the constructs that pass on a
// quiet developer machine and fail on a loaded CI runner, and fails when a
// change adds one. Each changed test file is compared with its version on the
// base branch, so occurrences that were already there never fail and nothing
// has to be recorded. docs/writing-stable-tests.md explains each rule and what
// to write instead.
//
//   node scripts/test-stability.mjs [--base <ref>]   check this tree against
//                                                    its merge base with <ref>
//                                                    (default origin/main)
//   node scripts/test-stability.mjs --list           print every occurrence in
//                                                    the tracked tree

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isEntryScript } from "./lib/is-entry-script.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/** A line carrying this marker, or directly below a line carrying it, is exempt. */
const OPT_OUT = /stability-ok:\s*\S/;

/** A call that creates or opens the file or directory its first argument names. */
const FILE_CALL =
  /(?:\b(?:mkdirSync|mkdir|writeFileSync|writeFile|appendFileSync|createWriteStream|openSync|createDatabase|createFreshTestDatabase)|\bnew Database)\(\s*(["'`])\/tmp\/([^"'`]*)\1/g;

const TEST_FILE = /\.(test|spec)\.(ts|mts|tsx|js|mjs)$/;

/**
 * Every rule matches one line. Rules are deliberately narrow: a guard that
 * cries wolf gets an opt-out comment pasted on every line and protects nothing.
 */
export const RULES = [
  {
    id: "elapsed-upper-bound",
    advice:
      "asserts that something finished within a wall-clock budget; a loaded runner breaks it. Assert the outcome or the order of events, or inject a clock.",
    test: (line) =>
      /expect\((?=[^;]*(\b(elapsed|took)\w*|\bdurationMs\b|\b(Date|performance)\.now\(\)\s*-)[^;]*\)\s*\.)/.test(
        line,
      ) && /\.\s*(toBeLessThan|toBeLessThanOrEqual)\(/.test(line),
  },
  {
    id: "fixed-sleep",
    advice:
      "waits a fixed time and hopes the work is done. Wait for the condition itself (vi.waitFor, expect.poll, an event or a promise the code under test exposes), or use fake timers.",
    test: (line) => {
      const match =
        /await\s+new\s+Promise(?:<[^>]*>)?\(\s*\(?\s*\w+\s*\)?\s*=>\s*setTimeout\(\s*\w+\s*,\s*([\d_]+)\s*\)\s*\)/.exec(
          line,
        ) ?? /await\s+(?:sleep|delay|setTimeoutPromise)\(\s*([\d_]+)\s*\)/.exec(line);
      // A delay of a millisecond or less is a turn of the event loop, not a wait.
      return match !== null && Number(match[1].replaceAll("_", "")) > 1;
    },
  },
  {
    id: "shared-temp-path",
    advice:
      "creates a fixed path under /tmp, which two runs on one machine share. Create a directory with mkdtemp(join(tmpdir(), ...)) and remove it afterwards.",
    test: (line) => {
      for (const match of line.matchAll(FILE_CALL)) {
        // A template with an interpolation is taken to carry a unique part.
        if (!(match[1] === "`" && match[2].includes("${"))) return true;
      }
      return false;
    },
  },
  {
    id: "fixed-listen-port",
    advice:
      "listens on a fixed port, which fails when another run holds it. Listen on port 0 and read the port the system assigned.",
    test: (line) => /\.listen\(\s*[1-9]\d{3,4}\s*[,)]/.test(line),
  },
];

/** @returns {Array<{ rule: string, line: number, text: string }>} */
export function scanSource(source) {
  const findings = [];
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trimStart();
    if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue;
    if (OPT_OUT.test(line) || (i > 0 && OPT_OUT.test(lines[i - 1]))) continue;
    for (const rule of RULES) {
      if (rule.test(line)) findings.push({ rule: rule.id, line: i + 1, text: line.trim() });
    }
  }
  return findings;
}

/** @returns {Record<string, number>} rule → count */
export function countRules(findings) {
  const counts = {};
  for (const finding of findings) counts[finding.rule] = (counts[finding.rule] ?? 0) + 1;
  return counts;
}

/**
 * The rules a file holds more of than its base version did. Comparing counts
 * rather than lines lets a test be moved or reformatted freely.
 *
 * @param {Array<{ file: string, now: Record<string, number>, before: Record<string, number> }>} files
 */
export function regressions(files) {
  const out = [];
  for (const { file, now, before } of files) {
    for (const [rule, count] of Object.entries(now)) {
      const allowed = before[rule] ?? 0;
      if (count > allowed) out.push({ file, rule, count, allowed });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.rule.localeCompare(b.rule));
}

const SELF_TEST = "scripts/test-stability.test.mjs";
const isTestFile = (file) => TEST_FILE.test(file) && file !== SELF_TEST;

function git(args) {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function tryGit(args) {
  try {
    return git(args);
  } catch {
    return null;
  }
}

/**
 * Test files this tree changes relative to `mergeBase`, committed or not, each
 * with the path it had there (null for a new file).
 */
function changedTestFiles(mergeBase) {
  const fields = git(["diff", "--name-status", "-M", "-z", mergeBase]).split("\0");
  const changed = [];
  for (let i = 0; i < fields.length - 1;) {
    const status = fields[i];
    if (status.startsWith("R") || status.startsWith("C")) {
      changed.push({ file: fields[i + 2], basePath: fields[i + 1] });
      i += 3;
    } else {
      if (status !== "D")
        changed.push({ file: fields[i + 1], basePath: status === "A" ? null : fields[i + 1] });
      i += 2;
    }
  }
  for (const file of git(["ls-files", "--others", "--exclude-standard", "-z"]).split("\0")) {
    if (file) changed.push({ file, basePath: null });
  }
  return changed.filter(({ file }) => isTestFile(file) && existsSync(join(repoRoot, file)));
}

function listTree() {
  for (const file of git(["ls-files", "-z"]).split("\0").filter(isTestFile)) {
    if (!existsSync(join(repoRoot, file))) continue;
    for (const finding of scanSource(readFileSync(join(repoRoot, file), "utf8"))) {
      process.stdout.write(`${file}:${finding.line}: [${finding.rule}] ${finding.text}\n`);
    }
  }
}

function main(argv) {
  if (argv.includes("--list")) {
    listTree();
    return 0;
  }

  const baseFlag = argv.indexOf("--base");
  const base = baseFlag === -1 ? "origin/main" : argv[baseFlag + 1];
  const mergeBase = (
    tryGit(["merge-base", base ?? "", "HEAD"]) ??
    tryGit(["rev-parse", "--verify", `${base}^{commit}`])
  )?.trim();
  if (!mergeBase) {
    if (baseFlag !== -1) {
      process.stderr.write(`test-stability: cannot resolve the base revision ${base}\n`);
      return 2;
    }
    process.stdout.write("test-stability: no origin/main to compare with; nothing checked\n");
    return 0;
  }

  const findingsByFile = {};
  const files = changedTestFiles(mergeBase).map(({ file, basePath }) => {
    findingsByFile[file] = scanSource(readFileSync(join(repoRoot, file), "utf8"));
    const baseSource = basePath === null ? null : tryGit(["show", `${mergeBase}:${basePath}`]);
    return {
      file,
      now: countRules(findingsByFile[file]),
      before: baseSource === null ? {} : countRules(scanSource(baseSource)),
    };
  });

  const failed = regressions(files);
  if (failed.length === 0) {
    process.stdout.write(
      `test-stability: ${files.length} changed test file${files.length === 1 ? "" : "s"}, no new timing, sleep, temp-path or port hazards\n`,
    );
    return 0;
  }

  const adviceById = Object.fromEntries(RULES.map((rule) => [rule.id, rule.advice]));
  process.stderr.write(
    "test-stability: this change adds a construct that fails on a loaded runner.\n\n",
  );
  for (const { file, rule, count, allowed } of failed) {
    process.stderr.write(`${file}: ${rule} (${count} now, ${allowed} on the base branch)\n`);
    for (const finding of findingsByFile[file].filter((entry) => entry.rule === rule)) {
      process.stderr.write(`  ${file}:${finding.line}: ${finding.text}\n`);
    }
    process.stderr.write(`  This ${adviceById[rule]}\n\n`);
  }
  process.stderr.write(
    "See docs/writing-stable-tests.md. If the added line is correct as written, put\n" +
      "`// stability-ok: <why>` on it or on the line above.\n",
  );
  return 1;
}

if (isEntryScript(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
