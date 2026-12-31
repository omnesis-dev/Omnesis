// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The keyed migration runner: the one-time switch from the numbered chain,
 * keyed migrations applied by key in list order, failures and crashes, the
 * downgrade check on keyed databases, and the facts other stores derive from
 * the applied set.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { startFailure, type Logger } from "@omnesis/core";
import {
  knowledgeCueLookup,
  knowledgeCueTicket,
  prepareKnowledgeCues,
  publishKnowledgeCues,
} from "../brain/knowledge/cue-index.js";
import { createDatabase } from "../db.js";
import { schemaObjects } from "../testing/schema-shape.js";
import {
  CURSOR_COMPAT_KEYS,
  CURSOR_COMPAT_SCHEMA_VERSION,
  cursorCompatSchemaVersion,
  KEYED_MIGRATIONS,
  KEYED_SCHEMA_VERSION,
  LATEST_SCHEMA_VERSION,
  LEGACY_SCHEMA_HEAD,
  MIGRATION_KEY_PATTERN,
  MIGRATIONS,
  runDowngradeCompatCheck,
  runMigrations,
  type KeyedMigration,
  type MigrationProgress,
} from "./migrations.js";
import { migrationGeneration, cursorChangingKeys } from "./keyed-migrations.js";
import { runSchemaSetup } from "./schema.js";
import { getWipeEpoch, setSyncState } from "./repositories/SyncStateRepository.js";
import type { Db } from "./types.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omnesis-keyed-mig-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function capturingLog(): { log: Logger; info: string[]; warn: string[] } {
  const info: string[] = [];
  const warn: string[] = [];
  const log = {
    info: (message: string) => info.push(message),
    warn: (message: string) => warn.push(message),
    debug: vi.fn(),
    error: vi.fn(),
  } as unknown as Logger;
  return { log, info, warn };
}

const userVersion = (db: Db): number =>
  db.prepare<[], { user_version: number }>("PRAGMA user_version").get()!.user_version;

const appliedKeys = (db: Db): string[] =>
  db
    .prepare<[], { key: string }>("SELECT key FROM applied_migrations ORDER BY rowid")
    .all()
    .map((row) => row.key);

const columns = (db: Db, table: string): string[] =>
  db
    .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .map((row) => row.name);

const tableExists = (db: Db, table: string): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
  undefined;

/**
 * The database a build from before keyed migrations leaves behind: the whole
 * numbered chain, `user_version` at its head, no `applied_migrations` table and
 * no `cursor_compat_keys` column.
 *
 * The chain runs in memory and the result is copied to `path`: on disk every
 * numbered migration commits on its own, several synchronous writes each.
 */
function preKeyedDatabase(path: string): Db {
  const seed = new Database(":memory:");
  try {
    const db = seed as unknown as Db;
    runSchemaSetup(db);
    runMigrations(db, { migrations: MIGRATIONS, legacyHead: LEGACY_SCHEMA_HEAD + 1 });
    db.exec("DROP TABLE applied_migrations");
    db.exec("ALTER TABLE sync_state DROP COLUMN cursor_compat_keys");
    writeFileSync(path, seed.serialize(), { flag: "wx" });
  } finally {
    seed.close();
  }
  const db = new Database(path) as unknown as Db;
  expect(userVersion(db)).toBe(LEGACY_SCHEMA_HEAD);
  return db;
}

function keyed(key: string, up: (db: Db) => void, extra: Partial<KeyedMigration> = {}) {
  return {
    key,
    description: `fixture ${key}`,
    invalidatesSourceCursors: false,
    up,
    ...extra,
  } satisfies KeyedMigration;
}

