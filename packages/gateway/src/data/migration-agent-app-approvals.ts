// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

/**
 * Add the Answer rule's `agent_app_approvals` option to both capability
 * tables: where its connections may ask the owner for an approval inside the
 * agent's own app (`access/agent-app-approvals.ts`). Every existing rule takes
 * the default, cards that show the answer. Drops the `mcp_elicitation` column
 * a development build may have added for the same purpose.
 * Idempotent: a table that already has the column, or does not exist, is
 * left alone. Also called by fresh-schema setup.
 */
export function addAnswerAgentAppApprovalsColumn(db: Db): void {
  for (const table of ["access_grant_capabilities", "access_level_capabilities"]) {
    if (!tableExists(db, table)) continue;
    if (!hasColumn(db, table, "agent_app_approvals"))
      db.exec(`
        ALTER TABLE ${table} ADD COLUMN agent_app_approvals TEXT NOT NULL DEFAULT 'cards:answer'
          CHECK (agent_app_approvals IN (
                   'none', 'cards:answer', 'cards:link', 'terminal:answer', 'terminal:link',
                   'cards+terminal:answer', 'cards+terminal:link')
                 AND (agent_app_approvals = 'cards:answer' OR capability = 'answer'))
      `);
    if (hasColumn(db, table, "mcp_elicitation"))
      db.exec(`ALTER TABLE ${table} DROP COLUMN mcp_elicitation`);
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
