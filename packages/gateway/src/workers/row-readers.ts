// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A search worker's side of the row readers.
 *
 * Candidate generation is synchronous, so the worker announces a job to
 * whichever readers are up, works on it as well, and then blocks until the rows
 * they claimed are done. Nothing depends on a reader: one that is starting,
 * stopping, busy with another search or dead leaves its rows to the worker, and
 * a row nobody finished in time is simply unknown.
 */

import {
  awaitRowJob,
  createRowJob,
  workOnRowJob,
  type RowFilter,
  type RowJob,
  type RowReaders,
} from "../search/row-job.js";
import type { RowReaderLink } from "./row-reader-protocol.js";
import type Database from "better-sqlite3";

/** How long a search waits for rows other threads claimed before it goes on without them. */
const READER_TIMEOUT_MS = 250;

export class SharedRowReaders implements RowReaders {
  private readonly jobs: BroadcastChannel;
  private readonly live: Int32Array;

  constructor(link: RowReaderLink) {
    this.jobs = new BroadcastChannel(link.channel);
    this.live = new Int32Array(link.live);
  }

  get helpers(): number {
    return Atomics.load(this.live, 0);
  }

  score(
    indexDb: Database.Database,
    query: Float32Array,
    rowids: readonly number[],
    filter?: RowFilter,
  ): Float64Array {
    const job = createRowJob("score", rowids, query, filter);
    this.run(indexDb, job);
    return job.scores;
  }

  warm(indexDb: Database.Database, rowids: readonly number[]): void {
    // Alone, this thread would only read every row twice.
    if (this.helpers === 0 || rowids.length < 2) return;
    this.run(indexDb, createRowJob("metadata", rowids));
  }

  close(): void {
    this.jobs.close();
  }

  private run(indexDb: Database.Database, job: RowJob): void {
    if (this.helpers > 0) this.jobs.postMessage(job);
    workOnRowJob(indexDb, job);
    awaitRowJob(job, READER_TIMEOUT_MS);
  }
}
