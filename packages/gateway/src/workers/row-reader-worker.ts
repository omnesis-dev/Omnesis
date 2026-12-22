// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Row reader: a helper thread of one search worker, with its own small
 * read-only `index.db` handle. It takes rows from the {@link RowJob}s it is
 * sent until none is left. SQLite reads one page at a time per connection, so
 * several connections are what gives a drive several reads to do at once.
 *
 * It never opens the usearch graph, so its owner may stop it at any moment.
 */

import { parentPort, workerData } from "node:worker_threads";

import { openIndexDb } from "../indexer/db.js";
import { workOnRowJob, type RowJob } from "../search/vector-bounds.js";
import { deprioritizeBackgroundWorker } from "./worker-priority.js";

export interface RowReaderInit {
  indexDbPath: string;
  indexDbKeyHex?: string;
  backgroundWorkerNice: number;
}

/** Room for the upper pages of the tables; the rows themselves are not re-read here. */
const CACHE_BYTES = 4 * 1024 * 1024;

if (!parentPort) throw new Error("row-reader-worker must be run as a Node worker_thread");

const init = workerData as RowReaderInit;
deprioritizeBackgroundWorker(init.backgroundWorkerNice, "row-reader");
const db = openIndexDb(init.indexDbPath, {
  readonly: true,
  mmapBytes: 0,
  cacheSizeBytes: CACHE_BYTES,
  ...(init.indexDbKeyHex ? { encryptionKey: Buffer.from(init.indexDbKeyHex, "hex") } : {}),
});

parentPort.on("message", (job: RowJob) => workOnRowJob(db, job));
