// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A control thread for timing tests on a shared machine: until the shared stop
 * flag is set, it rewrites one page of its own file and flushes it to disk,
 * then sleeps `pauseMs`. It touches no database. A flush that takes long, or a
 * sleep that overruns, means the disk or the whole machine stalled, not the
 * code under test. Posts every interval it was held up for longer than
 * `stallFloorMs`, as `[startMs, endMs]` on the epoch clock, which every thread
 * shares.
 */

import { fdatasyncSync, openSync, closeSync, unlinkSync, writeSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

interface FlushProbeData {
  path: string;
  stop: SharedArrayBuffer;
  pauseMs: number;
  stallFloorMs: number;
}

const data = workerData as FlushProbeData;
const stop = new Int32Array(data.stop);
const pause = new Int32Array(new SharedArrayBuffer(4));
const page = Buffer.alloc(4096, 0x5a);
const now = () => performance.timeOrigin + performance.now();

const fd = openSync(data.path, "w");
const stalls: Array<[number, number]> = [];
let flushes = 0;
parentPort!.postMessage({ type: "ready" });
try {
  while (Atomics.load(stop, 0) === 0) {
    const started = now();
    writeSync(fd, page, 0, page.length, 0);
    fdatasyncSync(fd);
    const flushed = now();
    flushes += 1;
    if (flushed - started > data.stallFloorMs) stalls.push([started, flushed]);
    Atomics.wait(pause, 0, 0, data.pauseMs);
    const woke = now();
    if (woke - flushed - data.pauseMs > data.stallFloorMs)
      stalls.push([flushed + data.pauseMs, woke]);
  }
} finally {
  closeSync(fd);
  unlinkSync(data.path);
}
parentPort!.postMessage({ type: "done", flushes, stalls });
