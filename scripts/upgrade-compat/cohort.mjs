// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isEntryScript } from "../lib/is-entry-script.mjs";

export const COVERAGE_FLOOR = "v0.7.0";
const STABLE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const SHA = /^[a-f0-9]{40}$/u;

export function versionParts(tag) {
  const match = STABLE.exec(tag);
  if (!match || match[0] !== tag) return null;
  const parts = match.slice(1).map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

export function compareTags(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  if (!a || !b) throw new Error("Expected stable vX.Y.Z release tags");
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

export function baselineJobName({ tag, sha }) {
  if (!versionParts(tag) || !SHA.test(sha) || sha.length !== 40) {
    throw new Error("Historical jobs require a stable tag and exact commit");
  }
  return `Upgrade from ${tag} @ ${sha}`;
}

/** Keep each minor line's first and newest patch, and the fixed coverage floor. */
export function selectCohort(tags, ceiling) {
  if (!versionParts(ceiling)) throw new Error("Candidate version is not stable SemVer");
  const stable = [...new Set(tags)]
    .filter((tag) => versionParts(tag))
    .filter((tag) => compareTags(tag, COVERAGE_FLOOR) >= 0 && compareTags(tag, ceiling) <= 0)
    .sort(compareTags);
  if (!stable.includes(COVERAGE_FLOOR)) {
    throw new Error(`Upgrade coverage requires the ${COVERAGE_FLOOR} release tag`);
  }
  const lines = new Map();
  for (const tag of stable) {
    const [major, minor] = versionParts(tag);
    const key = `${major}.${minor}`;
    const line = lines.get(key);
    if (line) line.last = tag;
    else lines.set(key, { first: tag, last: tag });
  }
  return [...new Set([...lines.values()].flatMap(({ first, last }) => [first, last]))].sort(
    compareTags,
  );
}

export function buildCohort(
  root = process.cwd(),
  git = runGit,
  { ref = process.env.GITHUB_REF_NAME } = {},
) {
  const sha = git(root, ["rev-parse", "HEAD"]);
  if (!SHA.test(sha)) throw new Error("Cannot identify the candidate's exact commit");
  if (git(root, ["status", "--porcelain"])) throw new Error("Upgrade candidate must be clean");
  const version = JSON.parse(
    readFileSync(resolve(root, "packages/cli/package.json"), "utf8"),
  ).version;
  const available = git(root, ["tag", "--list", "v*"]).split(/\r?\n/u);
  const newest = available.filter(versionParts).sort(compareTags).at(-1);
  if (ref === "main" && newest && compareTags(newest, `v${version}`) > 0) {
    throw new Error(
      "Main's product version is behind a published release; record it with release -- sync-main before upgrade qualification",
    );
  }
  const tags = selectCohort(available, `v${version}`);
  const pinned = tags.map((tag) => {
    const commit = git(root, ["rev-parse", `${tag}^{commit}`]);
    if (!SHA.test(commit)) throw new Error(`Cannot pin ${tag} to a commit`);
    return { tag, sha: commit };
  });
  const baselines = pinned.filter((baseline) => baseline.sha !== sha);
  if (baselines.length === 0)
    throw new Error("No distinct historical release exists for this candidate");
  return { format: 1, floor: COVERAGE_FLOOR, candidate: { sha, version }, baselines };
}

function runGit(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

if (isEntryScript(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== "--output") {
    throw new Error("Usage: node scripts/upgrade-compat/cohort.mjs --output <manifest.json>");
  }
  const manifest = buildCohort();
  writeFileSync(resolve(args[1]), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  process.stdout.write(`${JSON.stringify({ include: manifest.baselines })}\n`);
}
