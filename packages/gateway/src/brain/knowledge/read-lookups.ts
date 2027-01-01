// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type Database from "better-sqlite3";

type Db = Database.Database;
type Lookup = Pick<Database.Statement, "all" | "get">;
type OptionalTable =
  | "knowledge_nodes"
  | "knowledge_source_revisions"
  | "observation_related_loops"
  | "removed_documents"
  | "removed_sources";
interface Walk {
  tables: Map<OptionalTable, boolean>;
  lookups: Map<string, Lookup>;
  columns?: ReadonlySet<string>;
}
const pools = new WeakMap<Db, Walk>();

/** One synchronous walk of the owner's current world can reach the same
 * permission and revision queries hundreds of times. Share compiled SQL
 * and schema information only within that walk. Never cache source
 * rows, decisions, bindings or cursors here.
 * Ordinary single reads keep preparing their own statements. */
export function withKnowledgeLookups<T>(db: Db, read: () => T): T {
  if (pools.has(db)) return read();
  pools.set(db, { lookups: new Map(), tables: new Map() });
  try {
    return read();
  } finally {
    pools.delete(db);
  }
}

/** Older stores can lack a removal ledger or an owner edge table.
 * Reuse schema discovery only. Read the rows again at every fence. */
export function knowledgeTablePresent(db: Db, name: OptionalTable): boolean {
  const tables = pools.get(db)?.tables;
  const prior = tables?.get(name);
  if (prior !== undefined) return prior;
  const present =
    name === "removed_documents"
      ? !!knowledgeLookup(db, "PRAGMA table_info(removed_documents)").get()
      : !!knowledgeLookup(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(
          name,
        );
  tables?.set(name, present);
  return present;
}

/** Optional document columns are stable for a synchronous proof.
 * Read the schema again after the walk, including on a different store. */
export function knowledgeDocumentColumns(db: Db): ReadonlySet<string> {
  const pool = pools.get(db);
  if (pool?.columns) return pool.columns;
  const columns = new Set(
    knowledgeLookup<[], { name: string }>(db, "PRAGMA table_info(documents)")
      .all()
      .map((c) => c.name),
  );
  if (pool) pool.columns = columns;
  return columns;
}

/** Only immutable statement operations. Do not share statements that can
 * be reconfigured (pluck, bind, etc.) or left busy by an iterator. */
export function knowledgeLookup<P extends unknown[] | object = unknown[], R = unknown>(
  db: Db,
  sql: string,
): Pick<Database.Statement<P, R>, "get" | "all"> {
  const pool = pools.get(db)?.lookups;
  const existing = pool?.get(sql);
  if (existing) return existing as Pick<Database.Statement<P, R>, "get" | "all">;
  const statement = db.prepare<P, R>(sql);
  if (pool && pool.size < 64 && statement.reader && statement.readonly) pool.set(sql, statement);
  return statement;
}
