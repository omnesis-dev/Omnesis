// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import {
  checkUpgradeCompatibility,
  requireUpgradeCompatibility,
  checkUpgradeEvidence,
  requireCohortJobs,
  upgradeCompatibilityVerdict,
} from "./upgrade-compat-gate.mjs";
import { baselineJobName } from "../upgrade-compat/cohort.mjs";

const sha = "a".repeat(40);
const run = (overrides = {}) => ({
  id: 1,
  head_sha: sha,
  event: "workflow_dispatch",
  display_title: "Upgrade compatibility (workflow_dispatch)",
  status: "completed",
  conclusion: "success",
  created_at: "2026-01-01T00:00:00Z",
  html_url: "https://github.com/example/repo/actions/runs/1",
  ...overrides,
});

test("accepts a complete dispatch on the exact release-branch commit", () => {
  expect(upgradeCompatibilityVerdict([run({ head_branch: "release/0.9" })], sha).ok).toBe(true);
  expect(requireUpgradeCompatibility([run()], sha, "release/0.9")).toMatch(/green/u);
});

test("accepts a daily full cohort on the exact main commit", () => {
  expect(
    upgradeCompatibilityVerdict(
      [run({ event: "schedule", display_title: "Upgrade compatibility (schedule)" })],
      sha,
    ).ok,
  ).toBe(true);
});

test.each([
  { head_sha: "b".repeat(40) },
  { event: "pull_request", display_title: "Upgrade compatibility (pull_request)" },
  { display_title: "Upgrade compatibility (partial)" },
])("does not borrow validation from a different tree or scope: %j", (overrides) => {
  expect(upgradeCompatibilityVerdict([run(overrides)], sha).ok).toBe(false);
});

test.each(["failure", "cancelled", "timed_out", "skipped", "neutral"])(
  "refuses %s and names the manual command",
  (conclusion) => {
    expect(() => requireUpgradeCompatibility([run({ conclusion })], sha, "release/0.9")).toThrow(
      /gh workflow run upgrade-compatibility.yml --ref release\/0.9/u,
    );
  },
);

test("a newer failed or pending attempt is not hidden behind an older green result", () => {
  const newer = run({ id: 2, created_at: "2026-01-02T00:00:00Z", conclusion: "failure" });
  expect(upgradeCompatibilityVerdict([run(), newer], sha).state).toBe("failure");
  expect(
    upgradeCompatibilityVerdict([run(), { ...newer, status: "queued", conclusion: null }], sha)
      .state,
  ).toBe("running");
});

test("a rerun of an older run is judged by its latest attempt activity", () => {
  const oldRerun = run({
    created_at: "2025-12-01T00:00:00Z",
    updated_at: "2026-01-03T00:00:00Z",
    run_attempt: 2,
    conclusion: "failure",
  });
  const newerOriginal = run({ id: 3, created_at: "2026-01-02T00:00:00Z" });
  expect(upgradeCompatibilityVerdict([newerOriginal, oldRerun], sha).state).toBe("failure");
});

test("missing or unreadable evidence fails closed", () => {
  expect(() => requireUpgradeCompatibility([], sha, "release/0.9")).toThrow(/missing/u);
  expect(() =>
    checkUpgradeCompatibility("/repo", sha, { gh: () => ({ code: 1, stderr: "offline" }) }),
  ).toThrow(/Could not verify historical upgrade compatibility: offline/u);
  expect(() =>
    checkUpgradeCompatibility("/repo", sha, { gh: () => ({ code: 0, stdout: "{}" }) }),
  ).toThrow(/Could not verify historical upgrade compatibility/u);
});

const baseline = { tag: "v0.7.0", sha: "b".repeat(40) };
const cohort = { candidate: { sha }, baselines: [baseline] };
const passingJobs = (manifest = cohort) =>
  ["cohort", "verdict", ...manifest.baselines.map(baselineJobName)].map((name) => ({
    name,
    status: "completed",
    conclusion: "success",
  }));

test("requires every currently pinned baseline, with its exact commit in the job identity", () => {
  expect(() => requireCohortJobs(cohort, passingJobs())).not.toThrow();
  const advanced = { ...cohort, baselines: [baseline, { tag: "v0.8.1", sha: "c".repeat(40) }] };
  expect(() => requireCohortJobs(advanced, passingJobs())).toThrow(/incomplete or stale/u);
  const moved = { ...cohort, baselines: [{ ...baseline, sha: "d".repeat(40) }] };
  expect(() => requireCohortJobs(moved, passingJobs())).toThrow(/incomplete or stale/u);
});

test.each(["queued", "in_progress", "failure", "cancelled", "skipped"])(
  "a baseline without completed success cannot qualify: %s",
  (state) => {
    const jobs = passingJobs();
    jobs[2] = {
      ...jobs[2],
      status: state === "in_progress" || state === "queued" ? state : "completed",
      conclusion: state,
    };
    expect(() => requireCohortJobs(cohort, jobs)).toThrow(/no unique passing job/u);
  },
);

test("does not accept empty or duplicate evidence", () => {
  expect(() => requireCohortJobs({ baselines: [] }, [])).toThrow(/no pinned baseline/u);
  const jobs = passingJobs();
  expect(() => requireCohortJobs(cohort, [...jobs, jobs[2]])).toThrow(/unique/u);
  expect(() => requireCohortJobs(cohort, jobs.slice(1))).toThrow(/cohort/u);
});

test("reads the qualifying attempt's actual jobs and verifies the current checkout", () => {
  const calls = [];
  const gh = (_root, args) => {
    calls.push(args);
    return { code: 0, stdout: JSON.stringify({ jobs: passingJobs() }) };
  };
  expect(
    checkUpgradeEvidence("/repo", sha, [run({ run_attempt: 3 })], {
      gh,
      cohort: () => cohort,
    }),
  ).toMatch(/green/u);
  expect(calls[0][1]).toContain("/runs/1/attempts/3/jobs");
  expect(() =>
    checkUpgradeEvidence("/repo", sha, [run()], {
      gh,
      cohort: () => ({ ...cohort, candidate: { sha: "d".repeat(40) } }),
    }),
  ).toThrow(/differs from release commit/u);
});

test("paginates a growing release cohort rather than silently dropping later baselines", () => {
  const manifest = {
    ...cohort,
    baselines: Array.from({ length: 103 }, (_, index) => ({
      tag: `v0.${index + 7}.0`,
      sha: "b".repeat(40),
    })),
  };
  const jobs = passingJobs(manifest);
  const calls = [];
  const gh = (_root, args) => {
    calls.push(args[1]);
    const page = Number(new URL(`https://api.example.org/${args[1]}`).searchParams.get("page"));
    return { code: 0, stdout: JSON.stringify({ jobs: jobs.slice((page - 1) * 100, page * 100) }) };
  };
  expect(() =>
    checkUpgradeEvidence("/repo", sha, [run()], { gh, cohort: () => manifest }),
  ).not.toThrow();
  expect(calls).toHaveLength(2);
});
