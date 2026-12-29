// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { baselineJobName } from "../upgrade-compat/cohort.mjs";

const workflow = parse(
  readFileSync(
    new URL("../../.github/workflows/upgrade-compatibility.yml", import.meta.url),
    "utf8",
  ),
);
const release = parse(
  readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8"),
);

test("expensive historical runs are daily/manual and never reduced by a caller", () => {
  expect(Object.keys(workflow.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
  expect(workflow.on.schedule).toHaveLength(1);
  expect(workflow.on.schedule[0].cron).toMatch(/^\d+ \d+ \* \* \*$/u);
  expect(workflow.on.workflow_dispatch?.inputs).toBeUndefined();
  expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
});

test("matrix jobs retain immutable candidate and baseline identities", () => {
  const job = workflow.jobs.upgrade;
  // Each checkout is an attempt (with an id) and its retry, with the same inputs.
  const checkouts = job.steps.filter(
    (step) => step.uses?.startsWith("actions/checkout@") && step.id,
  );
  expect(
    checkouts.map(({ with: options }) => [
      options.path,
      options.ref,
      options["persist-credentials"],
    ]),
  ).toEqual([
    ["candidate", "${{ github.sha }}", false],
    ["baseline", "${{ matrix.sha }}", false],
  ]);
  const row = { tag: "v0.7.0", sha: "a".repeat(40) };
  const rendered = job.name
    .replace("${{ matrix.tag }}", row.tag)
    .replace("${{ matrix.sha }}", row.sha);
  expect(rendered).toBe(baselineJobName(row));
  expect(job.strategy["fail-fast"]).toBe(false);
  expect(job.strategy.matrix).toBe("${{ fromJSON(needs.cohort.outputs.matrix) }}");
});

test("aggregate success requires both a real cohort and every historical journey", () => {
  const verdict = workflow.jobs.verdict;
  expect(verdict.if).toBe("always()");
  expect(verdict.needs).toEqual(["cohort", "upgrade"]);
  const [check] = verdict.steps;
  expect(check.env).toEqual({
    COHORT_RESULT: "${{ needs.cohort.result }}",
    UPGRADE_RESULT: "${{ needs.upgrade.result }}",
  });
  expect(check.run).toContain('test "$COHORT_RESULT" = success');
  expect(check.run).toContain('test "$UPGRADE_RESULT" = success');
  for (const job of Object.values(workflow.jobs)) expect(job["continue-on-error"]).toBeUndefined();
});

test("diagnostics upload only explicit JSON reports, not runtime credentials or databases", () => {
  const uploads = workflow.jobs.upgrade.steps.filter((step) =>
    step.uses?.startsWith("actions/upload-artifact@"),
  );
  expect(uploads).toHaveLength(1);
  expect(uploads[0].with.path.trim().split("\n")).toEqual([
    "${{ runner.temp }}/upgrade-results/summary.json",
    "${{ runner.temp }}/upgrade-results/state/report.json",
    "${{ runner.temp }}/upgrade-results/wire/wire-results.json",
  ]);
  expect(workflow.permissions).toEqual({ contents: "read" });
  for (const job of Object.values(workflow.jobs)) {
    expect(job["runs-on"]).toBe("ubuntu-latest");
    for (const step of job.steps ?? []) {
      if (step.uses && !step.uses.startsWith("./")) expect(step.uses).toMatch(/@[a-f0-9]{40}$/u);
    }
  }
});

test("publication rechecks historical evidence before build or publishing jobs start", () => {
  const step = release.jobs.verify.steps.find((candidate) =>
    candidate.run?.includes("upgrade-compat-gate.mjs"),
  );
  expect(step).toBeDefined();
  expect(step.run).toContain("head_sha=${TARGET_SHA}");
  expect(step.run).toContain('node scripts/release/upgrade-compat-gate.mjs "$TARGET_SHA"');
  expect(step.env.TARGET_SHA).toBe("${{ steps.version.outputs.sha }}");
  expect(step["continue-on-error"]).toBeUndefined();
});
