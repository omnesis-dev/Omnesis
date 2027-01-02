// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Process for `addon-safe-worker.test.ts`, which runs it as a child because the
// abort it guards against takes down the whole process. Starts threads that
// load `better-sqlite3` and stops them while they load, in the way `how` names:
//   terminate <count>        terminate each thread at a random moment of its load
//   hold-terminate <marker>  terminate a thread whose load is held open
//   hold-exit <marker>       call process.exit() while a load is held open
//   hold-end <marker>        let the event loop end while an unref'd thread's load is held open
// Prints "stopped" when it gets through.
import { Worker } from "node:worker_threads";
import { AddonSafeWorker } from "@omnesis/core/addon-safe-worker";

const [how = "", arg = ""] = process.argv.slice(2);
const kind = process.env.ADDON_LOAD_STOP_WORKER === "plain" ? "plain" : "safe";
const workerUrl = new URL("./addon-load-stop-worker.mjs", import.meta.url);

function start(hold?: { holdLoadMs: number; loadedMarker: string }): {
  worker: Worker;
  loading: Int32Array;
} {
  const loading = new Int32Array(new SharedArrayBuffer(4));
  const options = {
    execArgv: hold
      ? ["--import", new URL("./addon-load-hold-preload.mjs", import.meta.url).href]
      : [],
    workerData: { flag: loading.buffer, ...hold },
  };
  const worker =
    kind === "plain" ? new Worker(workerUrl, options) : new AddonSafeWorker(workerUrl, options);
  return { worker, loading };
}

function waitUntilLoading(loading: Int32Array): void {
  if (Atomics.wait(loading, 0, 0, 30_000) === "timed-out") throw new Error("no load started");
}

if (how === "terminate") {
  for (let i = 0; i < Number(arg); i++) {
    const { worker, loading } = start();
    waitUntilLoading(loading);
    // A load takes up to a few milliseconds; stop somewhere inside or after it.
    const until = process.hrtime.bigint() + BigInt(Math.floor(Math.random() * 2_000_000));
    while (process.hrtime.bigint() < until);
    await worker.terminate();
  }
  process.stdout.write("stopped");
} else {
  const { worker, loading } = start({ holdLoadMs: 200, loadedMarker: arg });
  if (how === "hold-end") worker.unref();
  waitUntilLoading(loading);
  process.stdout.write("stopped");
  if (how === "hold-terminate") await worker.terminate();
  else if (how === "hold-exit") process.exit(0);
}
