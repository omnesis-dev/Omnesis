// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Hono } from "hono";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { mountLabRoutes } from "../http/routes/lab.js";
import { HttpError, errorResponse } from "../http/errors.js";
import { KEYED_MIGRATIONS, MIGRATIONS, runMigrations } from "../data/migrations.js";
import { runSchemaSetup } from "../data/schema.js";
import {
  addRecordingsLabFeature,
  createLabTable,
  initializeLabFlags,
  labFlags,
  labOptIns,
  setLabFlag,
} from "./store.js";
import { LabService } from "./service.js";
import type { AppEnv } from "../http/routes/types.js";

let db: Database.Database;
beforeEach(() => {
  db = new Database(":memory:");
  createLabTable(db);
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  vi.stubEnv("OMNESIS_SYNTHETIC", "0");
});
afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});

describe("Omnesis Lab opt-ins", () => {
  test("experimental mode alone enables no feature", () => {
    expect(labFlags(db)).toEqual({
      brain: false,
      tasks: false,
      watches: false,
      recordings: false,
      realtimeCalling: false,
      signInAnywhere: false,
      imageUnderstanding: false,
    });
  });
  test("feature choices persist independently; restart initialization preserves explicit opt-outs", () => {
    initializeLabFlags(db, {
      brain: true,
      tasks: true,
      watches: true,
      recordings: true,
      realtimeCalling: false,
      signInAnywhere: false,
      imageUnderstanding: false,
    });
    setLabFlag(db, "tasks", false);
    setLabFlag(db, "recordings", false);
    initializeLabFlags(db, {
      brain: false,
      tasks: true,
      watches: false,
      recordings: true,
      realtimeCalling: false,
      signInAnywhere: false,
      imageUnderstanding: false,
    });
    expect(labFlags(db)).toEqual({
      brain: true,
      tasks: false,
      watches: true,
      recordings: false,
      realtimeCalling: false,
      signInAnywhere: false,
      imageUnderstanding: false,
    });
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
    vi.stubEnv("OMNESIS_SYNTHETIC", "1");
    expect(labFlags(db)).toEqual({
      brain: false,
      tasks: false,
      watches: false,
      recordings: false,
      realtimeCalling: false,
      signInAnywhere: false,
      imageUnderstanding: false,
    });
    expect(labOptIns(db)).toEqual({
      brain: true,
      tasks: false,
      watches: true,
      recordings: false,
      realtimeCalling: false,
      signInAnywhere: false,
      imageUnderstanding: false,
    });
  });
  test.each([false, true])(
    "upgrade admits Recordings, on where one was recorded: %s",
    (recorded) => {
      db.exec("DROP TABLE lab_features");
      db.exec(`CREATE TABLE lab_features (
      id TEXT PRIMARY KEY CHECK (id IN ('brain', 'tasks', 'watches')),
      enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
    )`);
      db.exec("INSERT INTO lab_features VALUES ('tasks', 1), ('watches', 0)");
      db.exec("CREATE TABLE recording_sessions (id TEXT)");
      if (recorded) db.exec("INSERT INTO recording_sessions VALUES ('earlier-session')");
      const migration = MIGRATIONS.find((m) => m.version === 221)!;
      migration.up(db);
      migration.up(db);
      expect(labOptIns(db)).toEqual({
        brain: false,
        tasks: true,
        watches: false,
        recordings: recorded,
        realtimeCalling: false,
        signInAnywhere: false,
        imageUnderstanding: false,
      });
      setLabFlag(db, "recordings", !recorded);
      expect(labOptIns(db).recordings).toBe(!recorded);
    },
  );
  test("an upgrade keeps an explicit Recordings opt-out", () => {
    db.exec("CREATE TABLE recording_sessions (id TEXT)");
    db.exec("INSERT INTO recording_sessions VALUES ('earlier-session')");
    setLabFlag(db, "recordings", false);
    addRecordingsLabFeature(db);
    expect(labOptIns(db).recordings).toBe(false);
  });
  test("calling requires its own saved choice and survives environment changes", () => {
    initializeLabFlags(db, { brain: true, tasks: true, watches: true });
    expect(labFlags(db).realtimeCalling).toBe(false);
    setLabFlag(db, "realtimeCalling", true);
    expect(labFlags(db).realtimeCalling).toBe(true);
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
    expect(labFlags(db).realtimeCalling).toBe(false);
    expect(labOptIns(db).realtimeCalling).toBe(true);
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    expect(labFlags(db).realtimeCalling).toBe(true);
    setLabFlag(db, "realtimeCalling", false);
    expect(labFlags(db).realtimeCalling).toBe(false);
  });
  test("upgrade widens the feature contract without opting callers in or losing choices", () => {
    db.exec(`DROP TABLE lab_features;
      CREATE TABLE lab_features (
        id TEXT PRIMARY KEY CHECK (id IN ('brain', 'tasks', 'watches', 'recordings')),
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
      ); INSERT INTO lab_features VALUES ('brain', 1), ('tasks', 0), ('watches', 1), ('recordings', 1);`);
    const migration = KEYED_MIGRATIONS.find((m) => m.key === "2026-12-02-realtime-calling-lab")!;
    migration.up(db);
    expect(labOptIns(db)).toEqual({
      brain: true,
      tasks: false,
      watches: true,
      recordings: true,
      realtimeCalling: false,
      signInAnywhere: false,
      imageUnderstanding: false,
    });
    setLabFlag(db, "realtimeCalling", true);
    migration.up(db);
    expect(labOptIns(db)).toEqual({
      brain: true,
      tasks: false,
      watches: true,
      recordings: true,
      realtimeCalling: true,
      signInAnywhere: false,
      imageUnderstanding: false,
    });
  });
  test("upgrade admits sign-in from any device, off, and keeps the other choices", () => {
    db.exec(`DROP TABLE lab_features;
      CREATE TABLE lab_features (
        id TEXT PRIMARY KEY CHECK (id IN ('brain', 'tasks', 'watches', 'recordings', 'realtimeCalling')),
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
      ); INSERT INTO lab_features VALUES ('tasks', 1), ('watches', 0);`);
    const migration = KEYED_MIGRATIONS.find((m) => m.key === "2026-12-26-sign-in-anywhere-lab")!;
    migration.up(db);
    expect(labOptIns(db)).toMatchObject({ tasks: true, watches: false, signInAnywhere: false });
    setLabFlag(db, "signInAnywhere", true);
    migration.up(db);
    expect(labOptIns(db)).toMatchObject({ tasks: true, watches: false, signInAnywhere: true });
  });
  test("upgrade admits Image Understanding, off, and keeps the other choices", () => {
    db.exec(`DROP TABLE lab_features;
      CREATE TABLE lab_features (
        id TEXT PRIMARY KEY CHECK (id IN ('brain', 'tasks', 'watches', 'recordings', 'realtimeCalling', 'signInAnywhere')),
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
      ); INSERT INTO lab_features VALUES ('tasks', 1), ('signInAnywhere', 1);`);
    const migration = KEYED_MIGRATIONS.find((m) => m.key === "2026-12-28-image-understanding-lab")!;
    migration.up(db);
    expect(labOptIns(db)).toMatchObject({
      tasks: true,
      signInAnywhere: true,
      imageUnderstanding: false,
    });
    setLabFlag(db, "imageUnderstanding", true);
    migration.up(db);
    expect(labOptIns(db).imageUnderstanding).toBe(true);
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
    expect(labFlags(db).imageUnderstanding).toBe(false);
  });
  test("calling migration preserves columns, other feature IDs, indexes and triggers from another migration", () => {
    db.exec(`DROP TABLE lab_features;
      CREATE TABLE lab_features (
        id TEXT PRIMARY KEY CHECK (id IN ('brain', 'tasks', 'watches', 'recordings', 'futureFeature')),
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        "future note" TEXT NOT NULL DEFAULT 'retained' CHECK (length("future note") > 0),
        derived TEXT GENERATED ALWAYS AS (id || ':' || "future note") STORED
      );
      CREATE INDEX lab_future_note ON lab_features ("future note");
      CREATE TABLE lab_update_audit (id TEXT);
      CREATE TRIGGER lab_future_update AFTER UPDATE ON lab_features
        BEGIN INSERT INTO lab_update_audit VALUES (NEW.id); END;
      INSERT INTO lab_features (id, enabled, "future note")
        VALUES ('tasks', 0, 'keep this value'), ('futureFeature', 1, 'another value');`);
    const migration = KEYED_MIGRATIONS.find((m) => m.key === "2026-12-02-realtime-calling-lab")!;
    migration.up(db);
    migration.up(db);
    expect(db.prepare("SELECT * FROM lab_features ORDER BY id").all()).toEqual([
      {
        id: "futureFeature",
        enabled: 1,
        "future note": "another value",
        derived: "futureFeature:another value",
      },
      {
        id: "tasks",
        enabled: 0,
        "future note": "keep this value",
        derived: "tasks:keep this value",
      },
    ]);
    expect(db.prepare("SELECT id FROM lab_update_audit").all()).toEqual([]);
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE name IN ('lab_future_note', 'lab_future_update') ORDER BY name",
        )
        .all(),
    ).toEqual([{ name: "lab_future_note" }, { name: "lab_future_update" }]);
    setLabFlag(db, "realtimeCalling", true);
    expect(
      db.prepare("SELECT enabled, derived FROM lab_features WHERE id = 'realtimeCalling'").get(),
    ).toEqual({ enabled: 1, derived: "realtimeCalling:retained" });
    setLabFlag(db, "tasks", true);
    expect(db.prepare("SELECT id FROM lab_update_audit").all()).toEqual([{ id: "tasks" }]);
    expect(() =>
      db.prepare('UPDATE lab_features SET "future note" = ? WHERE id = ?').run("", "tasks"),
    ).toThrow();
  });
  test.each([false, true])(
    "source filters migration admits the opt-in, on only where a filter is saved: %s",
    (saved) => {
      const full = new Database(":memory:");
      try {
        runSchemaSetup(full);
        runMigrations(full);
        full.exec(`DROP TABLE lab_features;
          CREATE TABLE lab_features (
            id TEXT PRIMARY KEY CHECK (id IN ('brain', 'tasks', 'watches', 'recordings', 'realtimeCalling')),
            enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
          );
          INSERT INTO lab_features (id, enabled) VALUES ('watches', 1);`);
        if (saved)
          full
            .prepare(
              `INSERT INTO access_scope_policy_sources (owner_kind, owner_id, capability, source_id)
               VALUES ('level', 'level-1', 'answer', 'ledger:north')`,
            )
            .run();
        const migration = KEYED_MIGRATIONS.find((m) => m.key === "2026-12-08-source-filters-lab")!;
        migration.up(full);
        migration.up(full);
        expect(labOptIns(full).watches).toBe(true);
        expect(labOptIns(full)).not.toHaveProperty("sourceFilters");
        expect(
          Boolean(
            full.prepare("SELECT 1 FROM lab_features WHERE id='sourceFilters' AND enabled=1").get(),
          ),
        ).toBe(saved);
      } finally {
        full.close();
      }
    },
  );
  test.each([0, 1])("ignores an old source filters Lab choice (%i)", (enabled) => {
    db.prepare("INSERT OR REPLACE INTO lab_features VALUES ('sourceFilters', ?)").run(enabled);
    expect(labFlags(db)).not.toHaveProperty("sourceFilters");
    expect(labOptIns(db)).not.toHaveProperty("sourceFilters");
  });
  test.each([false, true])("upgrade recognizes task history: %s", (history) => {
    db.exec("CREATE TABLE open_loops (id TEXT); CREATE TABLE open_loop_ledger (id TEXT)");
    if (history) db.exec("INSERT INTO open_loop_ledger VALUES ('deleted-task-history')");
    MIGRATIONS.find((m) => m.version === 215)!.up(db);
    expect(labOptIns(db).tasks).toBe(history);
    setLabFlag(db, "tasks", false);
    MIGRATIONS.find((m) => m.version === 215)!.up(db);
    expect(labOptIns(db).tasks).toBe(false);
  });
  test("service updates exactly one flag and returns shared descriptions and artwork", async () => {
    const service = new LabService(db, {
      setLabFlag: async (id, enabled) => setLabFlag(db, id, enabled),
    });
    const state = await service.set("tasks", true);
    expect(state.features.map((f) => [f.id, f.enabled])).toEqual([
      ["brain", false],
      ["tasks", true],
      ["watches", false],
      ["recordings", false],
      ["realtimeCalling", false],
      ["signInAnywhere", false],
      ["imageUnderstanding", false],
    ]);
    for (const feature of state.features) {
      expect(feature.description.length).toBeGreaterThan(30);
      expect(feature.iconSvg).toContain("<svg");
    }
  });
});

