// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The move from numbered to keyed migrations, end to end, on a real gateway.
 *
 * A gateway syncs a synthetic universe, then stops. Its database is put back
 * into the state a build from before keyed migrations leaves — the whole
 * numbered chain, `user_version` at the numbered head, no
 * `applied_migrations` table and no cursor stamp column — and the gateway
 * starts again on this build. The suite proves that:
 *
 * - the gateway switches to keyed migrations once, runs every keyed migration
 *   and replays no numbered one, and reports the change on `/health` and
 *   `/admin/compat`;
 * - every document, cursor and search result survives, sources keep syncing
 *   from where they were, and cursor writes are stamped;
 * - a restart afterwards applies nothing;
 * - a database a newer build or a fork left — migrations this build does not
 *   know, and a cursor written after one that changed cursors — opens with
 *   exactly that source reset and everything else untouched;
 * - a numbered database a fork took past the numbered head switches too,
 *   keeping that fork's migrations.
 */

import "./synth-env.js";
import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  KEYED_MIGRATIONS,
  KEYED_SCHEMA_VERSION,
  LEGACY_SCHEMA_HEAD,
} from "@omnesis/gateway/src/data/migrations.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

// A test here boots a gateway in its body, and that boot may take the whole
// shared boot budget; the fixed part covers the rest of the test's work.
vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 30_000 });

interface Health {
  compat: { schema: number; schemaHead: string | null };
}
interface Compat {
  stores: {
    mainDb: {
      policy: string;
      version: number;
      migrations: { numberedHead: number; head: string | null; count: number };
    };
  };
}
interface SearchAnswer {
  results: Array<{ documentId: string }>;
}

type Row = Record<string, unknown>;

