// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Row reader: a thread with its own small read-only `index.db` handle that
 * takes rows from the {@link RowJob}s the search workers announce.
 *
 * It holds memory for as long as it lives, so it loads next to nothing: from
 * source it runs on Node's type stripping (see register-strip-types.mjs), and
 * neither it nor what it imports may pull in `@omnesis/core` or `indexer/db`.
 */

import { parentPort, workerData } from "node:worker_threads";

import { workOnRowJob, type RowJob } from "../search/row-job.js";
import { applySqliteKey } from "../sqlite-key.js";
import { deprioritizeBackgroundWorker } from "./worker-priority.js";
import type { MainToRowReader, RowReaderInit, RowReaderToMain } from "./row-reader-protocol.js";

/** Room for the upper pages of the table; rows are not read twice here. */
const CACHE_KIB = 4 * 1024;

if (!parentPort) throw new Error("row-reader-worker must be run as a Node worker_thread");
const port = parentPort;
const init = workerData as RowReaderInit;

deprioritizeBackgroundWorker(init.backgroundWorkerNice, "row-reader");

// The SQLite build every other handle on this file uses: two builds in one
// process would drop each other's file locks.
const { default: Database } = init.indexDbKeyHex
  ? await import("better-sqlite3-multiple-ciphers")
  : await import("better-sqlite3");
const db = new Database(init.indexDbPath, { readonly: true, fileMustExist: true });
if (init.indexDbKeyHex) applySqliteKey(db, init.indexDbKeyHex);
db.exec("PRAGMA mmap_size = 0");
db.exec(`PRAGMA cache_size = -${CACHE_KIB}`);
// Fails here, before the reader is counted, when the key or the file is wrong.
db.prepare("SELECT rowid FROM chunks LIMIT 1").get();

const jobs = new BroadcastChannel(init.channel);
jobs.onmessage = (event) => workOnRowJob(db, (event as MessageEvent<RowJob>).data);

port.on("message", (msg: MainToRowReader) => {
  if (msg !== "stop") return;
  jobs.close();
  db.close();
  port.close();
});
port.postMessage("ready" satisfies RowReaderToMain);
