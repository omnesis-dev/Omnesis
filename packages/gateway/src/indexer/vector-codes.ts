// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Compact copies of the chunk vectors, one byte per dimension.
 *
 * A search re-ranks the graph's candidates by their stored vectors, and each of
 * those sits at the end of a wide `chunks` row. A code is small enough to sit
 * in a page beside its neighbours, and carries how far it is from the vector it
 * stands for, so a search can bound every candidate's exact score from the
 * codes and read only the rows that can still reach the results
 * (see search/vector-bounds.ts).
 *
 * `vector_codes` is derived data. A missing code is always safe: its row is
 * read. A stale one is not, so triggers delete a chunk's code in the
 * transaction that changes its vector and queue it in `vector_codes_pending`;
 * the indexer writes the new code later. The triggers are plain SQL, so any
 * build that opens the file keeps the two tables correct.
 *
 * {@link vectorCodesStep} creates, fills, follows and removes the table one
 * short batch at a time.
 */

import type Database from "better-sqlite3";

type Db = Database.Database;

/** `index_meta` key: the last chunk rowid the first fill has covered, or `complete`. */
const FILL_CURSOR_KEY = "vector_codes_filled_through";
const FILL_COMPLETE = "complete";
/** Where an unwanted table waits to be deleted; no search reads this name. */
const RETIRED_TABLE = "vector_codes_retired";
const TRIGGERS = ["vector_codes_ai", "vector_codes_au", "vector_codes_ad"] as const;

export interface VectorCode {
  /** One signed byte per dimension, the vector scaled so its largest component is 127. */
  code: Buffer;
  /** Sine of the angle between the code and the vector it stands for. */
  residual: number;
}

/** The code of a stored vector, or null when it has no direction or is not a vector. */
export function encodeVector(stored: Buffer): VectorCode | null {
  if (stored.byteLength === 0 || stored.byteLength % 4 !== 0) return null;
  const vector = new Float32Array(stored.buffer, stored.byteOffset, stored.byteLength / 4);
  let peak = 0;
  for (const x of vector) peak = Math.max(peak, Math.abs(x));
  if (!(peak > 0) || !Number.isFinite(peak)) return null;
  const code = new Int8Array(vector.length);
  let dot = 0;
  let vectorNorm = 0;
  let codeNorm = 0;
  for (let i = 0; i < vector.length; i++) {
    const c = Math.round((vector[i] * 127) / peak);
    code[i] = c;
    dot += c * vector[i];
    vectorNorm += vector[i] * vector[i];
    codeNorm += c * c;
  }
  const cosineSquared = (dot * dot) / (vectorNorm * codeNorm);
  if (!Number.isFinite(cosineSquared)) return null;
  return {
    code: Buffer.from(code.buffer),
    residual: Math.sqrt(Math.max(0, 1 - cosineSquared)),
  };
}

export type VectorCodesStep =
  /** Nothing to do. */
  | "idle"
  /** The table and its triggers were created, set aside for removal, or gone. */
  | "created"
  | "retired"
  | "removed"
  /** One batch was written or deleted; more may remain. */
  | "filled-batch"
  | "deleted-batch"
  /** Every vector the table missed when it was created now has a code. */
  | "fill-complete";

/** Do the next piece of work that brings the codes to the wanted state. */
export function vectorCodesStep(
  db: Db,
  opts: { enabled: boolean; batchSize: number },
): VectorCodesStep {
  if (hasObject(db, "table", RETIRED_TABLE)) return deleteRetiredBatch(db, opts.batchSize);
  if (!hasObject(db, "table", "vector_codes")) {
    // Triggers without their table would refuse every write to `chunks`.
    if (TRIGGERS.some((name) => hasObject(db, "trigger", name))) dropTriggers(db);
    if (!opts.enabled) return "idle";
    createVectorCodes(db);
    return "created";
  }
  const maintained = TRIGGERS.every((name) => hasObject(db, "trigger", name));
  if (opts.enabled && maintained) return fillBatch(db, opts.batchSize);
  retire(db);
  return "retired";
}

/**
 * Pages of the write-ahead log SQLite has not copied into the database yet. A
 * long read holds them there, and until it ends every batch makes the file
 * longer, so the indexer slows down when there are many. Only reads the count.
 */
export function walBacklogPages(db: Db): number {
  const [state] = db.pragma("wal_checkpoint(NOOP)") as Array<{ log: number; checkpointed: number }>;
  return state && state.log > 0 ? state.log - state.checkpointed : 0;
}

/**
 * Drop every code before a statement that rewrites every vector, so its
 * per-row triggers find nothing to delete. Call it inside that transaction.
 */
export function clearVectorCodes(db: Db): void {
  if (hasObject(db, "table", "vector_codes")) db.exec("DELETE FROM vector_codes");
}

