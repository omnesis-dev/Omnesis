// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEYED_MIGRATIONS } from "./keyed-migrations.js";
import { addAnswerMcpElicitationColumn } from "./migration-mcp-elicitation.js";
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

describe("MCP elicitation on access rules", () => {
  it("is a keyed migration that never invalidates source cursors", () => {
    expect(KEYED_MIGRATIONS.find((entry) => entry.key === "2026-12-18-mcp-elicitation")).toEqual(
      expect.objectContaining({
        invalidatesSourceCursors: false,
        up: addAnswerMcpElicitationColumn,
      }),
    );
  });

  it("gives every existing rule the form default, once, keeping its rows", () => {
    db.exec(`
      CREATE TABLE access_grant_capabilities (grant_id TEXT, capability TEXT);
      CREATE TABLE access_level_capabilities (level_id TEXT, capability TEXT);
      INSERT INTO access_grant_capabilities VALUES ('grant-a', 'answer'), ('grant-a', 'direct');
      INSERT INTO access_level_capabilities VALUES ('level-a', 'answer');
    `);

    addAnswerMcpElicitationColumn(db);
    addAnswerMcpElicitationColumn(db);

    for (const table of ["access_grant_capabilities", "access_level_capabilities"])
      expect(columns(table)).toContain("mcp_elicitation");
    expect(
      db.prepare("SELECT capability, mcp_elicitation FROM access_grant_capabilities").all(),
    ).toEqual([
      { capability: "answer", mcp_elicitation: "form" },
      { capability: "direct", mcp_elicitation: "form" },
    ]);
    db.prepare(
      "UPDATE access_grant_capabilities SET mcp_elicitation = 'link' WHERE capability = 'answer'",
    ).run();
    expect(() =>
      db
        .prepare(
          "UPDATE access_grant_capabilities SET mcp_elicitation = 'link' WHERE capability = 'direct'",
        )
        .run(),
    ).toThrow(/CHECK/);
  });

  it("leaves a database without the access tables alone", () => {
    expect(() => addAnswerMcpElicitationColumn(db)).not.toThrow();
  });

  it("is part of a fresh schema", () => {
    runSchemaSetup(db);
    expect(columns("access_grant_capabilities")).toContain("mcp_elicitation");
    expect(columns("access_level_capabilities")).toContain("mcp_elicitation");
  });
});
