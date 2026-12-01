#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Highest version wins: the rule every moving release pointer follows.
 *
 * A release tag may sit on any branch, so a patch for an older line (v0.8.3)
 * can be released after a newer one (v0.9.0). Whatever an install resolves
 * as "the current release" — the npm `latest` dist-tag, an image's
 * `major.minor` tag, the repository's "Latest" GitHub Release, the site's
 * docs and installer — must then still name the highest stable version, never
 * whichever release happened to be cut last. Release dates play no part.
 *
 * A stable version is a strict `X.Y.Z` (a `vX.Y.Z` tag); a prerelease such
 * as `v1.0.0-beta.1` is never stable, and components compare as numbers, so
 * `0.10.0` is above `0.9.9`.
 *
 *   node scripts/release/highest-version.mjs pointers vX.Y.Z
 *
 * prints, as `key=value` lines for `$GITHUB_OUTPUT`, the pointers a release of
 * vX.Y.Z moves, judged against the `vX.Y.Z` tags of the repository in the
 * current directory.
 */

import { execFileSync } from "node:child_process";

export const STABLE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const STABLE_VERSION = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** `[major, minor, patch]` of a strict `X.Y.Z` or `vX.Y.Z`, or null. */
export function parseStableVersion(value) {
  const parts = String(value ?? "").match(STABLE_VERSION);
  return parts ? parts.slice(1, 4).map(BigInt) : null;
}

function requireStable(value) {
  const parsed = parseStableVersion(value);
  if (!parsed) throw new Error(`Not a stable X.Y.Z release version: ${value}`);
  return parsed;
}

/** Numeric order of two stable versions: negative, zero or positive. */
export function compareStableVersions(a, b) {
  const left = requireStable(a);
  const right = requireStable(b);
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  }
  return 0;
}

/** The stable `vX.Y.Z` tag with the highest version among `tags`, or null. */
export function highestStableTag(tags) {
  let best = null;
  for (const tag of tags) {
    if (!STABLE_TAG.test(tag)) continue;
    if (best === null || compareStableVersions(tag, best) > 0) best = tag;
  }
  return best;
}

/** Whether no stable tag among `tags` names a version above `version`. */
export function isHighestStable(version, tags) {
  requireStable(version);
  const highest = highestStableTag(tags);
  return highest === null || compareStableVersions(version, highest) >= 0;
}

/** Whether no stable tag in `version`'s own `major.minor` line is above it. */
export function isHighestInLine(version, tags) {
  const [major, minor] = requireStable(version);
  return isHighestStable(
    version,
    tags.filter((tag) => {
      const parsed = STABLE_TAG.test(tag) ? parseStableVersion(tag) : null;
      return parsed !== null && parsed[0] === major && parsed[1] === minor;
    }),
  );
}

/** The npm dist-tag a release line publishes under when it is not the highest. */
export function releaseLineDistTag(version) {
  const [major, minor] = requireStable(version);
  return `release-${major}.${minor}`;
}

/**
 * The npm dist-tag a release of `version` publishes under: `latest` only for
 * the highest stable version, its line's dist-tag otherwise, so `npm install
 * omnesis` and every package update keep resolving the highest release.
 */
export function npmDistTag(version, tags) {
  return isHighestStable(version, tags) ? "latest" : releaseLineDistTag(version);
}

/**
 * Every moving pointer a release of `version` may set, given the existing
 * release `tags` (which may include `version`'s own tag).
 *
 * - `npmDistTag` — see `npmDistTag`.
 * - `latest` — whether the release becomes the repository's "Latest" GitHub
 *   Release.
 * - `lineTag` — whether the images' `major.minor` tag moves to it.
 */
export function releasePointers(version, tags) {
  return {
    npmDistTag: npmDistTag(version, tags),
    latest: isHighestStable(version, tags),
    lineTag: isHighestInLine(version, tags),
  };
}

/** The repository's `v*` tags, from local refs. */
export function localReleaseTags(root) {
  return execFileSync("git", ["tag", "--list", "v*"], { cwd: root, encoding: "utf8" })
    .split(/\r?\n/u)
    .filter(Boolean);
}

/**
 * The `v*` tags `origin` has now, read with `git ls-remote`, so a decision
 * made right before a write sees every release pushed since the run began.
 */
export function remoteReleaseTags(root) {
  return parseLsRemoteTags(
    execFileSync("git", ["ls-remote", "--tags", "--refs", "origin", "v*"], {
      cwd: root,
      encoding: "utf8",
    }),
  );
}

/** Tag names from `git ls-remote --tags --refs` output. */
export function parseLsRemoteTags(output) {
  return output
    .split(/\r?\n/u)
    .map((line) => /\trefs\/tags\/(\S+)$/u.exec(line)?.[1])
    .filter(Boolean);
}

if (import.meta.main) {
  const [command, tag, source] = process.argv.slice(2);
  if (
    command !== "pointers" ||
    !STABLE_TAG.test(tag ?? "") ||
    ![undefined, "--remote"].includes(source)
  ) {
    process.stderr.write("Usage: highest-version.mjs pointers vX.Y.Z [--remote]\n");
    process.exit(2);
  }
  const tags =
    source === "--remote" ? remoteReleaseTags(process.cwd()) : localReleaseTags(process.cwd());
  if (!tags.includes(tag)) {
    process.stderr.write(`${tag} is not among the ${source ? "remote" : "local"} tags.\n`);
    process.exit(1);
  }
  const pointers = releasePointers(tag, tags);
  process.stdout.write(
    `npm_dist_tag=${pointers.npmDistTag}\nlatest=${pointers.latest}\nline_tag=${pointers.lineTag}\n`,
  );
}
