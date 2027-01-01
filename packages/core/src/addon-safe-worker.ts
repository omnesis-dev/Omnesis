// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Worker threads that can be stopped at any moment without aborting the process.
 *
 * A thread loads a native addon the first time it needs it: `better-sqlite3`,
 * for one, on the thread's first `new Database()`. The addon's initialisation
 * makes Node-API calls, and once the thread is being stopped those calls fail.
 * An addon built on node-addon-api then cannot even build the error describing
 * the failure, and calls `napi_fatal_error`, which aborts the whole process
 * (`FATAL ERROR: Error::New napi_get_last_error_info`). A thread is stopped by
 * `worker.terminate()`, and also by the process exiting, whether through
 * `process.exit()` or because its event loop ran out while unref'd threads were
 * still running. So stopping a thread, or exiting, during the few milliseconds
 * a thread spends loading an addon takes the whole process down.
 *
 * `AddonSafeWorker` closes that window with a gate shared between the thread
 * and its parent, one 32-bit cell in shared memory:
 *
 * - In the thread, a preload wraps `process.dlopen`, through which Node loads
 *   every addon. A load first moves the cell from idle to loading, and back to
 *   idle when it returns. A thread whose gate is already closed never starts a
 *   load: it waits, and the stop that closed the gate ends it there.
 * - In the parent, `terminate()` moves the cell from idle to closed before it
 *   stops the thread, waiting while a load is in progress. On exit the process
 *   closes the gate of every thread still running the same way, synchronously,
 *   before Node stops them.
 *
 * The wait is as long as the load: a thread inside native code cannot be
 * stopped before that code returns in any case. Stopping a thread at any other
 * time, including in the middle of a long native call, is safe and unchanged.
 *
 * This module is also the preload itself, so it imports nothing but Node
 * built-ins and uses only syntax Node can strip: in source mode a thread may
 * load it before any TypeScript loader is registered.
 */

import { Worker, getEnvironmentData, isMainThread, setEnvironmentData } from "node:worker_threads";
import type { WorkerOptions } from "node:worker_threads";

/** The environment-data key under which a new thread receives its gate. */
const GATE_KEY = "omnesis:addon-load-gate";

const IDLE = 0;
const LOADING = 1;
const CLOSED = 2;

/**
 * Options for an {@link AddonSafeWorker}. `execArgv` is required, because the
 * gate's preload is appended to it. `eval` is refused: Node runs no `--import`
 * preload in a thread started from a string, so such a thread would have no gate.
 */
export type AddonSafeWorkerOptions = Omit<WorkerOptions, "eval" | "execArgv"> & {
  execArgv: string[];
  eval?: false;
};

const gates = new WeakMap<Worker, Int32Array>();
const running = new Set<Worker>();
let exitHookInstalled = false;

/**
 * A `Worker` whose thread never loads a native addon while it is being
 * stopped, and which this process never stops while it is loading one.
 * Use it for every worker thread in product code that runs a file;
 * this module's test holds that line.
 */
export class AddonSafeWorker extends Worker {
  constructor(filename: string | URL, options: AddonSafeWorkerOptions) {
    if ((options as WorkerOptions).eval) {
      throw new TypeError("AddonSafeWorker cannot run a string: its thread would have no gate");
    }
    const cell = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    // A new thread copies this thread's environment data when it is
    // constructed; the shared buffer inside the copy is the same memory.
    setEnvironmentData(GATE_KEY, cell);
    try {
      super(filename, {
        ...options,
        execArgv: [...options.execArgv, "--import", import.meta.url],
      });
    } finally {
      setEnvironmentData(GATE_KEY, undefined);
    }
    gates.set(this, new Int32Array(cell));
    running.add(this);
    this.once("exit", () => running.delete(this));
    if (!exitHookInstalled) {
      exitHookInstalled = true;
      process.on("exit", closeEveryGate);
    }
  }

  /** Stops the thread once it is not loading an addon. */
  override async terminate(): Promise<number> {
    const gate = gates.get(this);
    if (gate) await closeGate(gate);
    return super.terminate();
  }
}

async function closeGate(gate: Int32Array): Promise<void> {
  for (;;) {
    if (Atomics.compareExchange(gate, 0, IDLE, CLOSED) !== LOADING) return;
    const wait = Atomics.waitAsync(gate, 0, LOADING);
    if (wait.async) await wait.value;
  }
}

function closeGateNow(gate: Int32Array): void {
  while (Atomics.compareExchange(gate, 0, IDLE, CLOSED) === LOADING) {
    Atomics.wait(gate, 0, LOADING);
  }
}

/** On exit, Node stops every thread still running: let none be loading an addon. */
function closeEveryGate(): void {
  for (const worker of running) {
    const gate = gates.get(worker);
    if (gate) closeGateNow(gate);
  }
}

/** The thread's half: wrap `process.dlopen` so that every addon load passes the gate. */
function guardAddonLoads(gate: Int32Array): void {
  const dlopen = process.dlopen;
  let depth = 0;
  process.dlopen = function guardedDlopen(...args: Parameters<typeof process.dlopen>): void {
    if (depth === 0) {
      // A closed gate stays closed: the thread is being stopped, and the stop
      // ends this wait.
      while (Atomics.compareExchange(gate, 0, IDLE, LOADING) !== IDLE) {
        Atomics.wait(gate, 0, CLOSED);
      }
    }
    depth++;
    try {
      Reflect.apply(dlopen, process, args);
    } finally {
      depth--;
      if (depth === 0) {
        Atomics.store(gate, 0, IDLE);
        Atomics.notify(gate, 0);
      }
    }
  };
}

const GUARDED = Symbol.for("omnesis.addonLoadGate");

if (!isMainThread) {
  const cell = getEnvironmentData(GATE_KEY);
  const state = process as NodeJS.Process & { [GUARDED]?: true };
  if (cell instanceof SharedArrayBuffer && state[GUARDED] !== true) {
    state[GUARDED] = true;
    guardAddonLoads(new Int32Array(cell));
  }
}
