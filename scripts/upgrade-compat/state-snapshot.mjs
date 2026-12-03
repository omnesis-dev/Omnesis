// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import assert from "node:assert/strict";

/** Compare historical columns, allowing only the documented cursor-stamp repair. */
export function assertPreservedRows(before, after, { cursorVersion } = {}) {
  for (const [table, expectedRows] of Object.entries(before)) {
    assert.ok(Object.hasOwn(after, table), `Missing preserved table: ${table}`);
    const expected = expectedRows.map((row) => {
      if (table !== "sync_state" || cursorVersion === undefined) return row;
      return {
        ...row,
        minimum_gateway_version: Math.min(row.minimum_gateway_version, cursorVersion),
      };
    });
    const projected = after[table].map((row) =>
      Object.fromEntries(Object.keys(expected[0] ?? {}).map((column) => [column, row[column]])),
    );
    const canonical = (rows) => rows.map((row) => JSON.stringify(row)).sort();
    assert.deepEqual(canonical(projected), canonical(expected), `Rows changed in ${table}`);
  }
}

export function quoteIdentifier(value) {
  return `"${value.replaceAll('"', '""')}"`;
}

/** Ordered snapshots encode blobs explicitly, so IPC never changes their value. */
export function readTable(db, table, columns) {
  const names =
    columns ??
    db
      .prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid")
      .all(table)
      .map((row) => row.name);
  const rows = db
    .prepare(`SELECT ${names.map(quoteIdentifier).join(", ")} FROM ${quoteIdentifier(table)}`)
    .all();
  return rows
    .map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          Buffer.isBuffer(value) ? { blob: value.toString("hex") } : value,
        ]),
      ),
    )
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

export function ordinaryTables(db) {
  const rows = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all();
  const virtual = rows
    .filter((row) => /^CREATE VIRTUAL/i.test(row.sql ?? ""))
    .map((row) => row.name);
  return rows
    .map((row) => row.name)
    .filter((name) => !virtual.some((v) => name === v || name.startsWith(`${v}_`)));
}

export function databaseRows(db) {
  return Object.fromEntries(ordinaryTables(db).map((table) => [table, readTable(db, table)]));
}

/** Structural downgrade warnings, distinct from forward-upgrade assertions. */
export function legacyWriteShapeRisks(before, after) {
  const risks = [];
  for (const [table, columns] of Object.entries(before)) {
    if (!Object.hasOwn(after, table)) {
      risks.push(`${table}: historical table is absent`);
      continue;
    }
    const current = new Map(after[table].map((column) => [column.name, column]));
    const old = new Set(columns.map((column) => column.name));
    for (const column of columns)
      if (!current.has(column.name))
        risks.push(`${table}.${column.name}: historical column is absent`);
    for (const column of after[table])
      if (!old.has(column.name) && column.notnull === 1 && column.dflt_value === null)
        risks.push(`${table}.${column.name}: new required column has no default`);
  }
  return risks;
}

export function databaseColumns(db) {
  return Object.fromEntries(
    ordinaryTables(db).map((table) => [
      table,
      db
        .prepare('SELECT name, "notnull", dflt_value FROM pragma_table_info(?) ORDER BY name')
        .all(table),
    ]),
  );
}
