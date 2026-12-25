// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * One search's reads of `chunks` rows, shared between threads.
 *
 * SQLite reads one page at a time per connection, so a search that needs
 * hundreds of rows spread over a large file waits for them one after another.
 * A {@link RowJob} lets several threads, each with its own connection, take
 * rows from the same list. The thread that owns the search takes rows as well
 * and needs no other thread to finish.
 *
 * The row reader threads load this module without a TypeScript loader (see
 * workers/register-strip-types.mjs), so it stays small, imports types only and
 * uses no syntax that needs compiling.
 */

import type Database from "better-sqlite3";

type Db = Database.Database;

/** Every field is shared memory. A thread claims the next row, handles it and counts it done. */
export interface RowJob {
  /**
   * `score` writes the cosine of each row's stored vector with `query`.
   * `metadata` only reads the columns a result carries, which leaves their
   * pages in the operating system's cache for the search's own query.
   */
  kind: "score" | "metadata";
  rowids: Float64Array<SharedArrayBuffer>;
  /** The query vector; empty for `metadata`. */
  query: Float32Array<SharedArrayBuffer>;
  /**
   * One per row for `score`: NaN until known, and {@link REJECTED} for a row
   * that `filter` turns away or that is gone.
   */
  scores: Float64Array<SharedArrayBuffer>;
  /** Next index to claim, and how many rows are done. */
  progress: Int32Array<SharedArrayBuffer>;
  /** For `score`: only rows that pass are scored. The others' vectors are never read. */
  filter?: RowFilter;
}

/** An SQL predicate on the chunk alias `c`. */
export interface RowFilter {
  clause: string;
  params: readonly (string | number)[];
}

/** The score of a row its search cannot return. No cosine has this value. */
export const REJECTED = -Infinity;

const NEXT = 0;
const DONE = 1;

export function createRowJob(
  kind: RowJob["kind"],
  rowids: readonly number[],
  query?: Float32Array,
  filter?: RowFilter,
): RowJob {
  const job: RowJob = {
    kind,
    rowids: new Float64Array(new SharedArrayBuffer(rowids.length * 8)),
    query: new Float32Array(new SharedArrayBuffer((query?.length ?? 0) * 4)),
    scores: new Float64Array(new SharedArrayBuffer(kind === "score" ? rowids.length * 8 : 0)),
    progress: new Int32Array(new SharedArrayBuffer(8)),
    ...(filter ? { filter } : {}),
  };
  job.rowids.set(rowids);
  if (query) job.query.set(query);
  job.scores.fill(NaN);
  return job;
}

/**
 * Claim and handle rows until none is left. A row that cannot be read keeps an
 * unknown score, which only means the search reads it itself.
 */
export function workOnRowJob(db: Db, job: RowJob): void {
  const total = job.rowids.length;
  if (Atomics.load(job.progress, NEXT) >= total) return;
  let handle: ((rowid: number, i: number) => void) | null = null;
  try {
    handle = rowHandler(db, job);
  } catch {
    // The rows are counted done with nothing known about them.
  }
  for (;;) {
    const i = Atomics.add(job.progress, NEXT, 1);
    if (i >= total) return;
    try {
      handle?.(job.rowids[i], i);
    } catch {
      // As above, for this row alone.
    }
    if (Atomics.add(job.progress, DONE, 1) + 1 === total) Atomics.notify(job.progress, DONE);
  }
}

/** Wait for the rows other threads claimed; false when `timeoutMs` passes first. */
export function awaitRowJob(job: RowJob, timeoutMs: number): boolean {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const done = Atomics.load(job.progress, DONE);
    if (done >= job.rowids.length) return true;
    const left = deadline - performance.now();
    if (left <= 0) return false;
    // Only the last row notifies, so a wait lasts until the job or the deadline ends.
    Atomics.wait(job.progress, DONE, done, left);
  }
}

function rowHandler(db: Db, job: RowJob): (rowid: number, i: number) => void {
  if (job.kind === "metadata") {
    const read = db.prepare<[number]>("SELECT relevance_score FROM chunks WHERE rowid = ?").pluck();
    return (rowid) => void read.get(rowid);
  }
  const read = db
    .prepare<(string | number)[], Buffer | null>(
      `SELECT c.embedding FROM chunks c WHERE c.rowid = ? AND (${job.filter?.clause ?? "1"})`,
    )
    .pluck();
  const params = job.filter?.params ?? [];
  const norm = vectorNorm(job.query);
  return (rowid, i) => {
    const stored = read.get(rowid, ...params);
    job.scores[i] =
      stored === undefined ? REJECTED : (storedCosine(job.query, norm, stored) ?? NaN);
  };
}

export function vectorNorm(vector: Float32Array): number {
  return Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0));
}

/**
 * Cosine similarity of the query with a candidate's stored vector, or null
 * when the row holds no usable vector of the query's dimension: an orphan the
 * graph still names, a row mid-re-embed, or values that are zero or not finite.
 */
export function storedCosine(
  query: Float32Array,
  queryNorm: number,
  stored: Buffer | null,
): number | null {
  if (!stored || stored.byteLength !== query.length * 4 || queryNorm === 0) return null;
  const vector = new Float32Array(stored.buffer, stored.byteOffset, query.length);
  let dot = 0;
  let norm = 0;
  for (let i = 0; i < query.length; i++) {
    dot += query[i] * vector[i];
    norm += vector[i] * vector[i];
  }
  const score = dot / (queryNorm * Math.sqrt(norm));
  return Number.isFinite(score) ? score : null;
}

/** Reads one search's rows on this thread and any row reader threads. */
export interface RowReaders {
  /** Threads that would share a job now, beside the caller's; 0 when there is no help to have. */
  readonly helpers: number;
  /**
   * The cosine of `query` with each row's stored vector: NaN where it is not
   * known, {@link REJECTED} where the row does not pass `filter`.
   */
  score(
    indexDb: Db,
    query: Float32Array,
    rowids: readonly number[],
    filter?: RowFilter,
  ): Float64Array;
  /** Bring the columns a result carries into the operating system's cache. */
  warm(indexDb: Db, rowids: readonly number[]): void;
}
