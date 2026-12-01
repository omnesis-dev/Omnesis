// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Runs the operator's `POST /sql` queries off the gateway's main event loop. A
// query over a large store can sit inside SQLite's native code for minutes; here
// it only ever holds this thread, which the main thread stops at the query's
// deadline (`sql-query-runner.ts`) without touching any other read.

import { parentPort, workerData } from "node:worker_threads";
import { readSqliteQuery } from "../sqlite-catalog.js";
import { openWorkerReadOnly, workerCacheKib } from "./read-only-connection.js";
import { deprioritizeBackgroundWorker } from "./worker-priority.js";
import type { MainToSqlQuery, SqlQueryToMain, SqlQueryWorkerData } from "./sql-query-protocol.js";
import type Database from "better-sqlite3";

if (!parentPort) throw new Error("sql-query-worker must run in a worker thread");

const port = parentPort;
const init = workerData as SqlQueryWorkerData;

function post(message: SqlQueryToMain): void {
  port.postMessage(message);
}

let db: Database.Database | null = null;
try {
  // A connection no other read shares, so a PRAGMA the operator's SQL sets and
  // the temporary storage its sorts use stay here. Temporary storage is a file,
  // as on the gateway's main read handle; the page cache has the io workers'
  // budget.
  db = openWorkerReadOnly(init.path, init.keyHex);
  db.exec(`PRAGMA cache_size = -${workerCacheKib(init.cacheSizeBytes)}`);
  // Yield the CPU to the main event loop and the writer under contention, as
  // the io workers do: a person is waiting on this query, but a scan of the
  // whole store must not slow every other request down.
  deprioritizeBackgroundWorker(init.backgroundWorkerNice, "sql", (message) =>
    post({ type: "log", message }),
  );
  post({ type: "ready" });
} catch (error) {
  db?.close();
  db = null;
  post({ type: "initError", message: error instanceof Error ? error.message : String(error) });
}

port.on("message", (message: MainToSqlQuery) => {
  // The runner sends queries only after `ready`.
  if (!db) return;
  post({
    type: "result",
    id: message.id,
    read: readSqliteQuery(db, { sql: message.sql, limit: message.limit }),
  });
});