describe("the keyed migration list", () => {
  test("every key is well-formed and unique, and every migration decided on cursors", () => {
    const keys = KEYED_MIGRATIONS.map((m) => m.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const m of KEYED_MIGRATIONS) {
      expect(m.key, m.key).toMatch(MIGRATION_KEY_PATTERN);
      expect(m.description.trim().length, m.key).toBeGreaterThan(0);
      expect(typeof m.invalidatesSourceCursors, m.key).toBe("boolean");
      expect(typeof m.up, m.key).toBe("function");
    }
  });

  test("the numbered chain ends where keyed migrations begin", () => {
    expect(MIGRATIONS.at(-1)!.version).toBe(LEGACY_SCHEMA_HEAD);
    expect(LATEST_SCHEMA_VERSION).toBe(KEYED_SCHEMA_VERSION);
    expect(KEYED_SCHEMA_VERSION).toBeGreaterThan(LEGACY_SCHEMA_HEAD * 1000);
  });

  test("every keyed migration is idempotent: running it again on a migrated database changes nothing", () => {
    // A fork's or a release branch's database can apply a migration under its
    // key and then meet it again in another order; it must be harmless to run
    // twice.
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db);
      setSyncState(db, "notes:fixture", { page: 3 });
      const snapshot = () => ({
        schema: schemaObjects(db as unknown as Database.Database),
        rows: Object.fromEntries(
          db
            .prepare<[], { name: string }>(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE 'sqlite_%' ORDER BY name",
            )
            .all()
            .map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}"`).all()]),
        ),
      });
      const before = snapshot();
      for (const m of KEYED_MIGRATIONS) {
        if (m.ownTransaction) m.up(db);
        else db.transaction(() => m.up(db))();
        expect(snapshot(), m.key).toEqual(before);
      }
    } finally {
      db.close();
    }
  });

  test("an upgrade keeps observations without inventing source generations or time entries", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db);
      const fresh = schemaObjects(db as unknown as Database.Database);
      db.exec(`
        DELETE FROM applied_migrations WHERE key='2026-12-30-observation-source-generation';
        ALTER TABLE observation_citations DROP COLUMN source_generation;
        DELETE FROM applied_migrations WHERE key='2026-12-30-observation-temporal-pair';
        ALTER TABLE observations DROP COLUMN temporal_pair_json;
        INSERT INTO observations(id,created_by_run,summary,why,user_authored,state,claims_json,created_at,updated_at)
        VALUES ('entry','note','A lantern','',0,'live','[]',1,1);
        INSERT INTO observation_citations(observation_id,position,doc_id) VALUES('entry',0,'list');
      `);
      runMigrations(db);
      expect(schemaObjects(db as unknown as Database.Database)).toEqual(fresh);
      expect(db.prepare("SELECT id,temporal_pair_json FROM observations").all()).toEqual([
        { id: "entry", temporal_pair_json: null },
      ]);
      expect(db.prepare("SELECT * FROM observation_citations").all()).toEqual([
        { observation_id: "entry", position: 0, doc_id: "list", source_generation: null },
      ]);
    } finally {
      db.close();
    }
  });

  test("upgrades the routing indexes on an already stamped gateway", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db);
      const fresh = schemaObjects(db as unknown as Database.Database);
      db.exec(`
        DELETE FROM applied_migrations WHERE key='2026-12-28-knowledge-source-support';
        DROP INDEX knowledge_source_support;
        DELETE FROM applied_migrations WHERE key='2026-12-31-knowledge-source-context';
        DROP INDEX knowledge_source_context;
        DELETE FROM applied_migrations WHERE key='2026-12-29-knowledge-brief-pages';
        DROP INDEX knowledge_brief_pages;
        DELETE FROM applied_migrations WHERE key='2026-12-29-knowledge-brief-slots';
        DROP INDEX knowledge_brief_slots;
        DELETE FROM applied_migrations WHERE key='2026-12-28-knowledge-answer-source-seeks';
        DROP INDEX knowledge_answer_routes;
        CREATE INDEX knowledge_answer_routes
          ON knowledge_routing_hints(node_id,claim_id,coalesce(result_revision,node_revision))
          WHERE (disposition IS NULL OR disposition='defer' OR basis='source_cited')
            AND reason IN ('linked_evidence','open_question','subject_update');
      `);
      runMigrations(db);
      expect(schemaObjects(db as unknown as Database.Database)).toEqual(fresh);
      expect(appliedKeys(db)).toContain("2026-12-28-knowledge-answer-source-seeks");
      expect(appliedKeys(db)).toContain("2026-12-28-knowledge-source-support");
      expect(appliedKeys(db)).toContain("2026-12-31-knowledge-source-context");
      expect(appliedKeys(db)).toContain("2026-12-29-knowledge-brief-pages");
      expect(appliedKeys(db)).toContain("2026-12-29-knowledge-brief-slots");
    } finally {
      db.close();
    }
  });

  test.each(["text postings", "older seed"])(
    "upgrades %s to compact local cues without losing routing decisions",
    (shape) => {
      const db = new Database(":memory:") as unknown as Db;
      try {
        runSchemaSetup(db);
        runMigrations(db);
        const fresh = schemaObjects(db as unknown as Database.Database);
        db.exec(`
          DELETE FROM applied_migrations WHERE key='2026-12-28-knowledge-compact-cues';
          DROP TRIGGER knowledge_cues_delete;
          DROP TABLE knowledge_cues;
          DROP TABLE knowledge_cue_owners;
          CREATE TABLE knowledge_cues(term TEXT NOT NULL,
            node_id TEXT NOT NULL REFERENCES knowledge_nodes(id) ON DELETE CASCADE,
            PRIMARY KEY(term,node_id)) WITHOUT ROWID;
          CREATE INDEX knowledge_cues_node ON knowledge_cues(node_id);
          CREATE INDEX knowledge_routing_node ON knowledge_routing_hints(node_id,node_revision);
          CREATE TRIGGER knowledge_cues_delete BEFORE DELETE ON knowledge_nodes BEGIN
            DELETE FROM knowledge_cue_pending WHERE node_id=OLD.id;
            DELETE FROM knowledge_cues WHERE node_id=OLD.id;
          END;
          INSERT INTO knowledge_nodes(id,kind,title,markdown,plain_text,revision,meaning_revision,
            meaning_hash,validity,metadata_json,fields_json,created_at,updated_at) VALUES
            ('page','wiki','Market gardens','','',1,1,'m','current','{}','{}',1,1),
            ('edit','wiki','Ceramic workshop','','',1,1,'n','current','{}','{}',2,2);
          DELETE FROM knowledge_cue_pending WHERE node_id='page';
          INSERT INTO knowledge_cues VALUES('obsolete','page');
          INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,
            source_created_at,source_updated_at,ingested_at,updated_at)
            VALUES('reply','invented','notes','reply','Reply','Changed','v1','2026-01-01','2026-01-01','2026-01-01','2026-01-01');
          INSERT INTO knowledge_discovery_targets VALUES('reply','v1','page',3);
          INSERT INTO knowledge_routing_hints(source_id,source_revision,node_id,node_revision,
            claim_id,reason,disposition,basis,result_revision)
            VALUES('reply','v1','page',1,'plan','open_question','defer','insufficient_evidence',1);
        `);
        const old = prepareKnowledgeCues(db);
        expect(old.map((row) => row.id)).toEqual(["edit"]);
        if (shape === "older seed") {
          // Seeded copies omit derived tables but carry triggers on the nodes.
          db.exec(`
            DROP TABLE knowledge_cue_pending;
            DROP TABLE knowledge_cues;
            DELETE FROM applied_migrations WHERE key='2026-12-27-knowledge-reconciliation-cues';
          `);
        }
        runSchemaSetup(db);
        runMigrations(db);
        expect(appliedKeys(db)).toContain("2026-12-28-knowledge-compact-cues");
        expect(schemaObjects(db as unknown as Database.Database)).toEqual(fresh);
        expect(db.prepare("SELECT disposition,basis FROM knowledge_routing_hints").all()).toEqual([
          { disposition: "defer", basis: "insufficient_evidence" },
        ]);
        expect(knowledgeCueTicket(db)).toBeNull();
        expect(db.prepare("SELECT 1 FROM knowledge_cues").get()).toBeUndefined();
        if (shape === "text postings") expect(publishKnowledgeCues(db, old)).toBe(0);
        const pending = prepareKnowledgeCues(db);
        expect(pending.map((row) => row.id)).toEqual(["edit", "page"]);
        expect(publishKnowledgeCues(db, pending)).toBe(2);
        const ticket = knowledgeCueTicket(db);
        expect(ticket).not.toBeNull();
        runSchemaSetup(db);
        runMigrations(db);
        expect(knowledgeCueTicket(db)).toBe(ticket);
        expect(knowledgeCueLookup(db)("gardens")).toEqual(["page"]);
        expect(knowledgeCueLookup(db)("workshop")).toEqual(["edit"]);
        db.exec("DELETE FROM knowledge_nodes WHERE id='page'");
        expect(knowledgeCueLookup(db)("gardens")).toEqual([]);
        expect(db.pragma("foreign_key_check")).toEqual([]);
      } finally {
        db.close();
      }
    },
  );

  test("the key pattern accepts dated names and refuses anything else", () => {
    expect("2026-12-01-sync-cursor-compat-keys").toMatch(MIGRATION_KEY_PATTERN);
    for (const bad of ["226", "v226", "2026-12-01", "2026-12-01-Upper", "2026-12-01-a--b", "x"])
      expect(bad).not.toMatch(MIGRATION_KEY_PATTERN);
  });
});

