// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The newest stable release tag: the one with the highest version, by the
 * rule every moving release pointer follows (`scripts/release/highest-version.mjs`)
 * and the installer applies when it resolves "the newest stable source
 * release". A `vX.Y.Z` tag with plain numeric components counts (a prerelease
 * such as `v0.7.0-beta.1` does not), ordered numerically and never by when it
 * was created, so a patch to an older line released after a newer release does
 * not become the site's release. The site build and the installer must agree
 * on which release is current, so a test holds the installer to the same
 * expression.
 */
import { execFileSync } from "node:child_process";
import { highestStableTag, STABLE_TAG } from "../release/highest-version.mjs";
import { isEntryScript } from "../lib/is-entry-script.mjs";

export { STABLE_TAG };

/** The stable tag with the highest version among `tags`, or null when there is none. */
export const newestStableTag = highestStableTag;

/**
 * Reads the repository's release tags from its `origin` remote, so a shallow
 * checkout without local tags still sees every release, and returns the
 * newest stable one. Throws when the remote has no stable release.
 */
export function resolveNewestStableTag(repo, env = process.env) {
  const output = execFileSync("git", ["ls-remote", "--tags", "--refs", "origin", "refs/tags/v*"], {
    cwd: repo,
    encoding: "utf8",
    env,
  });
  const tags = output
    .split(/\r?\n/)
    .map((line) => line.match(/\trefs\/tags\/(\S+)$/)?.[1])
    .filter(Boolean);
  const tag = newestStableTag(tags);
  if (!tag) throw new Error("No stable release exists on origin (expected a vX.Y.Z tag).");
  return tag;
}

if (isEntryScript(import.meta.url)) {
  process.stdout.write(`${resolveNewestStableTag(process.cwd())}\n`);
}
