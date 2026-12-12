// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  rmSync,
  mkdtempSync,
  chmodSync,
  lstatSync,
  appendFileSync,
  truncateSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { runCheckCommand } from "../lib/check-process.mjs";
import { isEntryScript } from "../lib/is-entry-script.mjs";

const hashes = {
  source: "c7c22b4891c213dc011113d98106654d99ba4bdb73d7aa2260b039159ce72652",
  test: "f4257b24e09feaf99e09ce6526630cc5468701b10789c65bd6d592d446b5444f",
};
const timer = `
function profilePhase<T>(phase: string, run: () => T): T {
  const start = performance.now();
  try { return run(); }
  finally { process.stderr.write(JSON.stringify({restorePhase: phase, durationMs: performance.now() - start}) + "\\n"); }
}
`;
function replace(source, before, after, count = 1) {
  if (source.split(before).length - 1 !== count)
    throw new Error("Unexpected diagnostic source shape");
  return source.split(before).join(after);
}
function checked(text, kind) {
  if (createHash("sha256").update(text).digest("hex") !== hashes[kind])
    throw new Error("Unexpected diagnostic source revision");
  return text;
}

/** Add only finally-based numeric observations to exact reviewed source bytes. */
export function instrument(source, test, sourceName) {
  source = checked(source, "source");
  test = checked(test, "test");
  for (const [before, phase, count] of [
    ["privateRegularFile(options.sourcePath)", "source-identity", 2],
    ["privateRegularFile(options.targetPath)", "target-identity", 2],
    ["openSource(options)", "open-source", 1],
    ["runSchemaSetup(db)", "output-schema", 2],
    ["runMigrations(db)", "output-migrations", 1],
    ["runPostMigrationSchemaSetup(db)", "output-post-migrations", 2],
    ["fsyncFileSync(options.destinationPath)", "output-fsync", 1],
    ["sqliteFileLooksPlaintext(options.destinationPath)", "output-header", 1],
  ]) {
    source = replace(source, before, `profilePhase("${phase}", () => ${before})`, count);
  }
  for (const [before, phase] of [
    [
      `openEncryptedSqlite(options.targetPath, {
      key: options.targetKey,
      readonly: true,
      fileMustExist: true,
      migratePlaintext: false,
    })`,
      "open-target",
    ],
    [
      `openEncryptedSqlite(options.destinationPath, {
      key: options.destinationKey,
      migratePlaintext: false,
    })`,
      "create-output",
    ],
  ])
    source = replace(source, before, `profilePhase("${phase}", () => ${before})`);
  source = replace(
    source,
    "const restored = output\n",
    'const restored = profilePhase("reconstruct-and-validate", () => output\n',
  );
  source = replace(
    source,
    ".immediate(source, target, output);",
    ".immediate(source, target, output));",
  );
  source = replace(
    source,
    "    output.close();",
    '    profilePhase("output-close", () => output!.close());',
  );
  test = replace(test, 'from "./main-database.js"', `from "./${sourceName}.js"`);
  test = replace(
    test,
    "beforeEach(() => {",
    'beforeEach(() => profilePhase("fixture-before-each", () => {',
  );
  test = replace(test, "});\nafterEach", "}));\nafterEach");
  for (const [before, phase] of [
    ["openEncryptedSqlite(join(dir, name), { key })", "fixture-open"],
    ["runSchemaSetup(db as unknown as Db)", "fixture-schema"],
    ["runMigrations(db as unknown as Db)", "fixture-migrations"],
    ["runPostMigrationSchemaSetup(db as unknown as Db)", "fixture-post-migrations"],
  ])
    test = replace(test, before, `profilePhase("${phase}", () => ${before})`);
  test = replace(test, "  (enrolled) => {", '  (enrolled) => profilePhase("voice-case", () => {');
  test = replace(
    test,
    '  },\n);\n\ntest("restores split-conversation',
    '  }),\n);\n\ntest("restores split-conversation',
  );
  return { source: source + timer, test: test + timer };
}

export async function main() {
  const dir = resolve("packages/gateway/src/restore");
  const name = `restore-voice-phase-${randomUUID()}`;
  const sourcePath = resolve(dir, `${name}.ts`);
  const testPath = resolve(dir, `${name}.test.ts`);
  const evidence = mkdtempSync(join(tmpdir(), "omnesis-restore-voice-profile-"));
  chmodSync(evidence, 0o700);
  const resultPath = join(evidence, "vitest.json");
  const receiptPath = join(evidence, "receipt.json");
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `evidence_directory=${evidence}\n`);
  const receipt = {
    sourceHashes: hashes,
    generatedBasename: name,
    joined: false,
    actualStatus: null,
    report: null,
    reportProblem: null,
    generatedFilesRemoved: false,
    passed: false,
  };
  const save = () => writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`, { mode: 0o600 });
  save();
  const code = instrument(
    readFileSync(resolve(dir, "main-database.ts"), "utf8"),
    readFileSync(resolve(dir, "main-database.test.ts"), "utf8"),
    name,
  );
  let joined = false;
  let testPassed = false;
  const created = [];
  const removeGeneratedFiles = () => {
    for (const item of created) {
      const now = lstatSync(item.path);
      if (
        !now.isFile() ||
        now.isSymbolicLink() ||
        now.dev !== item.stat.dev ||
        now.ino !== item.stat.ino
      )
        throw new Error("Diagnostic scratch identity changed; preserving it for review");
    }
    for (const item of created) rmSync(item.path, { force: true });
  };
  try {
    writeFileSync(sourcePath, code.source, { mode: 0o600, flag: "wx" });
    created.push({ path: sourcePath, stat: lstatSync(sourcePath) });
    writeFileSync(testPath, code.test, { mode: 0o600, flag: "wx" });
    created.push({ path: testPath, stat: lstatSync(testPath) });
    // See #1821 — locate restore costs while preserving both original integrity checks.
    const status = await runCheckCommand(process.execPath, [
      "scripts/run-check.mjs",
      "unit",
      testPath,
      "-t",
      "target enrolled:",
      "--reporter=default",
      "--reporter=json",
      `--outputFile=${resultPath}`,
    ]);
    joined = true;
    receipt.joined = true;
    receipt.actualStatus = status;
    // A missing or partial reporter must never replace the original test exit.
    try {
      const info = lstatSync(resultPath);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid diagnostic report");
      chmodSync(resultPath, 0o600);
      if (info.size > 1024 * 1024) {
        truncateSync(resultPath, 1024 * 1024);
        throw new Error("Oversized diagnostic report; bounded prefix retained");
      }
      const report = JSON.parse(readFileSync(resultPath, "utf8"));
      receipt.report = {
        total: report.numTotalTests,
        pending: report.numPendingTests,
        passed: report.numPassedTests,
        failed: report.numFailedTests,
      };
    } catch {
      receipt.reportProblem = "missing-or-invalid-report";
    }
    const report = receipt.report;
    testPassed =
      status === 0 &&
      report?.total === 19 &&
      report.pending === 17 &&
      report.passed === 2 &&
      report.failed === 0;
    save();
    if (status !== 0) {
      process.exitCode = status;
      return;
    }
    if (!testPassed) throw new Error("Diagnostic did not pass exactly both voice cases");
  } finally {
    // Preserve scratch for review if the normal check launcher cannot confirm join.
    if (joined) {
      removeGeneratedFiles();
      receipt.generatedFilesRemoved = true;
      receipt.passed = testPassed;
    }
    save();
  }
}

if (isEntryScript(import.meta.url)) await main();
