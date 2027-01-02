// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The main thread's handle on a worker that holds its own connection to the
 * preview store. The worker starts on the first call and again after a crash;
 * calls in flight when it dies fail, and the next one starts a new worker,
 * which reads its state back from the store.
 */

import { resolveWorkerEntry, type Logger } from "@omnesis/core";
import { AddonSafeWorker } from "@omnesis/core/addon-safe-worker";
import { PendingRequest } from "./pending-request.js";
import type { Worker } from "node:worker_threads";

/** Longer than reading a large index into memory on the first call takes. */
const CALL_TIMEOUT_MS = 120_000;

/** Passed as `workerData` when the worker is spawned. */
export interface PreviewStoreWorkerData {
  /** Path of the preview store. */
  path: string;
  /** Its SQLCipher key as hex, absent when the store is not encrypted. */
  keyHex?: string;
  /** OS nice value the thread lowers itself to. */
  backgroundWorkerNice: number;
}

export interface MainToPreviewStoreWorker {
  id: number;
  operation: string;
  args: unknown[];
}

export type PreviewStoreWorkerToMain =
  | { type: "log"; message: string }
  | { type: "result"; id: number; value: unknown }
  | { type: "error"; id: number; message: string };

type Operation<T> = {
  [K in keyof T]: T[K] extends (...args: never[]) => unknown ? K : never;
}[keyof T];

/** The operations `K` of `T` as the main thread sees them: every one answers later. */
export type AsyncOperations<T, K extends Operation<T>> = {
  [P in K]: T[P] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never;
};

export interface PreviewStoreWorkerClient<Operations> {
  readonly index: Operations;
  /**
   * Tell a running worker about a change. Without one there is nothing to
   * tell: it reads the store when it starts.
   */
  notify(operation: keyof Operations & string, ...args: unknown[]): void;
  /** Stop the worker and free its memory until the next call. */
  rest(): Promise<void>;
  close(): Promise<void>;
}

export function createPreviewStoreWorkerClient<Operations>(opts: {
  /** The worker's module, beside this one. */
  entry: `./${string}.ts`;
  /** What the worker holds, in log lines and errors: "image index". */
  name: string;
  operations: ReadonlyArray<keyof Operations & string>;
  data: PreviewStoreWorkerData;
  log: Logger;
}): PreviewStoreWorkerClient<Operations> {
  const { name, log } = opts;
  const inflight = new Map<number, PendingRequest<unknown>>();
  let worker: Worker | null = null;
  let nextId = 1;
  let closed = false;

  const failAll = (message: string) => {
    for (const request of inflight.values()) request.fail(new Error(message));
    inflight.clear();
  };

  const start = (): Worker => {
    const entry = resolveWorkerEntry(opts.entry, import.meta.url, "./register-tsx.mjs");
    const started = new AddonSafeWorker(entry.url, {
      execArgv: entry.execArgv,
      workerData: opts.data,
    });
    started.unref();
    started.on("message", (message: PreviewStoreWorkerToMain) => {
      if (message.type === "log") {
        log.warn(message.message);
        return;
      }
      const request = inflight.get(message.id);
      inflight.delete(message.id);
      if (message.type === "result") request?.settle(message.value);
      else request?.fail(new Error(message.message));
    });
    started.on("error", (error) => log.warn(`The ${name} worker failed: ${error.message}`));
    started.on("exit", () => {
      if (worker !== started) return;
      worker = null;
      failAll(`The ${name} worker stopped`);
    });
    return started;
  };

  const call = (operation: string, args: unknown[]): Promise<unknown> => {
    if (closed) return Promise.reject(new Error(`The ${name} is closed`));
    worker ??= start();
    const id = nextId++;
    const request = new PendingRequest<unknown>(CALL_TIMEOUT_MS, () => {
      inflight.delete(id);
      request.fail(new Error(`The ${name} did not answer in time`));
    });
    inflight.set(id, request);
    const message: MainToPreviewStoreWorker = { id, operation, args };
    worker.postMessage(message);
    return request.promise;
  };

  const index = Object.fromEntries(
    opts.operations.map((operation) => [operation, (...args: unknown[]) => call(operation, args)]),
  ) as Operations;

  const stop = async (message: string) => {
    const running = worker;
    worker = null;
    failAll(message);
    await running?.terminate();
  };

  return {
    index,
    notify(operation, ...args) {
      if (worker) call(operation, args).catch(() => {});
    },
    rest: () => stop(`The ${name} is resting`),
    close() {
      closed = true;
      return stop(`The ${name} is closing`);
    },
  };
}
