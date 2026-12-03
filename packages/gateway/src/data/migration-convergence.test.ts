// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Every path a released database takes to this build's migrations ends where
 * a straight upgrade ends.
 *
 * A release cut from a branch, or a fork, can apply keyed migrations in a
 * different order than `main` lists them; its databases then reach this
 * build's list with some later migrations already applied. Keyed migrations
 * must not depend on that order. `scripts/release/released-migrations.json`
 * records each release's order, and this suite replays each one over a
 * database the v0.6.0 release created (`fixtures/release-188/`), then opens it
 * with this build, and requires the schema and every table's row count to
 * match a straight upgrade of the same database.
 *
 * It also holds the rule that keeps those paths possible: every key a release
 * applied stays in this build's list (as a no-op tombstone if it is obsolete),
 * so no released database carries a migration `main` does not know.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createDatabase } from "../db.js";
import { schemaObjects } from "../testing/schema-shape.js";
import {
  KEYED_MIGRATIONS,
  LEGACY_SCHEMA_HEAD,
  MIGRATIONS,
  runMigrations,
  type KeyedMigration,
} from "./migrations.js";
import { runSchemaSetup } from "./schema.js";
import type { Db } from "./types.js";

interface ReleasedPath {
  /** The last numbered migration the release carries. */
  numberedHead: number;
  /** Its keyed migrations, in its order. Empty for a release before keyed migrations. */
  keyed: string[];
}

interface ReleasedMigrations {
  format: number;
  releases: Record<string, ReleasedPath>;
  forks: Record<string, ReleasedPath>;
}

const released = JSON.parse(
  readFileSync(
    new URL("../../../../scripts/release/released-migrations.json", import.meta.url),
    "utf8",
  ),
) as ReleasedMigrations;
const recorded: Array<[string, ReleasedPath]> = [
  ...Object.entries(released.releases),
  ...Object.entries(released.forks).map(([name, path]): [string, ReleasedPath] => [
    `fork ${name}`,
    path,
  ]),
];

const seedFixture = new URL("./fixtures/release-188/", import.meta.url);
const SEED_SCHEMA = 188;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-convergence-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function seedCopy(name: string): string {
  const path = join(dir, `${name}.db`);
  writeFileSync(path, gunzipSync(readFileSync(new URL("gateway.db.gz", seedFixture))));
  return path;
}

