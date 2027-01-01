// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Worker for `addon-safe-worker.test.ts`: opens its first `better-sqlite3`
// database, which is when the addon loads in a thread. Unless
// `addon-load-hold-preload.mjs` reports the load itself, it first tells its
// parent, through a shared flag, that the load is about to start.
import { workerData } from "node:worker_threads";
import Database from "better-sqlite3";

if (workerData.holdLoadMs === undefined) {
  const flag = new Int32Array(workerData.flag);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
}

new Database(":memory:").close();
