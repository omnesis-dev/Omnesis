// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type Database from "better-sqlite3";

type Db = Database.Database;
type Lookup = Pick<Database.Statement, "all" | "get">;
const pools = new WeakMap<Db, Map<string, Lookup>>();

/** One synchronous walk of the owner's current world can reach the same
 * permission and revision queries hundreds of times. Share compiled SQL
 * only within that walk. Never cache rows, decisions, bindings or cursors.
 * Ordinary single reads keep preparing their own statements. */
export function withKnowledgeLookups<T>(db: Db, read: () => T): T {
  if (pools.has(db)) return read();
  pools.set(db, new Map());
  try {
    return read();
  } finally {
    pools.delete(db);
  }
}

/** Only immutable statement operations. Do not share statements that can
 * be reconfigured (pluck, bind, etc.) or left busy by an iterator. */
export function knowledgeLookup<P extends unknown[] | object = unknown[], R = unknown>(
  db: Db,
  sql: string,
): Pick<Database.Statement<P, R>, "get" | "all"> {
  const pool = pools.get(db);
  const existing = pool?.get(sql);
  if (existing) return existing as Pick<Database.Statement<P, R>, "get" | "all">;
  const statement = db.prepare<P, R>(sql);
  if (pool && pool.size < 64 && statement.reader && statement.readonly) pool.set(sql, statement);
  return statement;
}
