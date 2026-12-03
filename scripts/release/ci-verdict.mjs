#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether an exact commit passed full validation.
 *
 * The evidence is the repository's own `full-validation` workflow runs for
 * that commit. Only a scheduled run or an explicit all-lanes manual dispatch
 * counts: push and Linux-only manual runs omit macOS, and a pull-request run
 * validates a merge commit, not the commit being released. The schedule runs
 * on `main` alone, so a release commit on another branch is validated by a
 * dispatch on that branch; a dispatch counts on any ref, since what it proves
 * is bound to the exact commit, not to the branch it ran on.
 */

/** The dispatch's run name records whether macOS was included. */
function isFullRun(run) {
  return (
    run.event === "schedule" ||
    (run.event === "workflow_dispatch" &&
      run.display_title === "full-validation (workflow_dispatch, lanes: all)")
  );
}

/** The command that starts a full validation of the tip of `ref`. */
export function rerunCommand(ref = "main") {
  return `gh workflow run full-validation.yml --ref ${ref}`;
}

export function fullCiVerdict(runs, targetSha) {
  const own = (runs ?? [])
    .filter((run) => run.head_sha === targetSha && isFullRun(run))
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  const green = own.find((run) => run.status === "completed" && run.conclusion === "success");
  if (green) return { ok: true, state: "green", runId: green.id, url: green.html_url };
  if (own.length === 0) return { ok: false, state: "missing" };
  const newest = own[0];
  return {
    ok: false,
    state: newest.status === "completed" ? (newest.conclusion ?? "unknown") : "running",
    runId: newest.id,
    url: newest.html_url,
  };
}

export function formatVerdict(verdict) {
  const mark = verdict.ok ? "✔" : "✖";
  const run = verdict.url
    ? ` — ${verdict.url}`
    : verdict.runId
      ? ` — Actions run ${verdict.runId}`
      : "";
  return `${mark} full-validation: ${verdict.state}${run}`;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

// `ci-verdict.mjs <sha> [<ref>]` reads the GitHub API's workflow-runs listing
// on stdin; `<ref>` names the branch the rerun command should validate.
if (import.meta.main) {
  const [targetSha, ref] = process.argv.slice(2);
  let listing;
  try {
    listing = JSON.parse(await readStdin());
  } catch {
    console.error("ci-verdict: could not parse the workflow-runs listing on stdin");
    process.exit(1);
  }
  const verdict = fullCiVerdict(listing.workflow_runs, targetSha);
  console.log(formatVerdict(verdict));
  if (!verdict.ok) {
    console.log(`Validate the commit with: ${rerunCommand(ref ?? "<branch carrying the commit>")}`);
  }
  process.exit(verdict.ok ? 0 : 1);
}
