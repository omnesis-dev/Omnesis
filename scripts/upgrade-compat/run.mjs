// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCheckCommand } from "../lib/check-process.mjs";
import { isEntryScript } from "../lib/is-entry-script.mjs";
import { versionParts } from "./cohort.mjs";
import { prepareProbeOutput } from "./state-probe.mjs";

const EXACT_SHA = /^[a-f0-9]{40}$/u;

export function verifyCheckout(checkout, sha, tag, git = runGit) {
  assert.ok(EXACT_SHA.test(sha) && sha.length === 40, "Expected an exact checkout commit SHA");
  const root = realpathSync(checkout);
  assert.equal(git(root, ["rev-parse", "HEAD"]), sha, "Checkout moved after cohort planning");
  assert.equal(git(root, ["status", "--porcelain"]), "", "Checkout must be clean");
  const version = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8")).version;
  assert.ok(versionParts(`v${version}`), "Checkout must declare a stable product version");
  if (tag !== undefined) {
    assert.ok(versionParts(tag), "Baseline tag must be stable SemVer");
    assert.equal(`v${version}`, tag, "Baseline commit does not declare its pinned release version");
  }
  return { root, sha, version };
}

function runGit(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

async function runProbe(script, args, cwd, timeoutMs) {
  const signals = new EventEmitter();
  const forward = (signal) => signals.emit(signal);
  const handlers = ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => {
    const listener = () => forward(signal);
    process.on(signal, listener);
    return [signal, listener];
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    forward("SIGTERM");
  }, timeoutMs);
  try {
    const code = await runCheckCommand(process.execPath, [script, ...args], {
      cwd,
      signalEmitter: signals,
    });
    if (timedOut) throw new Error(`Upgrade probe exceeded ${timeoutMs}ms`);
    if (code !== 0)
      throw new Error(`Upgrade probe ${script.split(/[\\/]/u).at(-1)} exited ${code}`);
  } finally {
    clearTimeout(timeout);
    for (const [signal, listener] of handlers) process.off(signal, listener);
  }
}

export async function runUpgrade(options, { probe = runProbe } = {}) {
  const baseline = verifyCheckout(
    options.baselineCheckout,
    options.baselineSha,
    options.baselineTag,
  );
  const candidate = verifyCheckout(options.candidateCheckout, options.candidateSha);
  const output = prepareProbeOutput(resolve(options.output), [baseline.root, candidate.root]);
  const summary = {
    format: 1,
    baseline: { tag: options.baselineTag, sha: baseline.sha, version: baseline.version },
    candidate: { sha: candidate.sha, version: candidate.version },
    phases: [],
    status: "running",
  };
  const write = () =>
    writeFileSync(join(output, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  write();
  try {
    for (const [name, script, report, timeout] of [
      ["state", "state-probe.mjs", "report.json", 600_000],
      ["wire", "wire-run.mjs", "wire-results.json", 900_000],
    ]) {
      process.stdout.write(`Upgrade ${options.baselineTag}: ${name}\n`);
      const phaseOutput = join(output, name);
      // Each probe admits only new/empty scratch state and owns its teardown.
      mkdirSync(phaseOutput, { mode: 0o700 });
      await probe(
        fileURLToPath(new URL(script, import.meta.url)),
        [
          "--baseline-checkout",
          baseline.root,
          "--candidate-checkout",
          candidate.root,
          "--output",
          phaseOutput,
        ],
        candidate.root,
        timeout,
      );
      const result = JSON.parse(readFileSync(join(phaseOutput, report), "utf8"));
      assert.equal(result.status, "passed", `${name} probe did not report passing evidence`);
      assert.equal(
        name === "state" ? result.baselineRevision : result.baseline?.sha,
        baseline.sha,
        `${name} probe tested a different baseline commit`,
      );
      assert.equal(
        name === "state" ? result.candidateRevision : result.candidate?.sha,
        candidate.sha,
        `${name} probe tested a different candidate commit`,
      );
      summary.phases.push({ name, status: "passed" });
      write();
    }
    // npm or a concurrent user must not have altered a source checkout mid-run.
    verifyCheckout(baseline.root, baseline.sha, options.baselineTag);
    verifyCheckout(candidate.root, candidate.sha);
    summary.status = "passed";
    return summary;
  } catch (error) {
    summary.status = "failed";
    summary.error = error.message;
    throw error;
  } finally {
    write();
  }
}

if (isEntryScript(import.meta.url)) {
  const flags = {
    "--baseline-checkout": "baselineCheckout",
    "--candidate-checkout": "candidateCheckout",
    "--baseline-tag": "baselineTag",
    "--baseline-sha": "baselineSha",
    "--candidate-sha": "candidateSha",
    "--output": "output",
  };
  const options = {};
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 2) {
    const key = flags[args[index]];
    assert.ok(
      key && args[index + 1] && !options[key],
      "Unknown, duplicate or incomplete upgrade argument",
    );
    options[key] = args[index + 1];
  }
  assert.equal(
    Object.keys(options).length,
    Object.keys(flags).length,
    "All upgrade arguments are required",
  );
  await runUpgrade(options);
}
