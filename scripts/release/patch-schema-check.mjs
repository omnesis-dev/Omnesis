// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether a release cut off `main` changes the gateway's database schema.
 *
 * Gateway migrations are numbered, and `main` owns the numbering: a migration
 * that exists only on a patch branch takes a number `main` gives to a
 * different migration. A host upgraded to that patch records the branch's
 * number as applied, so the next upgrade to a later release from `main`
 * skips `main`'s migration of the same number or runs its own steps on top of
 * a schema they were not written for. A schema version that moves on a branch
 * is therefore refused unless the operator states the change is safe — for
 * example a migration cherry-picked unchanged from `main`, at the number
 * `main` gave it.
 *
 * The version is read from `packages/gateway/src/data/schema-version.ts` at
 * each revision with `git show`, never by importing it, so it reads any commit
 * without a checkout.
 */

import { highestStableTag } from "./highest-version.mjs";

export const ALLOW_SCHEMA_CHANGE_FLAG = "--allow-schema-change";
export const SCHEMA_VERSION_FILE = "packages/gateway/src/data/schema-version.ts";

const DECLARATION = /^export const LATEST_SCHEMA_VERSION = (\d+);$/mu;

/** `LATEST_SCHEMA_VERSION` as `source` declares it, or null when it does not. */
export function parseSchemaVersion(source) {
  const match = source.match(DECLARATION);
  return match ? Number(match[1]) : null;
}

function schemaVersionAt(root, git, revision) {
  const shown = git(root, ["show", `${revision}:${SCHEMA_VERSION_FILE}`]);
  return shown.code === 0 ? parseSchemaVersion(shown.stdout) : null;
}

/**
 * The base release of HEAD — the highest stable tag HEAD contains — and the
 * schema version there and at HEAD. Returns null when the schema is unchanged
 * since the base release or there is no base release, and `{ refusal }`
 * otherwise — or `{ note }` instead when the operator `allowed` the change.
 */
export function patchSchemaChange(root, git, { allowed = false } = {}) {
  const merged = git(root, ["tag", "--merged", "HEAD", "--list", "v*"]);
  if (merged.code !== 0) throw new Error(`Could not list the tags HEAD contains: ${merged.stderr}`);
  const base = highestStableTag(merged.stdout.split(/\r?\n/u).filter(Boolean));
  if (!base) return null;
  const head = schemaVersionAt(root, git, "HEAD");
  if (head === null)
    throw new Error(`Could not read LATEST_SCHEMA_VERSION from ${SCHEMA_VERSION_FILE}`);
  const before = schemaVersionAt(root, git, base);
  if (before === head) return null;
  const moved =
    before === null
      ? `${base} declares no LATEST_SCHEMA_VERSION in ${SCHEMA_VERSION_FILE}, and HEAD declares ${head}`
      : `LATEST_SCHEMA_VERSION is ${head} here and ${before} at ${base}, the release this branch starts from`;
  if (allowed) return { note: `! ${moved}. Releasing anyway: ${ALLOW_SCHEMA_CHANGE_FLAG}.` };
  return {
    refusal:
      `${moved}. This commit is not on origin/main, and main numbers the gateway's ` +
      "migrations: a migration added only on this branch takes a number main gives to another " +
      "one, so a host that installs this release would skip or misapply main's migration of " +
      "that number when it next upgrades to a release from main. Release a schema change " +
      `from main instead, or pass ${ALLOW_SCHEMA_CHANGE_FLAG} when every migration here is ` +
      "main's own, cherry-picked unchanged at the number main gave it.",
  };
}
