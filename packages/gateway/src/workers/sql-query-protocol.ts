// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { SqliteQueryRead } from "../sqlite-catalog.js";

/** Passed as `workerData` when a `POST /sql` worker thread is spawned. */
export interface SqlQueryWorkerData {
  /** Path of `omnesis.db`; the worker opens its own read-only connection to it. */
  path: string;
  /** SQLCipher key as hex, absent when the store is not encrypted. */
  keyHex?: string;
  /** Page-cache budget of the connection, in bytes. */
  cacheSizeBytes?: number;
  /** OS nice value the thread lowers itself to, as the io workers do. */
  backgroundWorkerNice: number;
}

export interface MainToSqlQuery {
  id: number;
  sql: string;
  limit?: number;
}

export type SqlQueryToMain =
  | { type: "ready" }
  | { type: "initError"; message: string }
  | { type: "log"; message: string }
  /** The query's answer, serialized in the worker, or the engine's refusal. */
  | { type: "result"; id: number; read: SqliteQueryRead };
