// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkProductVersion } from "./check-product-version.mjs";
import { ActionsRunsError, readWorkflowRuns, runGh } from "./actions-runs.mjs";
import { formatVerdict, fullCiVerdict, rerunCommand } from "./ci-verdict.mjs";
import { OVERRIDE_FLAG, checkInstallE2eGate } from "./install-e2e-gate.mjs";
import { releasePointers } from "./highest-version.mjs";
import { ALLOW_SCHEMA_CHANGE_FLAG, patchSchemaChange } from "./patch-schema-check.mjs";
import { checkUpgradeCompatibility } from "./upgrade-compat-gate.mjs";

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * The release's own records agree with its tree: the lockstep product version
 * (`check-product-version.mjs`) and the migrations it applies, in its order
 * (`released-migrations.mjs check`), which `release -- version` wrote and a
 * later rebase or merge could have made stale.
 */
function checkReleaseRecords(root, tag) {
  checkProductVersion(root, tag);
  const http = spawnSync(
    process.execPath,
    [resolve(root, "scripts/release/released-http.mjs"), "check", tag.replace(/^v/u, "")],
    { cwd: root, encoding: "utf8" },
  );
  if (http.status !== 0)
    throw new Error(http.stderr?.trim() || "Could not check HTTP contracts for " + tag);
  const migrations = spawnSync(
    process.execPath,
    [resolve(root, "scripts/release/released-migrations.mjs"), "check", tag.replace(/^v/u, "")],
    { cwd: root, encoding: "utf8" },
  );
  if (migrations.status !== 0) {
    throw new Error(
      (migrations.stderr || migrations.stdout).trim() ||
        `Could not check released-migrations.json for ${tag}`,
    );
  }
}

/**
 * The stable tags of `tag`'s own major.minor line that HEAD does not contain:
 * that line was released from another branch.
 */
export function foreignLineTags(root, git, tag, tags) {
  const line = /^v(\d+)\.(\d+)\.\d+$/u.exec(tag);
  if (!line) return [];
  const prefix = `v${line[1]}.${line[2]}.`;
  return tags.filter(
    (other) =>
      other !== tag &&
      other.startsWith(prefix) &&
      /^v\d+\.\d+\.\d+$/u.test(other) &&
      git(root, ["merge-base", "--is-ancestor", other, "HEAD"]).code !== 0,
  );
}

