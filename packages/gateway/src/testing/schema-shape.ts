// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A database's schema as comparable data, for tests that require two
 * databases to have the same shape: every table, index, trigger and view, with
 * a table's columns and constraints as a sorted list.
 */

import type SqliteDatabase from "better-sqlite3";

type Row = Record<string, unknown>;

/** Comments dropped, identifiers unquoted, whitespace collapsed. */
function canonicalSql(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, "")
    .replace(/"(\w+)"/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/\s*([(),])\s*/g, "$1")
    .trim();
}

/**
 * A table's definitions — columns and table constraints — as a sorted list.
 * `ALTER TABLE ADD COLUMN` appends where a fresh install declares a column in
 * place, so order is the one difference an upgrade may legitimately leave.
 */
function tableDefinitions(sql: string): string[] {
  const body = canonicalSql(sql);
  const inner = body.slice(body.indexOf("(") + 1, body.lastIndexOf(")"));
  const items: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = "";
  for (const char of inner) {
    if (char === "'") quoted = !quoted;
    if (!quoted && char === "(") depth++;
    if (!quoted && char === ")") depth--;
    if (!quoted && depth === 0 && char === ",") {
      items.push(current.trim());
      current = "";
    } else current += char;
  }
  items.push(current.trim());
  return items.sort();
}

export interface SchemaObject {
  type: string;
  table: string;
  definition: string | string[] | null;
  columns?: Row[];
}

export function schemaObjects(db: SqliteDatabase.Database): Record<string, SchemaObject> {
  const rows = db
    .prepare<[], { type: string; name: string; tbl_name: string; sql: string | null }>(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
    )
    .all();
  return Object.fromEntries(
    rows.map((row) => {
      const plain = row.type === "table" && !/^CREATE VIRTUAL/i.test(row.sql ?? "");
      return [
        `${row.type} ${row.name}`,
        {
          type: row.type,
          table: row.tbl_name,
          definition:
            row.sql === null ? null : plain ? tableDefinitions(row.sql) : canonicalSql(row.sql),
          ...(plain
            ? {
                columns: db
                  .prepare(
                    `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?) ORDER BY name`,
                  )
                  .all(row.name) as Row[],
              }
            : {}),
        },
      ];
    }),
  );
}
