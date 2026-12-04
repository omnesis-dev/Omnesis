// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { runUpgrade, verifyCheckout } from "../upgrade-compat/run.mjs";

let directory;
let options;
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function checkout(name, version) {
  const root = join(directory, name);
  mkdirSync(join(root, "packages/cli"), { recursive: true });
  git(root, "init", "-b", "main");
  git(root, "config", "user.name", "fixture");
  git(root, "config", "user.email", "maintainer@example.org");
  writeFileSync(join(root, "packages/cli/package.json"), JSON.stringify({ version }));
  git(root, "add", ".");
  git(root, "commit", "-m", name);
  return { root, sha: git(root, "rev-parse", "HEAD") };
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "omnesis-upgrade-run-"));
  const baseline = checkout("baseline", "0.7.0");
  const candidate = checkout("candidate", "0.9.0");
  options = {
    baselineCheckout: baseline.root,
    baselineSha: baseline.sha,
    baselineTag: "v0.7.0",
    candidateCheckout: candidate.root,
    candidateSha: candidate.sha,
    output: join(directory, "results"),
  };
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function passingProbe(_script, args) {
  const out = args[args.indexOf("--output") + 1];
  const state = out.endsWith("state");
  writeFileSync(
    join(out, state ? "report.json" : "wire-results.json"),
    JSON.stringify({
      status: "passed",
      baselineRevision: options.baselineSha,
      candidateRevision: options.candidateSha,
      baseline: { sha: options.baselineSha },
      candidate: { sha: options.candidateSha },
    }),
  );
}

test("requires both distinct probes and writes the pinned result", async () => {
  const calls = [];
  const summary = await runUpgrade(options, {
    probe: async (...args) => {
      calls.push(args[0]);
      passingProbe(...args);
    },
  });
  // Probe entrypoints use the host's native path separators.
  expect(calls.map((path) => basename(path))).toEqual(["state-probe.mjs", "wire-run.mjs"]);
  expect(summary.status).toBe("passed");
  expect(summary.baseline.sha).toBe(options.baselineSha);
  expect(summary.candidate.sha).toBe(options.candidateSha);
  expect(JSON.parse(readFileSync(join(options.output, "summary.json"), "utf8"))).toEqual(summary);
});

test("a failed phase stops the cohort and cannot be counted green", async () => {
  let count = 0;
  await expect(
    runUpgrade(options, {
      probe: async () => {
        count += 1;
        throw new Error("fixture failure");
      },
    }),
  ).rejects.toThrow("fixture failure");
  expect(count).toBe(1);
  expect(JSON.parse(readFileSync(join(options.output, "summary.json"), "utf8")).status).toBe(
    "failed",
  );
});

test("a green status for a different commit is not upgrade evidence", async () => {
  await expect(
    runUpgrade(options, {
      probe: async (script, args) => {
        passingProbe(script, args);
        const out = args[args.indexOf("--output") + 1];
        writeFileSync(
          join(out, "report.json"),
          JSON.stringify({
            status: "passed",
            baselineRevision: "f".repeat(40),
            candidateRevision: options.candidateSha,
          }),
        );
      },
    }),
  ).rejects.toThrow(/different baseline commit/u);
});

test("source changes during validation invalidate all phase success", async () => {
  await expect(
    runUpgrade(options, {
      probe: async (...args) => {
        passingProbe(...args);
        writeFileSync(join(options.candidateCheckout, "new-source.txt"), "changed");
      },
    }),
  ).rejects.toThrow(/clean/u);
});

test("a checkout moved after cohort selection is refused before probe execution", async () => {
  expect(() => verifyCheckout(options.baselineCheckout, "f".repeat(40), "v0.7.0")).toThrow(
    /moved after cohort planning/u,
  );
  expect(() => verifyCheckout(options.baselineCheckout, options.baselineSha, "v0.8.1")).toThrow(
    /does not declare/u,
  );
});
