// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ActionsRunsError, readWorkflowRuns, runGh } from "./actions-runs.mjs";
import { isEntryScript } from "../lib/is-entry-script.mjs";
import { baselineJobName, buildCohort } from "../upgrade-compat/cohort.mjs";

export const UPGRADE_WORKFLOW = "upgrade-compatibility.yml";

/** A full historical cohort must pass on this exact tree, on any release branch. */
export function upgradeCompatibilityVerdict(runs, sha) {
  const eligible = (runs ?? [])
    .filter(
      (run) =>
        run.head_sha === sha &&
        ["schedule", "workflow_dispatch"].includes(run.event) &&
        run.display_title === `Upgrade compatibility (${run.event})`,
    )
    .sort((a, b) => {
      const timestamp = (run) => {
        const value = Date.parse(run.updated_at ?? run.run_started_at ?? run.created_at ?? "");
        if (!Number.isFinite(value))
          throw new Error("Historical upgrade run has no valid timestamp");
        return value;
      };
      const time = timestamp(b) - timestamp(a);
      return time || Number(b.id ?? 0) - Number(a.id ?? 0);
    });
  if (!eligible.length) return { ok: false, state: "missing" };
  const run = eligible[0];
  const state = run.status === "completed" ? (run.conclusion ?? "unknown") : "running";
  return {
    ok: state === "success",
    state,
    runId: run.id,
    attempt: run.run_attempt ?? 1,
    url: run.html_url,
  };
}

/** New tags or a moved baseline cannot borrow success from an older cohort. */
export function requireCohortJobs(manifest, jobs) {
  if (!Array.isArray(manifest.baselines) || !manifest.baselines.length || !Array.isArray(jobs)) {
    throw new Error("Historical upgrade evidence has no pinned baseline jobs");
  }
  const expected = ["cohort", "verdict", ...manifest.baselines.map(baselineJobName)];
  for (const name of expected) {
    const matches = jobs.filter((job) => job.name === name);
    if (
      matches.length !== 1 ||
      matches[0].status !== "completed" ||
      matches[0].conclusion !== "success"
    ) {
      throw new Error(
        `Historical upgrade cohort is incomplete or stale: ${name} has no unique passing job`,
      );
    }
  }
}

function readCohortJobs(root, gh, { runId, attempt }) {
  if (!Number.isSafeInteger(runId) || runId < 1 || !Number.isSafeInteger(attempt) || attempt < 1) {
    throw new Error("Historical upgrade run has no valid identity or attempt");
  }
  const jobs = [];
  for (let page = 1; page <= 100; page += 1) {
    const answer = gh(root, [
      "api",
      `repos/{owner}/{repo}/actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
    ]);
    if (answer.code !== 0)
      throw new Error(`Could not read historical upgrade jobs: ${answer.stderr.trim()}`);
    const batch = JSON.parse(answer.stdout).jobs;
    if (!Array.isArray(batch)) throw new Error("Historical upgrade response carries no job list");
    jobs.push(...batch);
    if (batch.length < 100) return jobs;
  }
  throw new Error("Historical upgrade job list exceeded its pagination bound");
}

export function checkUpgradeEvidence(
  root,
  sha,
  runs,
  { gh = runGh, ref, cohort = buildCohort } = {},
) {
  const note = requireUpgradeCompatibility(runs, sha, ref);
  const manifest = cohort(root, undefined, { ref });
  if (manifest.candidate.sha !== sha)
    throw new Error("Historical upgrade checkout differs from release commit");
  requireCohortJobs(manifest, readCohortJobs(root, gh, upgradeCompatibilityVerdict(runs, sha)));
  return note;
}

export function requireUpgradeCompatibility(runs, sha, ref) {
  const verdict = upgradeCompatibilityVerdict(runs, sha);
  const run = verdict.url ? ` — ${verdict.url}` : "";
  if (verdict.ok) return `✔ Historical upgrade compatibility: green${run}`;
  throw new Error(
    `Historical upgrade compatibility for ${sha}: ${verdict.state}${run}. ` +
      `Run \`gh workflow run ${UPGRADE_WORKFLOW} --ref ${ref ?? "<branch carrying this commit>"}\` ` +
      "and wait for the full cohort to pass at this exact commit. No override skips this gate.",
  );
}

export function checkUpgradeCompatibility(
  root,
  sha,
  { gh = runGh, ref, cohort = buildCohort } = {},
) {
  let runs;
  try {
    runs = readWorkflowRuns(root, gh, UPGRADE_WORKFLOW, `head_sha=${sha}&per_page=100`);
  } catch (error) {
    if (error instanceof ActionsRunsError) {
      throw new Error(`Could not verify historical upgrade compatibility: ${error.message}`, {
        cause: error,
      });
    }
    throw error;
  }
  return checkUpgradeEvidence(root, sha, runs, { gh, ref, cohort });
}

if (isEntryScript(import.meta.url)) {
  const [sha, ref] = process.argv.slice(2);
  if (!/^[a-f0-9]{40}$/u.test(sha ?? "")) throw new Error("Expected the exact release commit SHA");
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const listing = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!Array.isArray(listing.workflow_runs)) throw new Error("No workflow run list received");
  process.stdout.write(
    `${checkUpgradeEvidence(process.cwd(), sha, listing.workflow_runs, { ref })}\n`,
  );
}
