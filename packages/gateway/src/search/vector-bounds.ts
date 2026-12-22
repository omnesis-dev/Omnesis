// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What a search can know about a candidate's exact score before reading its row.
 *
 * A chunk's code (see indexer/vector-codes.ts) is a unit direction `c` whose
 * angle to the stored vector `x` is known exactly: the row keeps its sine, `s`.
 * Split `x` into its part along `c` and the rest, which has length `s` and is
 * orthogonal to `c`. For a unit query `q` with `t = q·c`:
 *
 *     q·x = sqrt(1 − s²)·t + (q's part orthogonal to c) · (that rest)
 *
 * and the last product is at most `sqrt(1 − t²)·s` either way. The exact score
 * therefore always lies within `sqrt(1 − s²)·t ± sqrt(1 − t²)·s`. This is
 * arithmetic, not an estimate, so a row whose upper bound is below the scores
 * already in hand cannot be a result.
 *
 * The rows are looked up through a {@link RowJob} on shared memory, so several
 * threads can share one search's reads (see workers/row-readers.ts). The thread
 * that owns the search claims rows as well and needs no helper to finish.
 */

import type Database from "better-sqlite3";

type Db = Database.Database;

/**
 * Covers rounding. The square root in the residual magnifies it to about 1e-7
 * for a vector that all but equals its code, and leaves far less otherwise.
 */
const SLACK = 1e-6;

export interface ScoreBounds {
  lower: number;
  upper: number;
}

/** Nothing is known: such a row is always read. */
export const UNBOUNDED: Readonly<ScoreBounds> = { lower: -Infinity, upper: Infinity };

/** Bounds on the cosine of `query` with the vector a code stands for. */
export function scoreBounds(
  query: Float32Array,
  queryNorm: number,
  code: Buffer,
  residual: number,
): ScoreBounds {
  if (code.byteLength !== query.length || !(queryNorm > 0) || !(residual >= 0 && residual <= 1)) {
    return UNBOUNDED;
  }
  const bytes = new Int8Array(code.buffer, code.byteOffset, code.byteLength);
  let dot = 0;
  let codeNorm = 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    dot += query[i] * c;
    codeNorm += c * c;
  }
  const t = Math.max(-1, Math.min(1, dot / (queryNorm * Math.sqrt(codeNorm))));
  if (Number.isNaN(t)) return UNBOUNDED;
  const centre = Math.sqrt(1 - residual * residual) * t;
  const spread = Math.sqrt(1 - t * t) * residual + SLACK;
  return { lower: centre - spread, upper: centre + spread };
}

/**
 * A set of rows for any number of threads to look up together. Every field is
 * shared memory; a thread claims the next index, handles that row and counts it
 * done, so a slow page holds up one thread and not the rows behind it.
 */
export interface RowJob {
  /**
   * `bounds` writes each row's score bounds. The others only read, to bring the
   * row's pages into the operating system's cache at the queue depth the
   * drive is fast at: `vectors` as far as the embedding, `metadata` as far as
   * the columns a result carries.
   */
  kind: "bounds" | "vectors" | "metadata";
  rowids: Float64Array<SharedArrayBuffer>;
  /** The query vector; empty unless `kind` is `bounds`. */
  query: Float32Array<SharedArrayBuffer>;
  /** `[lower, upper]` per row, unbounded until written. */
  bounds: Float64Array<SharedArrayBuffer>;
  /** Next index to claim, and how many rows are done. */
  progress: Int32Array<SharedArrayBuffer>;
}

const NEXT = 0;
const DONE = 1;

export function createRowJob(
  kind: RowJob["kind"],
  rowids: readonly number[],
  query?: Float32Array,
): RowJob {
  const job: RowJob = {
    kind,
    rowids: new Float64Array(new SharedArrayBuffer(rowids.length * 8)),
    query: new Float32Array(new SharedArrayBuffer((query?.length ?? 0) * 4)),
    bounds: new Float64Array(new SharedArrayBuffer(kind === "bounds" ? rowids.length * 16 : 0)),
    progress: new Int32Array(new SharedArrayBuffer(8)),
  };
  job.rowids.set(rowids);
  if (query) job.query.set(query);
  for (let i = 0; i < job.bounds.length; i += 2) {
    job.bounds[i] = UNBOUNDED.lower;
    job.bounds[i + 1] = UNBOUNDED.upper;
  }
  return job;
}

/**
 * Claim and handle rows until none is left. A row that cannot be read keeps its
 * unknown bounds, which only means the search reads it in full.
 */
export function workOnRowJob(db: Db, job: RowJob): void {
  const total = job.rowids.length;
  let handle: ((rowid: number, i: number) => void) | null = null;
  try {
    handle = rowHandler(db, job);
  } catch {
    // No code table: the rows are counted done with nothing known about them.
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
  if (job.kind !== "bounds") {
    const read = db
      .prepare<[number]>(
        `SELECT ${job.kind === "vectors" ? "embedding" : "relevance_score"} FROM chunks WHERE rowid = ?`,
      )
      .pluck();
    return (rowid) => void read.get(rowid);
  }
  const read = db.prepare<[number], { residual: number; code: Buffer }>(
    "SELECT residual, code FROM vector_codes WHERE chunk_rowid = ?",
  );
  const queryNorm = Math.sqrt(job.query.reduce((sum, x) => sum + x * x, 0));
  return (rowid, i) => {
    const row = read.get(rowid);
    if (!row) return;
    const { lower, upper } = scoreBounds(job.query, queryNorm, row.code, row.residual);
    job.bounds[i * 2] = lower;
    job.bounds[i * 2 + 1] = upper;
  };
}

/** Looks rows up for one search, on this thread and any helpers. */
export interface RowReaders {
  /** Score bounds per rowid; a rowid with no usable code is absent. */
  bounds(indexDb: Db, query: Float32Array, rowids: readonly number[]): Map<number, ScoreBounds>;
  /** Bring rows this thread is about to read into the operating system's cache. */
  warm(indexDb: Db, kind: "vectors" | "metadata", rowids: readonly number[]): void;
}
