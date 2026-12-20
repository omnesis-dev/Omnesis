// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";
import { addAnswerAgentAppApprovalsColumn } from "./migration-agent-app-approvals.js";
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

describe("approvals in the agent's app on access rules", () => {
  it("is a keyed migration that never invalidates source cursors", () => {
    expect(
      KEYED_MIGRATIONS.find((entry) => entry.key === "2026-12-20-agent-app-approvals"),
    ).toEqual(
      expect.objectContaining({
        invalidatesSourceCursors: false,
        up: addAnswerAgentAppApprovalsColumn,
      }),
    );
  });

  it("gives every existing rule the default, once, keeping its rows", () => {
    db.exec(`
      CREATE TABLE access_grant_capabilities (grant_id TEXT, capability TEXT);
      CREATE TABLE access_level_capabilities (level_id TEXT, capability TEXT);
      INSERT INTO access_grant_capabilities VALUES ('grant-a', 'answer'), ('grant-a', 'direct');
      INSERT INTO access_level_capabilities VALUES ('level-a', 'answer');
    `);

    addAnswerAgentAppApprovalsColumn(db);
    addAnswerAgentAppApprovalsColumn(db);

    for (const table of ["access_grant_capabilities", "access_level_capabilities"])
      expect(columns(table)).toContain("agent_app_approvals");
    expect(
      db.prepare("SELECT capability, agent_app_approvals FROM access_grant_capabilities").all(),
    ).toEqual([
      { capability: "answer", agent_app_approvals: "cards:answer" },
      { capability: "direct", agent_app_approvals: "cards:answer" },
    ]);
    db.prepare(
      "UPDATE access_grant_capabilities SET agent_app_approvals = 'cards+terminal:link' WHERE capability = 'answer'",
    ).run();
    expect(() =>
      db
        .prepare(
          "UPDATE access_grant_capabilities SET agent_app_approvals = 'cards+terminal:link' WHERE capability = 'direct'",
        )
        .run(),
    ).toThrow(/CHECK/);
  });

  it("replaces the column a development build added, whichever of the two ran", () => {
    db.exec(`
      CREATE TABLE access_grant_capabilities (grant_id TEXT, capability TEXT,
        mcp_elicitation TEXT NOT NULL DEFAULT 'form'
          CHECK (mcp_elicitation IN ('disabled', 'link', 'form')
                 AND (mcp_elicitation = 'form' OR capability = 'answer')));
      INSERT INTO access_grant_capabilities VALUES ('grant-a', 'answer', 'link');
    `);
    addAnswerAgentAppApprovalsColumn(db);
    expect(db.prepare("SELECT * FROM access_grant_capabilities").all()).toEqual([
      { grant_id: "grant-a", capability: "answer", agent_app_approvals: "cards:answer" },
    ]);
  });

  it("leaves a database without the access tables alone", () => {
    expect(() => addAnswerAgentAppApprovalsColumn(db)).not.toThrow();
  });

  it("is part of a fresh schema", () => {
    runSchemaSetup(db);
    expect(columns("access_grant_capabilities")).toContain("agent_app_approvals");
    expect(columns("access_level_capabilities")).toContain("agent_app_approvals");
  });
});
