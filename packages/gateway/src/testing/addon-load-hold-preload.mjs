// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Preload for `addon-load-stop-worker.mjs`, loaded before the addon gate's own
// preload so that its wrapper runs inside the gate. It tells the parent that a
// load has started, holds the load open for `holdLoadMs`, and writes
// `loadedMarker` once the addon has loaded: a stop that arrives during the hold
// is certain to arrive during the load.
import { writeFileSync } from "node:fs";
import { workerData } from "node:worker_threads";

const flag = new Int32Array(workerData.flag);
const dlopen = process.dlopen;
process.dlopen = (...args) => {
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
  const until = Date.now() + workerData.holdLoadMs;
  while (Date.now() < until);
  Reflect.apply(dlopen, process, args);
  writeFileSync(workerData.loadedMarker, "loaded");
};