/** What the database holds, as far as convergence is concerned. */
function state(db: Db): { schema: unknown; rows: Record<string, number> } {
  const tables = db
    .prepare<[], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
  return {
    schema: schemaObjects(db as unknown as Database.Database),
    rows: Object.fromEntries(
      tables.map((table) => [
        table,
        db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM "${table}"`).get()!.n,
      ]),
    ),
  };
}

/**
 * Take the database at `path` along `path` the way that release's runner
 * did: its numbered chain, then — for a release with keyed migrations — the
 * switch and its keyed migrations in its own order, using this build's bodies.
 */
function migrateAlong(path: string, along: ReleasedPath, byKey: Map<string, KeyedMigration>) {
  const db = new Database(path) as unknown as Db;
  try {
    runSchemaSetup(db);
    if (along.keyed.length > 0) {
      runMigrations(db, {
        migrations: MIGRATIONS,
        legacyHead: along.numberedHead,
        keyed: along.keyed.map((key) => byKey.get(key)!),
      });
    } else {
      // A release with no keyed migrations predates the switch: its chain
      // stops at its head, and its database stays numbered.
      const version = db.pragma("user_version", { simple: true }) as number;
      const rest = MIGRATIONS.filter((m) => m.version > version && m.version <= along.numberedHead);
      if (rest.length > 0)
        runMigrations(db, { migrations: rest, legacyHead: along.numberedHead + 1 });
      expect(db.pragma("user_version", { simple: true })).toBe(along.numberedHead);
    }
  } finally {
    db.close();
  }
}

describe("released migration paths", () => {
  const byKey = new Map(KEYED_MIGRATIONS.map((m) => [m.key, m]));

  test("every recorded path is well-formed", () => {
    expect(released.format).toBe(1);
    expect(recorded.length).toBeGreaterThan(0);
    for (const [name, path] of recorded) {
      expect(path.numberedHead, name).toBeLessThanOrEqual(LEGACY_SCHEMA_HEAD);
      // A release with keyed migrations had finished the numbered chain.
      if (path.keyed.length > 0) expect(path.numberedHead, name).toBe(LEGACY_SCHEMA_HEAD);
    }
  });

  test("every key a release or fork applied is still in this build's list", () => {
    const missing = recorded.flatMap(([name, path]) =>
      path.keyed.filter((key) => !byKey.has(key)).map((key) => `${name}: ${key}`),
    );
    expect(
      missing,
      "a released key left the list: databases that applied it would look newer than this build. " +
        "Restore it under the same key, as a no-op tombstone if it is obsolete",
    ).toEqual([]);
  });

  // Paths that share an order converge the same way; replay each order once.
  const distinct = new Map<string, { names: string[]; path: ReleasedPath }>();
  for (const [name, path] of recorded) {
    if (path.numberedHead < SEED_SCHEMA) continue;
    const id = `${path.numberedHead}|${path.keyed.join(",")}`;
    const entry = distinct.get(id) ?? { names: [], path };
    entry.names.push(name);
    distinct.set(id, entry);
  }

  test("the recorded paths include at least one release the seed predates", () => {
    expect(distinct.size).toBeGreaterThan(0);
  });

  for (const { names, path } of distinct.values()) {
    test(`a database ${names.join(", ")} migrated reaches the same schema and rows as a straight upgrade`, () => {
      const straightPath = seedCopy("straight");
      const straight = createDatabase(straightPath);
      const expected = state(straight);
      straight.close();

      const releasedPath = seedCopy("released");
      migrateAlong(releasedPath, path, byKey);
      const upgraded = createDatabase(releasedPath);
      try {
        expect(state(upgraded)).toEqual(expected);
      } finally {
        upgraded.close();
      }
    });
  }
});

describe("the convergence check itself", () => {
  // Two keyed migrations that do not commute: one rebuilds a table by copying
  // an explicit column list, the other adds a column to it. Applied in the
  // other order, the rebuild drops the column and nothing brings it back.
  const rebuild: KeyedMigration = {
    key: "2030-01-01-rebuild-items",
    description: "rebuild items with an explicit column list",
    invalidatesSourceCursors: false,
    up(db) {
      db.exec("CREATE TABLE items_next (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
      db.exec("INSERT INTO items_next (id, name) SELECT id, name FROM items");
      db.exec("DROP TABLE items");
      db.exec("ALTER TABLE items_next RENAME TO items");
    },
  };
  const addColumn: KeyedMigration = {
    key: "2030-01-02-items-note",
    description: "items gain a note",
    invalidatesSourceCursors: false,
    up(db) {
      const has = db
        .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('items')")
        .all()
        .some((c) => c.name === "note");
      if (!has) db.exec("ALTER TABLE items ADD COLUMN note TEXT");
    },
  };

  function itemsAfter(...lists: KeyedMigration[][]): unknown {
    const db = new Database(":memory:") as unknown as Db;
    try {
      db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
      db.exec("INSERT INTO items (name) VALUES ('a'), ('b')");
      for (const list of lists) runMigrations(db, { migrations: [], legacyHead: 0, keyed: list });
      return state(db);
    } finally {
      db.close();
    }
  }

  test("notices a pair of migrations whose result depends on their order", () => {
    const straight = itemsAfter([rebuild, addColumn]);
    // A release branch shipped the new column before the rebuild.
    const branch = itemsAfter([addColumn], [rebuild, addColumn]);
    expect(branch).not.toEqual(straight);
    expect(JSON.stringify(straight)).toContain("note");
    expect(JSON.stringify(branch)).not.toContain("note");
  });

  test("accepts the same pair once the rebuild keeps every column", () => {
    const keepsColumns: KeyedMigration = {
      ...rebuild,
      up(db) {
        const cols = db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('items')")
          .all()
          .map((c) => c.name);
        const extra = cols.filter((c) => c !== "id" && c !== "name");
        db.exec(
          `CREATE TABLE items_next (id INTEGER PRIMARY KEY, name TEXT NOT NULL${extra
            .map((c) => `, ${c} TEXT`)
            .join("")})`,
        );
        db.exec(`INSERT INTO items_next SELECT ${cols.join(", ")} FROM items`);
        db.exec("DROP TABLE items");
        db.exec("ALTER TABLE items_next RENAME TO items");
      },
    };
    expect(itemsAfter([addColumn], [keepsColumns, addColumn])).toEqual(
      itemsAfter([keepsColumns, addColumn]),
    );
  });
});
