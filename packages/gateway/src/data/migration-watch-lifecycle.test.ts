// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { migrateWatchLifecycle } from "./migration-watch-lifecycle.js";
import { recordWatchLifecycle } from "../mcp/events/lifecycle.js";
import { keeperEventsAfter } from "../mcp/events/store.js";

describe("watch lifecycle migration", () => {
  it("preserves log positions and outbox references while allowing pre-compilation receipts", () => {
    const db = new Database(":memory:");
    try {
      db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE access_grants (id TEXT PRIMARY KEY);
        CREATE TABLE subscriptions (id TEXT PRIMARY KEY, host_issuer TEXT, host_person TEXT, host_agent TEXT);
        CREATE TABLE subscription_firings (id TEXT PRIMARY KEY, status TEXT);
        CREATE TABLE mcp_events (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          access_grant_id TEXT NOT NULL REFERENCES access_grants(id), event_name TEXT NOT NULL,
          event_id TEXT NOT NULL UNIQUE, subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
          firing_id TEXT NOT NULL UNIQUE REFERENCES subscription_firings(id), watch_id TEXT NOT NULL,
          data_json TEXT NOT NULL, occurred_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
        CREATE TABLE mcp_event_deliveries (id TEXT PRIMARY KEY, event_sequence INTEGER REFERENCES mcp_events(sequence));
        INSERT INTO access_grants VALUES ('grant-a'), ('grant-other');
        INSERT INTO subscriptions VALUES ('anchor', NULL, NULL, NULL);
        INSERT INTO subscription_firings VALUES ('firing-a', 'delivered');
        INSERT INTO mcp_events VALUES (7, 'grant-a', 'omnesis.watch.fired', 'event-a', 'anchor', 'firing-a', 'watch-a', '{}', 100, 100);
        INSERT INTO mcp_event_deliveries VALUES ('delivery-a', 7);
      `);
      migrateWatchLifecycle(db);
      migrateWatchLifecycle(db);
      recordWatchLifecycle(db, {
        grantId: "grant-a",
        agent: null,
        watchId: "watch-new",
        state: "compiling",
        label: "Planning",
        now: 200,
      });
      recordWatchLifecycle(db, {
        grantId: "grant-other",
        agent: null,
        watchId: "watch-other",
        state: "compiling",
        label: "Other",
        now: 200,
      });
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.prepare("SELECT event_sequence FROM mcp_event_deliveries").get()).toEqual({
        event_sequence: 7,
      });
      expect(
        keeperEventsAfter(db, {
          grantId: "grant-a",
          agent: null,
          watchId: null,
          after: 0,
          limit: 10,
        }),
      ).toHaveLength(1);
      const all = keeperEventsAfter(db, {
        grantId: "grant-a",
        agent: null,
        watchId: null,
        after: 0,
        limit: 10,
        includeLifecycle: true,
      });
      expect(all.map((row) => row.watchId)).toEqual(["watch-a", "watch-new"]);
      expect(all[1]?.sequence).toBeGreaterThan(7);
      expect(all[1]?.firingId).toBeNull();
    } finally {
      db.close();
    }
  });
});

describe("event sequence retention across the lifecycle migration", () => {
  it.each([false, true])(
    "preserves the issued cursor high-watermark when all rows are pruned: %s",
    (allPruned) => {
      const db = new Database(":memory:");
      try {
        db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE access_grants (id TEXT PRIMARY KEY);
        CREATE TABLE subscriptions (id TEXT PRIMARY KEY, host_issuer TEXT, host_person TEXT, host_agent TEXT);
        CREATE TABLE subscription_firings (id TEXT PRIMARY KEY, status TEXT);
        CREATE TABLE mcp_events (
          sequence INTEGER PRIMARY KEY AUTOINCREMENT,
          access_grant_id TEXT NOT NULL REFERENCES access_grants(id), event_name TEXT NOT NULL,
          event_id TEXT NOT NULL UNIQUE, subscription_id TEXT NOT NULL REFERENCES subscriptions(id),
          firing_id TEXT NOT NULL UNIQUE REFERENCES subscription_firings(id), watch_id TEXT NOT NULL,
          data_json TEXT NOT NULL, occurred_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
        CREATE TABLE mcp_event_deliveries (id TEXT PRIMARY KEY, event_sequence INTEGER REFERENCES mcp_events(sequence));
        INSERT INTO access_grants VALUES ('grant-a');
        INSERT INTO subscriptions VALUES ('anchor', NULL, NULL, NULL);
        INSERT INTO subscription_firings VALUES ('firing-retained', 'delivered'), ('firing-pruned', 'delivered');
        INSERT INTO mcp_events VALUES (7, 'grant-a', 'omnesis.watch.fired', 'event-retained', 'anchor', 'firing-retained', 'watch-a', '{}', 100, 100);
        INSERT INTO mcp_event_deliveries VALUES ('delivery-retained', 7);
        INSERT INTO mcp_events VALUES (1000, 'grant-a', 'omnesis.watch.fired', 'event-pruned', 'anchor', 'firing-pruned', 'watch-a', '{}', 101, 101);
        DELETE FROM mcp_events WHERE sequence = 1000;
      `);
        if (allPruned) db.exec("DELETE FROM mcp_event_deliveries; DELETE FROM mcp_events");
        expect(
          db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'mcp_events'").get(),
        ).toEqual({ seq: 1000 });
        migrateWatchLifecycle(db);
        migrateWatchLifecycle(db);
        recordWatchLifecycle(db, {
          grantId: "grant-a",
          agent: null,
          watchId: "watch-new",
          state: "compiling",
          label: "Planning",
          now: 200,
        });
        const events = keeperEventsAfter(db, {
          grantId: "grant-a",
          agent: null,
          watchId: null,
          after: 1000,
          limit: 10,
          includeLifecycle: true,
        });
        expect(events).toHaveLength(1);
        expect(events[0]?.sequence).toBeGreaterThan(1000);
        expect(events[0]?.watchId).toBe("watch-new");
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        expect(db.prepare("SELECT event_sequence FROM mcp_event_deliveries").all()).toEqual(
          allPruned ? [] : [{ event_sequence: 7 }],
        );
      } finally {
        db.close();
      }
    },
  );
});

describe("compile estimates outlive event replay retention", () => {
  it("retains the forecast after pruning the event log and reopening the database", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { runSchemaSetup } = await import("./schema.js");
    const { watchFiringEstimate } = await import("../mcp/events/lifecycle.js");
    const directory = mkdtempSync(join(tmpdir(), "omnesis-watch-estimate-"));
    let db = new Database(join(directory, "forecast.db"));
    try {
      runSchemaSetup(db);
      db.prepare(
        "INSERT INTO access_principals (id, name, kind, created_at, updated_at) VALUES ('principal-a', 'Fictional assistant', 'interactive', 0, 0)",
      ).run();
      db.prepare(
        "INSERT INTO access_grants (id, principal_id, name, created_at, updated_at) VALUES ('grant-a', 'principal-a', 'Fictional connection', 0, 0)",
      ).run();
      recordWatchLifecycle(db, {
        grantId: "grant-a",
        agent: null,
        watchId: "watch-a",
        state: "compiling",
        label: "Planning",
        firingEstimate: { perDay: 24, basis: "firings", samples: [{ seq: 12 }] },
        now: 100,
      });
      db.exec("DELETE FROM mcp_events");
      db.close();
      db = new Database(join(directory, "forecast.db"));
      expect(watchFiringEstimate(db, "watch-a")).toEqual({
        perDay: 24,
        basis: "firings",
        samples: [{ seq: 12 }],
      });
    } finally {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