describe("switching to keyed migrations", () => {
  test("a fresh database runs the numbered chain, switches once, then every keyed migration", () => {
    const db = createDatabase(join(dir, "fresh.db"));
    try {
      expect(userVersion(db)).toBe(KEYED_SCHEMA_VERSION);
      const numbered = db
        .prepare<[], { version: number }>("SELECT version FROM schema_migrations ORDER BY version")
        .all()
        .map((row) => row.version);
      expect(numbered).toEqual(MIGRATIONS.map((m) => m.version));
      expect(appliedKeys(db)).toEqual(KEYED_MIGRATIONS.map((m) => m.key));
      expect(columns(db, "sync_state")).toContain("cursor_compat_keys");
    } finally {
      db.close();
    }
  });

  test("a database a pre-keyed build left at the numbered head switches without replaying anything", () => {
    const path = join(dir, "pre-keyed.db");
    const seed = preKeyedDatabase(path);
    // A cursor as that build writes it, before the stamp column exists.
    seed
      .prepare(
        `INSERT INTO sync_state (source_id, cursor, minimum_gateway_version) VALUES (?, ?, ?)`,
      )
      .run("notes:fixture", '{"page":7}', CURSOR_COMPAT_SCHEMA_VERSION);
    const numberedBefore = seed.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
    seed.close();

    const { log, info } = capturingLog();
    const db = new Database(path) as unknown as Db;
    try {
      runSchemaSetup(db);
      runDowngradeCompatCheck(db, { log });
      runMigrations(db, { log });
      expect(userVersion(db)).toBe(KEYED_SCHEMA_VERSION);
      expect(db.prepare("SELECT * FROM schema_migrations ORDER BY version").all()).toEqual(
        numberedBefore,
      );
      expect(appliedKeys(db)).toEqual(KEYED_MIGRATIONS.map((m) => m.key));
      expect(info.some((m) => /^running migration \d+:/.test(m))).toBe(false);
      expect(info).toContain(
        `numbered migrations complete at v${LEGACY_SCHEMA_HEAD}; migrations are recorded by key from now on`,
      );
      // The cursor the old build wrote is still there, unstamped.
      expect(
        db
          .prepare("SELECT cursor, cursor_compat_keys FROM sync_state WHERE source_id = ?")
          .get("notes:fixture"),
      ).toEqual({ cursor: '{"page":7}', cursor_compat_keys: "" });
    } finally {
      db.close();
    }
  });

  test("a database partway through the numbered chain finishes it before any keyed migration", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db, { migrations: MIGRATIONS.filter((m) => m.version <= 200) });
      expect(userVersion(db)).toBe(200);
      const order: string[] = [];
      runMigrations(db, {
        onProgress: (p) => {
          if (p.phase === "started") order.push(p.key ?? String(p.version));
        },
      });
      expect(order).toEqual([
        ...MIGRATIONS.filter((m) => m.version > 200).map((m) => String(m.version)),
        ...KEYED_MIGRATIONS.map((m) => m.key),
      ]);
      expect(userVersion(db)).toBe(KEYED_SCHEMA_VERSION);
    } finally {
      db.close();
    }
  });

  test("a second open is a complete no-op", () => {
    const path = join(dir, "twice.db");
    createDatabase(path).close();
    const before = new Database(path) as unknown as Db;
    const applied = before.prepare("SELECT * FROM applied_migrations ORDER BY key").all();
    before.close();
    const events: MigrationProgress[] = [];
    const db = createDatabase(path, { onMigrationProgress: (e) => events.push(e) });
    try {
      expect(db.prepare("SELECT * FROM applied_migrations ORDER BY key").all()).toEqual(applied);
      expect(events).toEqual([{ phase: "planned", current: 0, total: 0, completed: 0 }]);
    } finally {
      db.close();
    }
  });

  test("a numbered database past this build's head switches, keeps those migrations and names them", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db, { migrations: MIGRATIONS, legacyHead: LEGACY_SCHEMA_HEAD + 1 });
      // Another build's numbered migrations 226 and 227.
      db.exec("CREATE TABLE fork_only (id INTEGER PRIMARY KEY)");
      const log226 = db.prepare(
        "INSERT INTO schema_migrations (version, description, run_at, duration_ms) VALUES (?, ?, 0, 0)",
      );
      log226.run(LEGACY_SCHEMA_HEAD + 1, "a fork's own table");
      log226.run(LEGACY_SCHEMA_HEAD + 2, "a fork's own index");
      db.exec(`PRAGMA user_version = ${LEGACY_SCHEMA_HEAD + 2}`);
      db.exec("DROP TABLE applied_migrations");

      const { log, warn } = capturingLog();
      runMigrations(db, { log });
      expect(userVersion(db)).toBe(KEYED_SCHEMA_VERSION);
      expect(tableExists(db, "fork_only")).toBe(true);
      expect(appliedKeys(db)).toEqual(KEYED_MIGRATIONS.map((m) => m.key));
      expect(warn.join("\n")).toContain(
        `${LEGACY_SCHEMA_HEAD + 1} (a fork's own table), ${LEGACY_SCHEMA_HEAD + 2} (a fork's own index)`,
      );
    } finally {
      db.close();
    }
  });

  test("a slice of the numbered chain below the head never switches", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db, { migrations: MIGRATIONS.filter((m) => m.version <= 100) });
      expect(userVersion(db)).toBe(100);
      expect(appliedKeys(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("applying keyed migrations", () => {
  function keyedDatabase(): Db {
    const db = new Database(":memory:") as unknown as Db;
    runSchemaSetup(db);
    runMigrations(db, { migrations: [], keyed: [] });
    expect(userVersion(db)).toBe(KEYED_SCHEMA_VERSION);
    return db;
  }

  test("runs in list order, records each key once, and skips keys already applied", () => {
    const db = keyedDatabase();
    try {
      const ran: string[] = [];
      const a = keyed("2030-01-01-a", () => void ran.push("a"));
      const b = keyed("2030-01-02-b", () => void ran.push("b"));
      const c = keyed("2030-01-03-c", () => void ran.push("c"));
      // A release branch applied c first.
      runMigrations(db, { migrations: [], keyed: [c] });
      runMigrations(db, { migrations: [], keyed: [a, b, c] });
      runMigrations(db, { migrations: [], keyed: [a, b, c] });
      expect(ran).toEqual(["c", "a", "b"]);
      expect(appliedKeys(db)).toEqual(["2030-01-03-c", "2030-01-01-a", "2030-01-02-b"]);
      const row = db
        .prepare(
          "SELECT description, applied_at, duration_ms FROM applied_migrations WHERE key = ?",
        )
        .get("2030-01-01-a") as { description: string; applied_at: number; duration_ms: number };
      expect(row.description).toBe("fixture 2030-01-01-a");
      expect(row.applied_at).toBeGreaterThan(0);
      expect(row.duration_ms).toBeGreaterThanOrEqual(0);
    } finally {
      db.close();
    }
  });

  test("a failing migration rolls back its work, records nothing, stops the rest, and retries next boot", () => {
    const db = keyedDatabase();
    try {
      let fail = true;
      const a = keyed("2030-01-01-a", (d) => d.exec("CREATE TABLE a_done (id INTEGER)"));
      const b = keyed("2030-01-02-b", (d) => {
        d.exec("CREATE TABLE b_half (id INTEGER)");
        if (fail) throw new Error("disk full");
      });
      const c = keyed("2030-01-03-c", (d) => d.exec("CREATE TABLE c_done (id INTEGER)"));
      const events: MigrationProgress[] = [];
      expect(() =>
        runMigrations(db, {
          migrations: [],
          keyed: [a, b, c],
          onProgress: (e) => events.push(e),
        }),
      ).toThrow(/migration 2030-01-02-b \(fixture 2030-01-02-b\) failed: .*disk full/s);
      expect(appliedKeys(db)).toEqual(["2030-01-01-a"]);
      expect(tableExists(db, "a_done")).toBe(true);
      expect(tableExists(db, "b_half")).toBe(false);
      expect(tableExists(db, "c_done")).toBe(false);
      expect(userVersion(db)).toBe(KEYED_SCHEMA_VERSION);
      expect(events.at(-1)).toMatchObject({ phase: "failed", key: "2030-01-02-b" });

      fail = false;
      runMigrations(db, { migrations: [], keyed: [a, b, c] });
      expect(appliedKeys(db)).toEqual(["2030-01-01-a", "2030-01-02-b", "2030-01-03-c"]);
    } finally {
      db.close();
    }
  });

  test("an own-transaction migration whose record was lost re-runs its idempotent body", () => {
    const db = keyedDatabase();
    try {
      let bodies = 0;
      const rebuild = keyed(
        "2030-01-01-rebuild",
        (d) => {
          bodies += 1;
          d.exec("BEGIN");
          d.exec("CREATE TABLE IF NOT EXISTS rebuilt (id INTEGER)");
          d.exec("COMMIT");
        },
        { ownTransaction: true },
      );
      // The body committed, then the process died before the key was recorded.
      rebuild.up(db);
      expect(appliedKeys(db)).toEqual([]);
      runMigrations(db, { migrations: [], keyed: [rebuild] });
      expect(bodies).toBe(2);
      expect(appliedKeys(db)).toEqual(["2030-01-01-rebuild"]);
      runMigrations(db, { migrations: [], keyed: [rebuild] });
      expect(bodies).toBe(2);
    } finally {
      db.close();
    }
  });

  test("a crash right after the switch runs every keyed migration on the next boot", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      // The switch committed; no keyed migration had run yet.
      runMigrations(db, { keyed: [] });
      expect(userVersion(db)).toBe(KEYED_SCHEMA_VERSION);
      expect(appliedKeys(db)).toEqual([]);
      runMigrations(db);
      expect(appliedKeys(db)).toEqual(KEYED_MIGRATIONS.map((m) => m.key));
    } finally {
      db.close();
    }
  });

  test("progress counts numbered and keyed steps against one total that never changes", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db, { migrations: MIGRATIONS.filter((m) => m.version <= 220) });
      const events: MigrationProgress[] = [];
      const extra = keyed("2030-01-01-extra", () => {});
      runMigrations(db, { keyed: [...KEYED_MIGRATIONS, extra], onProgress: (e) => events.push(e) });
      const total = LEGACY_SCHEMA_HEAD - 220 + KEYED_MIGRATIONS.length + 1;
      expect(events.every((e) => e.total === total)).toBe(true);
      expect(events[0]).toEqual({ phase: "planned", current: 0, total, completed: 0 });
      expect(events.at(-1)).toEqual({
        phase: "committed",
        current: total,
        total,
        completed: total,
        key: "2030-01-01-extra",
      });
      const committed = events.filter((e) => e.phase === "committed");
      expect(committed.map((e) => e.completed)).toEqual(
        Array.from({ length: total }, (_, i) => i + 1),
      );
    } finally {
      db.close();
    }
  });

  test("the cursor-stamp migration adds its column once, and a fresh schema already has it", () => {
    const stamp = KEYED_MIGRATIONS.find((m) => m.key === "2026-12-01-sync-cursor-compat-keys")!;
    const path = join(dir, "stamp.db");
    const db = preKeyedDatabase(path);
    try {
      expect(columns(db, "sync_state")).not.toContain("cursor_compat_keys");
      stamp.up(db);
      stamp.up(db);
      expect(columns(db, "sync_state").filter((c) => c === "cursor_compat_keys")).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});

describe("the downgrade check on a keyed database", () => {
  function keyedWithCursors(): Db {
    const db = new Database(":memory:") as unknown as Db;
    runSchemaSetup(db);
    runMigrations(db);
    const write = db.prepare(
      `INSERT INTO sync_state (source_id, device_id, cursor, minimum_gateway_version, cursor_compat_keys)
       VALUES (?, ?, ?, ?, ?)`,
    );
    write.run("newer:shared", "", '{"page":1}', KEYED_SCHEMA_VERSION, "2030-01-05-new-cursors");
    write.run("newer:shared", "device-b", '{"page":2}', 0, "");
    write.run("plain:source", "", '{"page":3}', CURSOR_COMPAT_SCHEMA_VERSION, "");
    write.run("known:source", "", '{"page":4}', KEYED_SCHEMA_VERSION, "2030-01-01-known-cursors");
    return db;
  }

  const cursorOf = (db: Db, source: string, device = "") =>
    db
      .prepare<[string, string], { cursor: string; cursor_compat_keys: string }>(
        "SELECT cursor, cursor_compat_keys FROM sync_state WHERE source_id = ? AND device_id = ?",
      )
      .get(source, device);

  test("resets every row of a source stamped with a key this build does not know, and only that source", () => {
    const db = keyedWithCursors();
    try {
      const known = [
        ...KEYED_MIGRATIONS,
        keyed("2030-01-01-known-cursors", () => {}, { invalidatesSourceCursors: true }),
      ];
      const { log, warn } = capturingLog();
      runDowngradeCompatCheck(db, { log, keyed: known });
      expect(cursorOf(db, "newer:shared")).toEqual({ cursor: "{}", cursor_compat_keys: "" });
      expect(cursorOf(db, "newer:shared", "device-b")).toEqual({
        cursor: "{}",
        cursor_compat_keys: "",
      });
      expect(getWipeEpoch(db, "newer:shared")).toBe(1);
      expect(cursorOf(db, "plain:source")).toEqual({
        cursor: '{"page":3}',
        cursor_compat_keys: "",
      });
      expect(cursorOf(db, "known:source")).toEqual({
        cursor: '{"page":4}',
        cursor_compat_keys: "2030-01-01-known-cursors",
      });
      expect(getWipeEpoch(db, "plain:source")).toBe(0);
      expect(warn.join("\n")).toContain("migration 2030-01-05-new-cursors");

      // Idempotent: nothing left to reset.
      runDowngradeCompatCheck(db, { log, keyed: known });
      expect(getWipeEpoch(db, "newer:shared")).toBe(1);
    } finally {
      db.close();
    }
  });

  test("names migrations the database has that this build does not know, and changes nothing else", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db);
      setSyncState(db, "notes:fixture", { page: 9 });
      db.prepare(
        "INSERT INTO applied_migrations (key, description, applied_at, duration_ms) VALUES (?, ?, 1, 0)",
      ).run("2030-02-02-from-a-newer-build", "a newer build's migration");
      const { log, warn } = capturingLog();
      runDowngradeCompatCheck(db, { log });
      expect(warn).toEqual([
        "the database has 1 migration(s) this build does not know (2030-02-02-from-a-newer-build): " +
          "it was last opened by a newer build or a fork",
      ]);
      expect(cursorOf(db, "notes:fixture")).toEqual({
        cursor: '{"page":9}',
        cursor_compat_keys: "",
      });
      // The runner leaves the unknown key recorded for the build that knows it.
      runMigrations(db, { log });
      expect(appliedKeys(db)).toContain("2030-02-02-from-a-newer-build");
    } finally {
      db.close();
    }
  });

  test("the numbered check of a build before keyed migrations resets nothing while no keyed migration changes cursors", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db);
      setSyncState(db, "notes:fixture", { page: 1 });
      // That build's query, verbatim, against its head; it runs because the
      // database's user_version is above that head.
      const resetByPreKeyedBuild = (head: number) =>
        db
          .prepare<[number], { source_id: string }>(
            `SELECT source_id, MAX(minimum_gateway_version) AS minimum_gateway_version
             FROM sync_state WHERE minimum_gateway_version > ? GROUP BY source_id`,
          )
          .all(head)
          .map((row) => row.source_id);
      expect(userVersion(db)).toBeGreaterThan(LEGACY_SCHEMA_HEAD);
      expect(CURSOR_COMPAT_KEYS).toBe("");
      expect(resetByPreKeyedBuild(LEGACY_SCHEMA_HEAD)).toEqual([]);
      // The oldest release with the check.
      expect(resetByPreKeyedBuild(181)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("the downgrade check: cursors other builds wrote", () => {
  function keyedDb(): Db {
    const db = new Database(":memory:") as unknown as Db;
    runSchemaSetup(db);
    runMigrations(db);
    return db;
  }
  const write = (db: Db, source: string, minimum: number, keys: string) =>
    db
      .prepare(
        `INSERT INTO sync_state (source_id, cursor, minimum_gateway_version, cursor_compat_keys)
         VALUES (?, '{"page":5}', ?, ?)`,
      )
      .run(source, minimum, keys);
  const cursor = (db: Db, source: string) =>
    (
      db.prepare("SELECT cursor FROM sync_state WHERE source_id = ?").get(source) as {
        cursor: string;
      }
    ).cursor;
  const k1 = keyed("2030-01-01-first-format", () => {}, { invalidatesSourceCursors: true });
  const k2 = keyed("2030-01-02-second-format", () => {}, { invalidatesSourceCursors: true });

  test("resets a cursor whose stamp names a cursor change this build lacks, even when it has a later one", () => {
    const db = keyedDb();
    try {
      // main knows both; a release branch cherry-picked only the second.
      write(
        db,
        "main:wrote",
        KEYED_SCHEMA_VERSION,
        "2030-01-01-first-format,2030-01-02-second-format",
      );
      write(db, "branch:wrote", KEYED_SCHEMA_VERSION, "2030-01-02-second-format");
      const { log, warn } = capturingLog();
      runDowngradeCompatCheck(db, { log, keyed: [...KEYED_MIGRATIONS, k2] });
      expect(cursor(db, "main:wrote")).toBe("{}");
      expect(cursor(db, "branch:wrote")).toBe('{"page":5}');
      expect(warn.join("\n")).toContain("needs migration 2030-01-01-first-format");
    } finally {
      db.close();
    }
  });

  test("resets a cursor a numbered fork stamped past the numbered head", () => {
    const db = keyedDb();
    try {
      write(db, "fork:wrote", LEGACY_SCHEMA_HEAD + 1, "");
      write(db, "keyed:wrote", KEYED_SCHEMA_VERSION, "2030-01-01-first-format");
      write(db, "old:wrote", 178, "");
      runDowngradeCompatCheck(db, { log: capturingLog().log, keyed: [...KEYED_MIGRATIONS, k1] });
      expect(cursor(db, "fork:wrote")).toBe("{}");
      expect(cursor(db, "keyed:wrote")).toBe('{"page":5}');
      expect(cursor(db, "old:wrote")).toBe('{"page":5}');
    } finally {
      db.close();
    }
  });

  test("resets a cursor a build before keyed migrations rewrote under a keyed stamp", () => {
    const db = keyedDb();
    try {
      // That build stamps its own numbered value and leaves the keys column alone.
      write(db, "rewritten", 178, "2030-01-01-first-format");
      runDowngradeCompatCheck(db, { log: capturingLog().log, keyed: [...KEYED_MIGRATIONS, k1] });
      expect(cursor(db, "rewritten")).toBe("{}");
    } finally {
      db.close();
    }
  });
});

describe("a database newer than keyed mode", () => {
  test("is refused, and neither its version nor its cursors are touched", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db);
      setSyncState(db, "notes:fixture", { page: 2 });
      db.exec(`PRAGMA user_version = ${KEYED_SCHEMA_VERSION + 1}`);
      runDowngradeCompatCheck(db, { log: capturingLog().log });
      let refusal: unknown;
      try {
        runMigrations(db, { log: capturingLog().log });
      } catch (error) {
        refusal = error;
      }
      expect(startFailure(refusal)).toBe("newer");
      expect(userVersion(db)).toBe(KEYED_SCHEMA_VERSION + 1);
      expect((db.prepare("SELECT cursor FROM sync_state").get() as { cursor: string }).cursor).toBe(
        '{"page":2}',
      );
    } finally {
      db.close();
    }
  });
});

