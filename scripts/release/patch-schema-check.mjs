// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a release cut off `main` does to the gateway's database migrations.
 *
 * Numbered migrations — the chain up to the numbered head — are numbered by
 * `main`: one added only on a branch takes a number `main` gives to a
 * different migration. A host upgraded to that patch records the branch's
 * number as applied, so the next upgrade to a later release from `main` skips
 * `main`'s migration of the same number or runs its own steps on a schema they
 * were not written for. A numbered head that moves on a branch is therefore
 * refused unless the operator states the change is safe — for example a
 * migration cherry-picked unchanged from `main`, at the number `main` gave it.
 *
 * Keyed migrations, which follow the numbered head, are identified by key, so
 * a patch may carry them; the check lists them. A key that `origin/main` does
 * not have yet is called out: `main` must carry the same key (as a no-op
 * tombstone if it does not need the change), or a database this release
 * migrated holds a migration `main` does not know. `release -- sync-main`
 * records the patch's order on `main`, whose convergence test replays it.
 *
 * Both are read with `git show` at each revision, never by importing them, so
 * it reads any commit without a checkout.
 */

import { highestStableTag } from "./highest-version.mjs";

export const ALLOW_SCHEMA_CHANGE_FLAG = "--allow-schema-change";
export const SCHEMA_VERSION_FILE = "packages/gateway/src/data/schema-version.ts";
export const KEYED_MIGRATIONS_FILE = "packages/gateway/src/data/keyed-migrations.ts";

// A tree with keyed migrations declares its closed chain as LEGACY_SCHEMA_HEAD
// (and LATEST_SCHEMA_VERSION as the keyed marker); one before them declares
// its head as LATEST_SCHEMA_VERSION.
const NUMBERED_HEAD = /^export const (?:LEGACY_SCHEMA_HEAD|LATEST_SCHEMA_VERSION) = (\d+);$/mu;
const KEY = /^\s*key: "(\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*)",$/gmu;

/** The last numbered migration `source` declares, or null when it declares none. */
export function parseNumberedHead(source) {
  const match = source.match(NUMBERED_HEAD);
  return match ? Number(match[1]) : null;
}

/** The keys of the keyed migrations `source` lists, in list order. */
export function parseMigrationKeys(source) {
  return [...source.matchAll(KEY)].map((match) => match[1]);
}

function fileAt(root, git, revision, path) {
  const shown = git(root, ["show", `${revision}:${path}`]);
  return shown.code === 0 ? shown.stdout : null;
}

function numberedHeadAt(root, git, revision) {
  const source = fileAt(root, git, revision, SCHEMA_VERSION_FILE);
  return source === null ? null : parseNumberedHead(source);
}

function keysAt(root, git, revision) {
  const source = fileAt(root, git, revision, KEYED_MIGRATIONS_FILE);
  return source === null ? [] : parseMigrationKeys(source);
}

/**
 * The base release of HEAD — the highest stable tag HEAD contains — and what
 * HEAD's migrations add to it. Returns null when HEAD adds none or there is no
 * base release; `{ refusal }` when the numbered head moved and the operator
 * did not `allowed` it; `{ note }` otherwise.
 */
export function patchSchemaChange(root, git, { allowed = false } = {}) {
  const merged = git(root, ["tag", "--merged", "HEAD", "--list", "v*"]);
  if (merged.code !== 0) throw new Error(`Could not list the tags HEAD contains: ${merged.stderr}`);
  const base = highestStableTag(merged.stdout.split(/\r?\n/u).filter(Boolean));
  if (!base) return null;
  const head = numberedHeadAt(root, git, "HEAD");
  if (head === null) {
    throw new Error(`Could not read the numbered schema head from ${SCHEMA_VERSION_FILE}`);
  }
  const notes = [];
  const before = numberedHeadAt(root, git, base);
  if (before !== head) {
    const moved =
      before === null
        ? `${base} declares no numbered schema head in ${SCHEMA_VERSION_FILE}, and HEAD declares ${head}`
        : `The numbered schema head is ${head} here and ${before} at ${base}, the release this branch starts from`;
    if (!allowed) {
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
    notes.push(`! ${moved}. Releasing anyway: ${ALLOW_SCHEMA_CHANGE_FLAG}.`);
  }
  const baseKeys = new Set(keysAt(root, git, base));
  const added = keysAt(root, git, "HEAD").filter((key) => !baseKeys.has(key));
  if (added.length > 0) {
    notes.push(
      `ℹ This release adds keyed migration(s) ${added.join(", ")}. After tagging, ` +
        "`npm run release -- sync-main` records their order on main, whose convergence test " +
        "replays it.",
    );
    const onMain = new Set(keysAt(root, git, "origin/main"));
    const missing = added.filter((key) => !onMain.has(key));
    if (missing.length > 0) {
      notes.push(
        `! origin/main does not have ${missing.join(", ")} yet: add each there under the same ` +
          "key (as a no-op if main does not need it) before main's next release, or a database " +
          "this release migrated holds a migration main does not know.",
      );
    }
  }
  return notes.length > 0 ? { note: notes.join("\n") } : null;
}
