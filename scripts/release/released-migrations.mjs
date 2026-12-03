#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The migrations each release applies to `omnesis.db`, in the order it
 * applies them.
 *
 *   node scripts/release/released-migrations.mjs record <x.y.z> [--tree <checkout>]
 *   node scripts/release/released-migrations.mjs check <x.y.z> [--tree <checkout>]
 *
 * `released-migrations.json` beside this script holds one entry per release:
 * the last numbered migration it carries and its keyed migrations in list
 * order. A release cut from a branch can apply keyed migrations in a different
 * order than `main` lists them, so a database it migrated reaches `main`'s
 * migrations by another path. `migration-convergence.test.ts` replays every
 * recorded path and requires it to end in the schema a straight upgrade
 * reaches, and requires every key a release applied to stay in `main`'s list.
 *
 * `npm run release -- version` records the release tree's entry, and the tag
 * preflight refuses a release whose entry is not its own. A fork whose users
 * move to upstream adds its released orders under `forks` the same way.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compareStableVersions } from "./highest-version.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "..", "..");
export const RELEASED_MIGRATIONS_PATH = "scripts/release/released-migrations.json";
export const RELEASED_MIGRATIONS_FILE = join(repoRoot, RELEASED_MIGRATIONS_PATH);
export const RELEASED_MIGRATIONS_FORMAT = 1;

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * The migrations of the tree at `treeRoot`, read through that tree's own
 * modules with its own tsx. A tree from before keyed migrations reports its
 * numbered head and no keys.
 */
export async function migrationsOfTree(treeRoot = repoRoot) {
  const root = resolve(treeRoot);
  const tsx = createRequire(join(root, "package.json")).resolve("tsx/esm/api");
  const { register } = await import(pathToFileURL(tsx).href);
  const unregister = register();
  try {
    const data = join(root, "packages", "gateway", "src", "data");
    const versions = await import(pathToFileURL(join(data, "schema-version.ts")).href);
    if (versions.LEGACY_SCHEMA_HEAD === undefined) {
      return { numberedHead: versions.LATEST_SCHEMA_VERSION, keyed: [] };
    }
    const { KEYED_MIGRATIONS } = await import(
      pathToFileURL(join(data, "keyed-migrations.ts")).href
    );
    return {
      numberedHead: versions.LEGACY_SCHEMA_HEAD,
      keyed: KEYED_MIGRATIONS.map((migration) => migration.key),
    };
  } finally {
    await unregister();
  }
}

export function readReleasedMigrations(file = RELEASED_MIGRATIONS_FILE) {
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (
    parsed?.format !== RELEASED_MIGRATIONS_FORMAT ||
    typeof parsed.releases !== "object" ||
    typeof parsed.forks !== "object"
  ) {
    throw new Error(
      `${file}: not a released-migrations file of format ${RELEASED_MIGRATIONS_FORMAT}`,
    );
  }
  for (const [name, entry] of [
    ...Object.entries(parsed.releases),
    ...Object.entries(parsed.forks),
  ]) {
    if (
      !Number.isSafeInteger(entry?.numberedHead) ||
      !Array.isArray(entry.keyed) ||
      entry.keyed.some((key) => typeof key !== "string") ||
      new Set(entry.keyed).size !== entry.keyed.length
    ) {
      throw new Error(`${file}: invalid entry ${name}`);
    }
  }
  return parsed;
}

/** `released` with `version`'s entry set to `entry`, releases in version order. */
export function withRelease(released, version, entry) {
  if (!VERSION.test(version)) throw new Error(`not a release version: ${version}`);
  const releases = { ...released.releases, [`v${version}`]: entry };
  const ordered = Object.fromEntries(
    Object.keys(releases)
      .sort(compareStableVersions)
      .map((name) => [name, releases[name]]),
  );
  return { ...released, releases: ordered };
}

/** The file's text for `released`. The file is excluded from Prettier; this is its format. */
export function formatReleasedMigrations(released) {
  return JSON.stringify(released, null, 2) + "\n";
}

/**
 * A release's entry from its own files, read at a git revision: the entry it
 * recorded in this file, or — for a release from before the file existed,
 * which by then had no keyed migrations — its numbered head; null when
 * neither says. `releasedMigrationsText` and `schemaVersionText` are the two
 * files' text at that revision, null when absent.
 */
export function releaseEntryFromRevision(version, { releasedMigrationsText, schemaVersionText }) {
  if (releasedMigrationsText !== null) {
    const recorded = JSON.parse(releasedMigrationsText).releases?.[`v${version}`];
    if (recorded) return recorded;
  }
  const numbered = /^export const (?:LEGACY_SCHEMA_HEAD|LATEST_SCHEMA_VERSION) = (\d+);$/mu.exec(
    schemaVersionText ?? "",
  );
  if (releasedMigrationsText === null && numbered) {
    return { numberedHead: Number(numbered[1]), keyed: [] };
  }
  return null;
}

/** Whether `entry` is exactly the release entry recorded for `version`. */
export function releaseEntryMatches(released, version, entry) {
  const recorded = released.releases[`v${version}`];
  return (
    recorded !== undefined &&
    recorded.numberedHead === entry.numberedHead &&
    JSON.stringify(recorded.keyed) === JSON.stringify(entry.keyed)
  );
}

if (import.meta.main) {
  const [command, version, ...rest] = process.argv.slice(2);
  const treeIndex = rest.indexOf("--tree");
  const tree = treeIndex === -1 ? repoRoot : rest[treeIndex + 1];
  if (!["record", "check"].includes(command) || !version || !VERSION.test(version) || !tree) {
    console.error("Usage: released-migrations.mjs <record|check> <x.y.z> [--tree <checkout>]");
    process.exit(2);
  }
  const entry = await migrationsOfTree(tree);
  const released = readReleasedMigrations();
  if (command === "record") {
    writeFileSync(
      RELEASED_MIGRATIONS_FILE,
      formatReleasedMigrations(withRelease(released, version, entry)),
    );
    console.log(
      `Recorded v${version}: numbered head ${entry.numberedHead}, ${entry.keyed.length} keyed migration(s).`,
    );
  } else if (!releaseEntryMatches(released, version, entry)) {
    console.error(
      `released-migrations.json does not record v${version}'s migrations; run \`npm run release -- version ${version}\`.`,
    );
    process.exit(1);
  }
}