describe("progress for a slice of the numbered chain", () => {
  test("counts no keyed migration the slice never reaches", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      const events: MigrationProgress[] = [];
      runMigrations(db, {
        migrations: MIGRATIONS.filter((m) => m.version <= 10),
        keyed: [keyed("2030-01-01-unreached", () => {})],
        onProgress: (e) => events.push(e),
      });
      const total = MIGRATIONS.filter((m) => m.version <= 10).length;
      expect(events.at(-1)).toMatchObject({ phase: "committed", current: total, total });
    } finally {
      db.close();
    }
  });
});

describe("cursor stamps", () => {
  test("a write stamps both the numbered and the keyed compatibility values", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db);
      setSyncState(db, "notes:fixture", { page: 1 });
      expect(
        db.prepare("SELECT minimum_gateway_version, cursor_compat_keys FROM sync_state").get(),
      ).toEqual({
        minimum_gateway_version: CURSOR_COMPAT_SCHEMA_VERSION,
        cursor_compat_keys: CURSOR_COMPAT_KEYS,
      });
    } finally {
      db.close();
    }
  });

  test("a cursor-changing keyed migration makes every pre-keyed build reset", () => {
    const plain = keyed("2030-01-01-plain", () => {});
    const first = keyed("2030-01-02-first", () => {}, { invalidatesSourceCursors: true });
    const second = keyed("2030-01-03-second", () => {}, { invalidatesSourceCursors: true });
    expect(cursorChangingKeys([plain])).toBe("");
    // Every cursor-changing key, sorted: a branch can carry the second without the first.
    expect(cursorChangingKeys([second, plain, first, plain])).toBe(
      "2030-01-02-first,2030-01-03-second",
    );
    const numberedFlag = Math.max(
      ...MIGRATIONS.filter((m) => m.invalidatesSourceCursors).map((m) => m.version),
    );
    expect(cursorCompatSchemaVersion(MIGRATIONS, [plain])).toBe(numberedFlag);
    expect(cursorCompatSchemaVersion(MIGRATIONS, [plain, first])).toBe(KEYED_SCHEMA_VERSION);
  });
});

