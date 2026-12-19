// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * Add the Answer rule's `mcp_elicitation` option to both capability tables:
 * how its connections may ask the owner for an approval inside the agent's
 * own client. Every existing rule takes the default, `form`.
 * Idempotent: a table that already has the column, or does not exist, is
 * left alone. Also called by fresh-schema setup.
 */
export function addAnswerMcpElicitationColumn(db: Db): void {
  for (const table of ["access_grant_capabilities", "access_level_capabilities"]) {
    if (!tableExists(db, table) || hasColumn(db, table, "mcp_elicitation")) continue;
    db.exec(`
      ALTER TABLE ${table} ADD COLUMN mcp_elicitation TEXT NOT NULL DEFAULT 'form'
        CHECK (mcp_elicitation IN ('disabled', 'link', 'form')
               AND (mcp_elicitation = 'form' OR capability = 'answer'))
    `);
  }
}

function tableExists(db: Db, table: string): boolean {
  return (
    db
      .prepare<[string], { present: number }>(
        "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(table) !== undefined
  );
}

function hasColumn(db: Db, table: string, column: string): boolean {
  return db
    .prepare<[string], { name: string }>("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .some((row) => row.name === column);
}
