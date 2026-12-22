// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The row readers of one search worker.
 *
 * Candidate generation is synchronous, so the owner hands a job to its helper
 * threads, works on it as well, and then blocks until the rows they claimed are
 * done. Nothing depends on a helper: one that is starting, slow or dead leaves
 * its rows to the owner, and a row nobody finished in time is simply unknown.
 */

import { Worker } from "node:worker_threads";

import {
  awaitRowJob,
  createRowJob,
  workOnRowJob,
  type RowJob,
  type RowReaders,
  type ScoreBounds,
} from "../search/vector-bounds.js";
import type { RowReaderInit } from "./row-reader-worker.js";
import type { WorkerEntry } from "@omnesis/core";
import type Database from "better-sqlite3";

/** How long a search waits for rows its helpers claimed before it goes on without them. */
const HELPER_TIMEOUT_MS = 250;

export class ThreadedRowReaders implements RowReaders {
  private readonly helpers = new Set<Worker>();
  private closing = false;

  constructor(
    count: number,
    entry: WorkerEntry,
    init: RowReaderInit,
    onLost: (reason: string) => void,
  ) {
    for (let i = 0; i < count; i++) {
      const helper = new Worker(entry.url, { execArgv: entry.execArgv, workerData: init });
      this.helpers.add(helper);
      helper.on("error", (err) => onLost(err instanceof Error ? err.message : String(err)));
      helper.on("exit", (code) => {
        this.helpers.delete(helper);
        if (!this.closing) onLost(`exited with code ${code}`);
      });
    }
  }

  bounds(
    indexDb: Database.Database,
    query: Float32Array,
    rowids: readonly number[],
  ): Map<number, ScoreBounds> {
    const job = createRowJob("bounds", rowids, query);
    this.run(indexDb, job);
    const known = new Map<number, ScoreBounds>();
    rowids.forEach((rowid, i) => {
      const upper = job.bounds[i * 2 + 1];
      if (upper !== Infinity) known.set(rowid, { lower: job.bounds[i * 2], upper });
    });
    return known;
  }

  warm(indexDb: Database.Database, kind: "vectors" | "metadata", rowids: readonly number[]): void {
    // Alone, this thread would only read every row twice.
    if (this.helpers.size === 0 || rowids.length < 2) return;
    this.run(indexDb, createRowJob(kind, rowids));
  }

  async close(): Promise<void> {
    this.closing = true;
    await Promise.all([...this.helpers].map((helper) => helper.terminate()));
  }

  private run(indexDb: Database.Database, job: RowJob): void {
    for (const helper of this.helpers) helper.postMessage(job);
    workOnRowJob(indexDb, job);
    awaitRowJob(job, HELPER_TIMEOUT_MS);
  }
}