describe("the migration generation", () => {
  test("is the version of a numbered database and a digest of the applied keys of a keyed one", () => {
    const db = new Database(":memory:") as unknown as Db;
    try {
      runSchemaSetup(db);
      runMigrations(db, { migrations: MIGRATIONS.filter((m) => m.version <= 150) });
      expect(migrationGeneration(db)).toBe("150");
      runMigrations(db, { keyed: [] });
      const empty = migrationGeneration(db);
      expect(empty).toMatch(/^keyed:[0-9a-f]{16}$/);
      runMigrations(db, { keyed: [keyed("2030-01-02-b", () => {})] });
      const withB = migrationGeneration(db);
      expect(withB).not.toBe(empty);
      runMigrations(db, { keyed: [keyed("2030-01-01-a", () => {})] });
      const withAB = migrationGeneration(db);
      expect(withAB).not.toBe(withB);

      // The same set in another order is the same generation.
      const other = new Database(":memory:") as unknown as Db;
      try {
        runSchemaSetup(other);
        runMigrations(other, {
          migrations: [],
          keyed: [keyed("2030-01-01-a", () => {}), keyed("2030-01-02-b", () => {})],
        });
        expect(migrationGeneration(other)).toBe(withAB);
      } finally {
        other.close();
      }
    } finally {
      db.close();
    }
  });
});