function createVectorCodes(db: Db): void {
  // Queues a chunk's rowid unless it is queued already. Not `OR IGNORE`: the
  // conflict policy of the statement that fired a trigger overrides its own.
  const queue = `INSERT INTO vector_codes_pending(chunk_rowid) SELECT new.rowid
        WHERE new.embedding IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM vector_codes_pending WHERE chunk_rowid = new.rowid);`;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE vector_codes (
        chunk_rowid INTEGER PRIMARY KEY,
        residual REAL NOT NULL,
        code BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS vector_codes_pending (chunk_rowid INTEGER PRIMARY KEY);
      CREATE TRIGGER vector_codes_ai AFTER INSERT ON chunks BEGIN
        DELETE FROM vector_codes WHERE chunk_rowid = new.rowid;
        ${queue}
      END;
      CREATE TRIGGER vector_codes_au AFTER UPDATE OF embedding ON chunks BEGIN
        DELETE FROM vector_codes WHERE chunk_rowid = new.rowid;
        ${queue}
      END;
      CREATE TRIGGER vector_codes_ad AFTER DELETE ON chunks BEGIN
        DELETE FROM vector_codes WHERE chunk_rowid = old.rowid;
        DELETE FROM vector_codes_pending WHERE chunk_rowid = old.rowid;
      END;
    `);
    setCursor(db, "0");
  }).immediate();
}

type StoredVector = { rowid: number; embedding: Buffer | null };

/**
 * Write one batch of missing codes, queued chunks first. The write lock is held
 * from reading the vectors to writing their codes, so no other connection can
 * change a vector in between.
 */
function fillBatch(db: Db, batchSize: number): VectorCodesStep {
  if (cursor(db) === FILL_COMPLETE && !pendingRows(db, 1).length) return "idle";
  return db
    .transaction((): VectorCodesStep => {
      const pending = pendingRows(db, batchSize);
      if (pending.length > 0) {
        writeCodes(db, pending);
        const done = db.prepare("DELETE FROM vector_codes_pending WHERE chunk_rowid = ?");
        for (const row of pending) done.run(row.rowid);
        return "filled-batch";
      }
      const from = cursor(db);
      if (from === FILL_COMPLETE) return "idle";
      const rows = db
        .prepare<[number, number], StoredVector>(
          "SELECT rowid, embedding FROM chunks WHERE rowid > ? ORDER BY rowid LIMIT ?",
        )
        .all(Number(from ?? 0), batchSize);
      writeCodes(db, rows);
      const last = rows.at(-1);
      setCursor(db, last ? String(last.rowid) : FILL_COMPLETE);
      return last ? "filled-batch" : "fill-complete";
    })
    .immediate();
}

function pendingRows(db: Db, limit: number): StoredVector[] {
  return db
    .prepare<[number], StoredVector>(
      `SELECT p.chunk_rowid AS rowid, c.embedding
         FROM (SELECT chunk_rowid FROM vector_codes_pending ORDER BY chunk_rowid LIMIT ?) p
         LEFT JOIN chunks c ON c.rowid = p.chunk_rowid`,
    )
    .all(limit);
}

function writeCodes(db: Db, rows: readonly StoredVector[]): void {
  const write = db.prepare(
    "INSERT OR REPLACE INTO vector_codes (chunk_rowid, residual, code) VALUES (?, ?, ?)",
  );
  for (const row of rows) {
    const encoded = row.embedding && encodeVector(row.embedding);
    if (encoded) write.run(row.rowid, encoded.residual, encoded.code);
  }
}

/**
 * Stop maintaining the codes. Renaming the table in the transaction that drops
 * its triggers means no search can read a code that nothing keeps correct.
 */
function retire(db: Db): void {
  db.transaction(() => {
    dropTriggers(db);
    db.exec(`
      ALTER TABLE vector_codes RENAME TO ${RETIRED_TABLE};
      DROP TABLE IF EXISTS vector_codes_pending;
    `);
    db.prepare("DELETE FROM index_meta WHERE key = ?").run(FILL_CURSOR_KEY);
  }).immediate();
}

function dropTriggers(db: Db): void {
  for (const name of TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS ${name}`);
}

/** Delete a retired table in batches: dropping it whole would hold the write lock for all of it. */
function deleteRetiredBatch(db: Db, batchSize: number): VectorCodesStep {
  const { changes } = db
    .prepare(
      `DELETE FROM ${RETIRED_TABLE} WHERE chunk_rowid IN
         (SELECT chunk_rowid FROM ${RETIRED_TABLE} ORDER BY chunk_rowid LIMIT ?)`,
    )
    .run(batchSize);
  if (changes > 0) return "deleted-batch";
  db.exec(`DROP TABLE ${RETIRED_TABLE}`);
  return "removed";
}

function hasObject(db: Db, type: "table" | "trigger", name: string): boolean {
  return (
    db
      .prepare<[string, string]>("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?")
      .get(type, name) !== undefined
  );
}

function cursor(db: Db): string | undefined {
  return db
    .prepare<[string], { value: string }>("SELECT value FROM index_meta WHERE key = ?")
    .get(FILL_CURSOR_KEY)?.value;
}

function setCursor(db: Db, value: string): void {
  db.prepare(
    `INSERT INTO index_meta (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(FILL_CURSOR_KEY, value);
}
