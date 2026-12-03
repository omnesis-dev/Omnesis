// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { KEYED_MIGRATIONS_FILE, parseMigrationKeys } from "./patch-schema-check.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  formatReleasedMigrations,
  migrationsOfTree,
  readReleasedMigrations,
  releaseEntryMatches,
  RELEASED_MIGRATIONS_FILE,
  releaseEntryFromRevision,
  repoRoot,
  withRelease,
} from "./released-migrations.mjs";

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-released-migrations-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const base = {
  format: 1,
  releases: {
    "v0.9.0": { numberedHead: 225, keyed: ["2030-01-01-a"] },
    "v0.10.0": { numberedHead: 225, keyed: ["2030-01-01-a", "2030-01-02-b"] },
  },
  forks: {},
};

test("the checked-in file is valid and formatted as the formatter writes it", async () => {
  const released = readReleasedMigrations();
  expect(await formatReleasedMigrations(released)).toBe(
    readFileSync(RELEASED_MIGRATIONS_FILE, "utf8"),
  );
  // Every stable release since the downgrade check existed is recorded.
  expect(Object.keys(released.releases)).toContain("v0.8.1");
});

test("records a release in version order, replacing an earlier entry of the same version", () => {
  const recorded = withRelease(base, "0.9.1", { numberedHead: 225, keyed: ["2030-01-03-c"] });
  expect(Object.keys(recorded.releases)).toEqual(["v0.9.0", "v0.9.1", "v0.10.0"]);
  const again = withRelease(recorded, "0.9.1", { numberedHead: 225, keyed: [] });
  expect(again.releases["v0.9.1"]).toEqual({ numberedHead: 225, keyed: [] });
  expect(Object.keys(again.releases)).toHaveLength(3);
  expect(() => withRelease(base, "0.9", { numberedHead: 1, keyed: [] })).toThrow(
    /not a release version/,
  );
});

test("matches only the exact entry, key order included", () => {
  expect(releaseEntryMatches(base, "0.9.0", { numberedHead: 225, keyed: ["2030-01-01-a"] })).toBe(
    true,
  );
  expect(
    releaseEntryMatches(base, "0.10.0", {
      numberedHead: 225,
      keyed: ["2030-01-02-b", "2030-01-01-a"],
    }),
  ).toBe(false);
  expect(releaseEntryMatches(base, "0.11.0", { numberedHead: 225, keyed: [] })).toBe(false);
});

test("refuses a malformed file", () => {
  const write = (value) => {
    const path = join(dir, "released.json");
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  expect(() => readReleasedMigrations(write({ ...base, format: 2 }))).toThrow(/format 1/);
  expect(() =>
    readReleasedMigrations(
      write({ ...base, releases: { "v1.0.0": { numberedHead: 1, keyed: ["a", "a"] } } }),
    ),
  ).toThrow(/invalid entry v1\.0\.0/);
  expect(() => readReleasedMigrations(write({ ...base, forks: { other: { keyed: [] } } }))).toThrow(
    /invalid entry other/,
  );
});

test("reads this tree's own migrations, as the patch schema check reads them", async () => {
  const tree = await migrationsOfTree(repoRoot);
  expect(tree.numberedHead).toBeGreaterThan(0);
  expect(new Set(tree.keyed).size).toBe(tree.keyed.length);
  // A tree from before keyed migrations, such as an older release branch,
  // records its numbered head and no keys.
  const own = join(repoRoot, KEYED_MIGRATIONS_FILE);
  if (existsSync(own)) {
    expect(tree.keyed.length).toBeGreaterThan(0);
    expect(tree.keyed).toEqual(parseMigrationKeys(readFileSync(own, "utf8")));
  } else {
    expect(tree.keyed).toEqual([]);
  }
});

test("a release's entry is read from its own record, or derived for a release before the record", () => {
  const record = JSON.stringify({ format: 1, releases: { "v0.9.1": base.releases["v0.9.0"] } });
  expect(
    releaseEntryFromRevision("0.9.1", { releasedMigrationsText: record, schemaVersionText: null }),
  ).toEqual({ numberedHead: 225, keyed: ["2030-01-01-a"] });
  // Before the record existed, a release had no keyed migrations.
  expect(
    releaseEntryFromRevision("0.8.2", {
      releasedMigrationsText: null,
      schemaVersionText: "export const LATEST_SCHEMA_VERSION = 220;\n",
    }),
  ).toEqual({ numberedHead: 220, keyed: [] });
  // A release with the record but no entry of its own recorded nothing.
  expect(
    releaseEntryFromRevision("0.9.2", {
      releasedMigrationsText: record,
      schemaVersionText: "export const LEGACY_SCHEMA_HEAD = 225;\n",
    }),
  ).toBeNull();
  expect(
    releaseEntryFromRevision("0.1.0", { releasedMigrationsText: null, schemaVersionText: null }),
  ).toBeNull();
});