describe.each(["1", "0"])("Keyed migration upgrades (search workers: %s)", (searchWorkers) => {
  let harness: SyntheticE2EHarness;
  let documentsBefore: Row[];
  let cursorsBefore: Row[];
  let epochsBefore: Row[];
  let numberedBefore: Row[];
  let searchBefore: string[];
  let probeWord: string;

  const read = <T>(fn: (db: Database.Database) => T): T => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const write = (fn: (db: Database.Database) => void): void => {
    const db = new Database(harness.getDbPath());
    try {
      fn(db);
    } finally {
      db.close();
    }
  };
  const documents = () =>
    read(
      (db) =>
        db.prepare("SELECT id, source_id, content_hash FROM documents ORDER BY id").all() as Row[],
    );
  const cursors = () =>
    read(
      (db) =>
        db
          .prepare("SELECT source_id, device_id, cursor FROM sync_state ORDER BY 1, 2")
          .all() as Row[],
    );
  const appliedKeys = () =>
    read((db) =>
      db
        .prepare<[], { key: string }>("SELECT key FROM applied_migrations ORDER BY rowid")
        .all()
        .map((row) => row.key),
    );
  const epochs = () =>
    read((db) => db.prepare("SELECT * FROM source_wipe_epoch ORDER BY 1, 2").all() as Row[]);
  const userVersion = () => read((db) => db.pragma("user_version", { simple: true }) as number);
  const search = async (text: string) => {
    await harness.refreshSearchSnapshot();
    return (
      await harness.gatewayJson<SearchAnswer>("/search", {
        method: "POST",
        body: JSON.stringify({ text, limit: 50 }),
      })
    ).results
      .map((r) => r.documentId)
      .sort();
  };
  const gatewayLog = () => readFileSync(harness.getGatewayLogPath(), "utf8");

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({
      gatewayMode: "stable",
      universe: "e2e-minimal",
      extraGatewayEnv: { OMNESIS_SEARCH_WORKER_CONCURRENCY: searchWorkers },
    });
    await harness.start();
    await harness.syncAllSources();
    documentsBefore = documents();
    expect(documentsBefore.length).toBeGreaterThan(0);
    cursorsBefore = cursors();
    expect(cursorsBefore.some((row) => row.cursor !== "{}")).toBe(true);
    epochsBefore = epochs();
    // A word from a stored document, so search has something to find.
    probeWord = read(
      (db) =>
        (db.prepare("SELECT title FROM documents ORDER BY id LIMIT 1").get() as { title: string })
          .title,
    )
      .split(/\W+/)
      .find((word) => word.length >= 4)!;
    expect(probeWord).toBeTruthy();
    // Sync returns before the indexer has caught up, so wait for every document to be
    // indexed before recording the baseline the restarts are compared against.
    await vi.waitFor(
      async () => {
        const stats = await harness.gatewayJson<{
          totalIndexed?: number;
        }>("/index/stats");
        expect(stats.totalIndexed ?? 0).toBeGreaterThanOrEqual(documentsBefore.length);
      },
      { timeout: 90_000, interval: 250 },
    );
    searchBefore = await search(probeWord);
    expect(searchBefore.length).toBeGreaterThan(0);

    // Back to what a build from before keyed migrations leaves behind.
    await harness.restartGateway(() => {
      write((db) => {
        db.exec("DROP TABLE applied_migrations");
        db.exec("ALTER TABLE sync_state DROP COLUMN cursor_compat_keys");
        db.exec(`PRAGMA user_version = ${LEGACY_SCHEMA_HEAD}`);
      });
      numberedBefore = read(
        (db) =>
          db
            .prepare("SELECT version, description, run_at FROM schema_migrations ORDER BY 1")
            .all() as Row[],
      );
    });
  }, 300_000);

  afterAll(async () => {
    await harness?.destroy();
  });

  test("switches once, runs every keyed migration and replays no numbered one", async () => {
    expect(userVersion()).toBe(KEYED_SCHEMA_VERSION);
    expect(appliedKeys()).toEqual(KEYED_MIGRATIONS.map((m) => m.key));
    expect(
      read(
        (db) =>
          db
            .prepare("SELECT version, description, run_at FROM schema_migrations ORDER BY 1")
            .all() as Row[],
      ),
    ).toEqual(numberedBefore);
    expect(
      read((db) =>
        db
          .prepare<[], { name: string }>("SELECT name FROM pragma_table_info('sync_state')")
          .all()
          .map((c) => c.name),
      ),
    ).toContain("cursor_compat_keys");
  });

  test("reports keyed migrations on /health and /admin/compat", async () => {
    const health = await harness.gatewayJson<Health>("/health");
    expect(health.compat).toMatchObject({
      schema: KEYED_SCHEMA_VERSION,
      schemaHead: KEYED_MIGRATIONS.at(-1)!.key,
    });
    const compat = await harness.gatewayJson<Compat>("/admin/compat");
    expect(compat.stores.mainDb).toEqual({
      policy: "keyed-migrations",
      version: KEYED_SCHEMA_VERSION,
      migrations: {
        numberedHead: LEGACY_SCHEMA_HEAD,
        head: KEYED_MIGRATIONS.at(-1)!.key,
        count: KEYED_MIGRATIONS.length,
      },
    });
  });

  test("keeps every document, cursor and search result, and no source was reset", async () => {
    expect(documents()).toEqual(documentsBefore);
    expect(cursors()).toEqual(cursorsBefore);
    expect(epochs()).toEqual(epochsBefore);
    expect(await search(probeWord)).toEqual(searchBefore);
  });

  test("sources keep syncing from their cursors, and cursor writes are stamped", async () => {
    await harness.syncAllSources();
    expect(documents()).toEqual(documentsBefore);
    const stamps = read((db) =>
      db.prepare("SELECT DISTINCT cursor_compat_keys FROM sync_state WHERE cursor != '{}'").all(),
    );
    expect(stamps).toEqual([{ cursor_compat_keys: "" }]);
  });

  test("a restart applies nothing", async () => {
    const applied = read((db) => db.prepare("SELECT * FROM applied_migrations ORDER BY key").all());
    await harness.restartGateway();
    expect(read((db) => db.prepare("SELECT * FROM applied_migrations ORDER BY key").all())).toEqual(
      applied,
    );
    expect(userVersion()).toBe(KEYED_SCHEMA_VERSION);
    expect(documents()).toEqual(documentsBefore);
  });

  test("a database a newer build left resets only the source whose cursor needs a migration this build lacks", async () => {
    const [stamped, ...others] = [...new Set(cursorsBefore.map((row) => String(row.source_id)))];
    expect(stamped).toBeTruthy();
    const otherCursors = () => cursors().filter((row) => row.source_id !== stamped);
    const othersBefore = otherCursors();
    const epochOf = (source: string) =>
      epochs()
        .filter((row) => row.source_id === source)
        .map((row) => ({ device_id: row.device_id, epoch: row.epoch }));
    const stampedEpochsBefore = epochOf(stamped!);
    const otherEpochsBefore = epochs().filter((row) => row.source_id !== stamped);
    await harness.restartGateway(() => {
      write((db) => {
        db.prepare(
          "INSERT INTO applied_migrations (key, description, applied_at, duration_ms) VALUES (?, ?, ?, 0)",
        ).run("2099-01-01-newer-cursor-format", "a newer build's cursor change", Date.now());
        db.prepare("UPDATE sync_state SET cursor_compat_keys = ? WHERE source_id = ?").run(
          "2099-01-01-newer-cursor-format",
          stamped,
        );
      });
    });
    const reset = cursors().filter((row) => row.source_id === stamped);
    expect(reset.every((row) => row.cursor === "{}")).toBe(true);
    // Every epoch row of the reset source advanced by one; no other source's moved.
    expect(epochOf(stamped!)).toEqual(
      stampedEpochsBefore.length > 0
        ? stampedEpochsBefore.map((row) => ({ ...row, epoch: Number(row.epoch) + 1 }))
        : [{ device_id: "", epoch: 1 }],
    );
    expect(epochs().filter((row) => row.source_id !== stamped)).toEqual(otherEpochsBefore);
    expect(otherCursors()).toEqual(othersBefore);
    expect(others.length + 1).toBe(new Set(cursorsBefore.map((r) => r.source_id)).size);
    expect(appliedKeys()).toContain("2099-01-01-newer-cursor-format");
    const log = gatewayLog();
    expect(log).toContain("2099-01-01-newer-cursor-format");
    expect(log).toContain("it was last opened by a newer build or a fork");

    // The reset source syncs again from the start, and its documents are kept.
    await harness.syncAllSources();
    expect(documents()).toEqual(documentsBefore);
    expect(cursors().find((row) => row.source_id === stamped)?.cursor).not.toBe("{}");
  });

  test("a numbered database a fork took past the numbered head switches and keeps the fork's migrations", async () => {
    await harness.restartGateway(() => {
      write((db) => {
        db.exec("DROP TABLE applied_migrations");
        db.exec("CREATE TABLE fork_notes (id INTEGER PRIMARY KEY, body TEXT)");
        db.exec("INSERT INTO fork_notes (body) VALUES ('kept')");
        db.prepare(
          "INSERT INTO schema_migrations (version, description, run_at, duration_ms) VALUES (?, ?, 0, 0)",
        ).run(LEGACY_SCHEMA_HEAD + 1, "a fork's notes table");
        db.exec(`PRAGMA user_version = ${LEGACY_SCHEMA_HEAD + 1}`);
      });
    });
    expect(userVersion()).toBe(KEYED_SCHEMA_VERSION);
    expect(appliedKeys()).toEqual(KEYED_MIGRATIONS.map((m) => m.key));
    expect(read((db) => db.prepare("SELECT body FROM fork_notes").all())).toEqual([
      { body: "kept" },
    ]);
    expect(documents()).toEqual(documentsBefore);
    expect(gatewayLog()).toContain(`${LEGACY_SCHEMA_HEAD + 1} (a fork's notes table)`);
    expect(await search(probeWord)).toEqual(searchBefore);
  });
});
