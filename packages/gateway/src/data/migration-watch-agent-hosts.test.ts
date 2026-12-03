// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";
import { addWatchAgentHostColumns } from "./migration-watch-agent-hosts.js";
import { runSchemaSetup } from "./schema.js";

let db: Database.Database;

function columns(table: string): string[] {
  return db
    .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .map((row) => row.name);
}

beforeEach(() => {
  db = new Database(":memory:");
});
afterEach(() => db.close());

describe("watches kept by agent host agents", () => {
  it("is a keyed migration that never invalidates source cursors", () => {
    expect(KEYED_MIGRATIONS.find((entry) => entry.key === "2026-12-02-watch-agent-hosts")).toEqual(
      expect.objectContaining({ invalidatesSourceCursors: false, up: addWatchAgentHostColumns }),
    );
  });

  it("adds the keeper columns and the hook marker to tables made before them, keeping their rows", () => {
    db.exec(`
      CREATE TABLE subscriptions (id TEXT PRIMARY KEY);
      CREATE TABLE mcp_event_subscriptions (
        id TEXT PRIMARY KEY, access_grant_id TEXT NOT NULL, terminated_at INTEGER
      );
      INSERT INTO subscriptions (id) VALUES ('sub-1');
      INSERT INTO mcp_event_subscriptions (id, access_grant_id) VALUES ('ep-1', 'grant-a');
    `);

    addWatchAgentHostColumns(db);
    addWatchAgentHostColumns(db);

    expect(columns("subscriptions")).toEqual(
      expect.arrayContaining(["host_issuer", "host_person", "host_agent"]),
    );
    expect(columns("mcp_event_subscriptions")).toEqual(
      expect.arrayContaining(["host_issuer", "host_person", "host_agent", "registered_by"]),
    );
    // An existing webhook is one an app registered, kept by no agent.
    expect(db.prepare("SELECT * FROM mcp_event_subscriptions").get()).toMatchObject({
      id: "ep-1",
      registered_by: "client",
      host_agent: null,
    });
    expect(() =>
      db
        .prepare(
          "INSERT INTO mcp_event_subscriptions (id, access_grant_id, registered_by) VALUES ('ep-2', 'grant-a', 'someone')",
        )
        .run(),
    ).toThrow(/CHECK/);
  });

  it("allows one live hook per connection", () => {
    runSchemaSetup(db);
    db.pragma("foreign_keys = OFF");
    const insert = db.prepare(
      `INSERT INTO mcp_event_subscriptions (
         id, access_grant_id, principal_id, credential_id, registered_by, event_name,
         arguments_json, url, secret, dialect, start_sequence, verified_at, active,
         created_at, updated_at, terminated_at
       ) VALUES (?, 'grant-a', 'principal-a', 'owner', 'owner', 'omnesis.watch.fired', '{}',
                 'https://agents.example.com/omnesis', 'whsec_fictional', 'mcp', 0, 1, 1, 1, 1, ?)`,
    );
    insert.run("hook-old", 5);
    insert.run("hook-1", null);
    expect(() => insert.run("hook-2", null)).toThrow(/UNIQUE/);
  });

  it("skips tables that are not there yet", () => {
    expect(() => addWatchAgentHostColumns(db)).not.toThrow();
    expect(columns("mcp_event_subscriptions")).toEqual([]);
  });
});