function runGit(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return { code: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * Everything that must hold before `tag` is created on HEAD. Returns the
 * verified commit and the lines to show the operator; throws the refusal.
 *
 * The release commit may be on any branch: a patch release is cut from a
 * branch that starts at an earlier release tag and carries only the fixes it
 * needs. Where HEAD stands against origin/main is reported, not enforced. A
 * commit main lacks must not change the gateway's numbered migrations
 * (`patch-schema-check.mjs`) unless `allowSchemaChange` says the change is
 * main's own. A minor line is released from one branch only: a tag whose line
 * already has a release HEAD does not contain is refused.
 *
 * Three workflow verdicts are read from the Actions API. The exact commit must
 * have a green `full-validation` run — release verification re-checks it, so
 * nothing overrides it here. And the install/update lanes on `main` must not
 * be red (`install-e2e-gate.mjs`); `allowFailedInstallE2e` overrides only that
 * refusal, for an emergency release. Historical upgrade compatibility must
 * also pass on this exact commit; neither override skips that evidence.
 */
export function preflightTag(
  root = defaultRoot,
  tag,
  {
    git = runGit,
    checkVersion = checkReleaseRecords,
    gh = runGh,
    allowFailedInstallE2e = false,
    allowSchemaChange = false,
  } = {},
) {
  checkVersion(root, tag);
  const fetch = git(root, ["fetch", "origin", "main:refs/remotes/origin/main", "--tags"]);
  if (fetch.code !== 0)
    throw new Error(`Could not fetch origin/main and tags: ${fetch.stderr.trim()}`);

  const status = git(root, ["status", "--porcelain"]);
  if (status.code !== 0 || status.stdout.trim()) throw new Error("Release checkout is not clean");
  const head = git(root, ["rev-parse", "HEAD"]);
  if (head.code !== 0) throw new Error("Could not resolve HEAD");
  const sha = head.stdout.trim();
  const branch = currentBranch(root, git);
  const divergence = git(root, ["rev-list", "--left-right", "--count", "HEAD...origin/main"]);
  const [ahead, behind] = divergence.stdout.trim().split(/\s+/u).map(Number);
  if (divergence.code !== 0 || !Number.isInteger(ahead) || !Number.isInteger(behind)) {
    throw new Error("Could not compare HEAD with origin/main");
  }
  const where = [
    `ℹ Tagging ${sha.slice(0, 9)} on ${branch ?? "a detached HEAD"}: ` +
      `${ahead} commit(s) origin/main lacks, ${behind} commit(s) on origin/main not in this release.`,
  ];
  const tags = git(root, ["tag", "--list", "v*"]);
  if (tags.code === 0) {
    const names = tags.stdout.split(/\r?\n/u).filter(Boolean);
    // A minor line belongs to one branch. Were main and a release branch both
    // to release under it, either one's next patch would become the highest
    // version without the other's changes and move installs onto it.
    const foreign = foreignLineTags(root, git, tag, names);
    if (foreign.length > 0) {
      const [major, minor] = tag.slice(1).split(".").map(Number);
      throw new Error(
        `${foreign.join(", ")} ${foreign.length === 1 ? "was" : "were"} released from a branch ` +
          `this commit does not contain, in ${tag}'s own ${major}.${minor} line. Release a ` +
          `new minor (v${major}.${minor + 1}.0) from main, or cut this patch from the branch ` +
          `that holds ${foreign.at(-1)}.`,
      );
    }
    const pointers = releasePointers(tag, names);
    if (!pointers.latest) {
      where.push(
        `ℹ ${tag} is below the highest release: it publishes under the npm dist-tag ` +
          `${pointers.npmDistTag} and is not marked Latest.`,
      );
    }
  }
  if (ahead > 0) {
    const schema = patchSchemaChange(root, git, { allowed: allowSchemaChange });
    if (schema?.refusal) throw new Error(schema.refusal);
    if (schema?.note) where.push(schema.note);
  }
  if (git(root, ["show-ref", "--verify", "--quiet", `refs/tags/${tag}`]).code === 0) {
    throw new Error(`Local tag ${tag} already exists`);
  }
  const remoteTag = git(root, ["ls-remote", "--tags", "--refs", "origin", `refs/tags/${tag}`]);
  if (remoteTag.code !== 0) throw new Error(`Could not inspect remote tag ${tag}`);
  if (remoteTag.stdout.trim()) throw new Error(`Remote tag ${tag} already exists`);
  // The release workflow re-checks this same verdict before publishing, but a
  // tag pushed without one burns a version number on a run that can only fail.
  // Refuse here, naming what to do instead.
  let runs;
  try {
    runs = readWorkflowRuns(root, gh, "full-validation.yml", `head_sha=${sha}&per_page=100`);
  } catch (error) {
    if (error instanceof ActionsRunsError) {
      throw new Error(`Could not read the full-validation runs: ${error.message}`, {
        cause: error,
      });
    }
    throw error;
  }
  const verdict = fullCiVerdict(runs, sha);
  if (!verdict.ok) throw new Error(releaseVerdictBlocker(tag, sha, verdict, branch));
  const notes = [
    ...where,
    formatVerdict(verdict),
    checkUpgradeCompatibility(root, sha, { gh, ref: branch }),
    ...checkInstallE2eGate(root, { allowFailed: allowFailedInstallE2e, gh }),
  ];
  return { sha, notes };
}

/** The branch HEAD is on, or null when it is detached. */
function currentBranch(root, git) {
  const result = git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return result.code === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

function releaseVerdictBlocker(tag, sha, verdict, branch) {
  const run = verdict.url ? ` (${verdict.url})` : "";
  const rerun = rerunCommand(branch ?? "<branch carrying the commit>");
  if (verdict.state === "missing") {
    return (
      `No full-validation run for ${sha} — a newer push may have superseded it. ` +
      `Start one with \`${rerun}\` and retry once it is green; ` +
      `pushing ${tag} now would fail release verification.`
    );
  }
  if (verdict.state === "running") {
    return `Full validation for ${sha} is still running${run}; retry once it is green.`;
  }
  return (
    `Full validation for ${sha} ended as ${verdict.state}${run} — only a green run can ` +
    `release ${tag}. Rerun it with \`${rerun}\` once the cause is fixed.`
  );
}

// `node preflight-tag.mjs v<version> [--allow-failed-install-e2e] [--allow-schema-change]`
if (import.meta.main) {
  const [tag, ...flags] = process.argv.slice(2);
  const known = [OVERRIDE_FLAG, ALLOW_SCHEMA_CHANGE_FLAG];
  const unknown = flags.filter((flag) => !known.includes(flag));
  if (!tag || unknown.length > 0) {
    process.stderr.write(
      `Usage: preflight-tag.mjs v<version> ${known.map((f) => `[${f}]`).join(" ")}\n`,
    );
    process.exit(2);
  }
  const { sha, notes } = preflightTag(defaultRoot, tag, {
    allowFailedInstallE2e: flags.includes(OVERRIDE_FLAG),
    allowSchemaChange: flags.includes(ALLOW_SCHEMA_CHANGE_FLAG),
  });
  for (const line of notes) process.stdout.write(`${line}\n`);
  process.stdout.write(`Release preflight passed: ${tag} -> ${sha}\n`);
}