function appFor(admin = true) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("auth", {
      authMethod: "bearer",
      deviceId: null,
      tokenId: null,
      scopes: [admin ? SCOPE_ADMIN : SCOPE_READ],
    });
    await next();
  });
  app.onError((error, c) =>
    error instanceof HttpError ? errorResponse(c, error) : c.json({ error: error.message }, 500),
  );
  mountLabRoutes(
    app,
    new LabService(db, { setLabFlag: async (id, enabled) => setLabFlag(db, id, enabled) }),
  );
  return app;
}

describe("Lab HTTP boundary", () => {
  test("only administrators can read or change experiments", async () => {
    expect((await appFor(false).request("/admin/lab")).status).toBe(403);
    expect(
      (
        await appFor(false).request("/admin/lab/tasks", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: '{"enabled":true}',
        })
      ).status,
    ).toBe(403);
    expect(labOptIns(db).tasks).toBe(false);
  });
  test.each([
    ["realtimeCalling", "Real-time calling"],
    ["signInAnywhere", "Sign in from any device"],
  ])("%s can be independently enabled and disabled through the Lab API", async (id, name) => {
    const app = appFor();
    for (const enabled of [true, false]) {
      const response = await app.request(`/admin/lab/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      expect(response.status).toBe(200);
      const snapshot = await response.json();
      expect(snapshot.features.find((feature: { id: string }) => feature.id === id)).toMatchObject({
        name,
        enabled,
      });
      expect(labFlags(db)).toEqual({
        brain: false,
        tasks: false,
        watches: false,
        recordings: false,
        realtimeCalling: false,
        signInAnywhere: false,
        imageUnderstanding: false,
        [id]: enabled,
      });
    }
  });
  test("strict validation rejects malformed writes and unknown features", async () => {
    const app = appFor();
    for (const body of [{ enabled: "yes" }, { enabled: true, extra: 1 }, {}])
      expect(
        (
          await app.request("/admin/lab/tasks", {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          })
        ).status,
      ).toBe(400);
    expect(
      (
        await app.request("/admin/lab/unknown", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: '{"enabled":true}',
        })
      ).status,
    ).toBe(404);
    const response = await app.request("/admin/lab/tasks", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: '{"enabled":true}',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(labFlags(db)).toEqual({
      brain: false,
      tasks: true,
      watches: false,
      recordings: false,
      realtimeCalling: false,
      signInAnywhere: false,
      imageUnderstanding: false,
    });
  });
  test("experimental env gates the complete surface, including previously saved choices", async () => {
    setLabFlag(db, "tasks", true);
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
    for (const method of ["GET", "PUT"])
      expect(
        (await appFor().request(method === "GET" ? "/admin/lab" : "/admin/lab/tasks", { method }))
          .status,
      ).toBe(404);
  });
});
