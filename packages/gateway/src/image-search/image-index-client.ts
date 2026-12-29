// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The main thread's handle on the image-index worker. The worker starts on the
 * first call and again after a crash; calls in flight when it dies fail, and
 * the next one starts a new worker, which reads its state back from the store.
 */

import { Worker } from "node:worker_threads";
import { createLogger, resolveWorkerEntry } from "@omnesis/core";
import { PendingRequest } from "../workers/pending-request.js";
import type {
  AsyncImageIndex,
  ImageIndexOperation,
  ImageIndexToMain,
  ImageIndexWorkerData,
  MainToImageIndex,
} from "../workers/image-index-protocol.js";

const log = createLogger("gateway:image-search");

/** Longer than reading a large index into memory on the first call takes. */
const CALL_TIMEOUT_MS = 120_000;

const OPERATIONS: readonly ImageIndexOperation[] = [
  "servingModel",
  "setServingModel",
  "counts",
  "pending",
  "store",
  "recordFailure",
  "pictureStored",
  "picturesDeleted",
  "search",
  "load",
  "forget",
  "forgetOthers",
];

export interface ImageIndexClient {
  readonly index: AsyncImageIndex;
  /**
   * Tell a running index about a change to the pictures. Without a running
   * worker there is nothing to tell: it reads the store when it starts.
   */
  notify(operation: "pictureStored" | "picturesDeleted", ...args: unknown[]): void;
  /** Stop the worker and free its memory until the next call. */
  rest(): Promise<void>;
  close(): Promise<void>;
}

export function createImageIndexClient(data: ImageIndexWorkerData): ImageIndexClient {
  const inflight = new Map<number, PendingRequest<unknown>>();
  let worker: Worker | null = null;
  let nextId = 1;
  let closed = false;

  const failAll = (message: string) => {
    for (const request of inflight.values()) request.fail(new Error(message));
    inflight.clear();
  };

  const start = (): Worker => {
    const entry = resolveWorkerEntry(
      "../workers/image-index-worker.ts",
      import.meta.url,
      "../workers/register-tsx.mjs",
    );
    const started = new Worker(entry.url, { execArgv: entry.execArgv, workerData: data });
    started.unref();
    started.on("message", (message: ImageIndexToMain) => {
      if (message.type === "log") {
        log.warn(message.message);
        return;
      }
      const request = inflight.get(message.id);
      inflight.delete(message.id);
      if (message.type === "result") request?.settle(message.value);
      else request?.fail(new Error(message.message));
    });
    started.on("error", (error) => log.warn(`Image index worker failed: ${error.message}`));
    started.on("exit", () => {
      if (worker !== started) return;
      worker = null;
      failAll("The image index worker stopped");
    });
    return started;
  };

  const call = (operation: ImageIndexOperation, args: unknown[]): Promise<unknown> => {
    if (closed) return Promise.reject(new Error("The image index is closed"));
    worker ??= start();
    const id = nextId++;
    const request = new PendingRequest<unknown>(CALL_TIMEOUT_MS, () => {
      inflight.delete(id);
      request.fail(new Error("The image index did not answer in time"));
    });
    inflight.set(id, request);
    const message: MainToImageIndex = { id, operation, args };
    worker.postMessage(message);
    return request.promise;
  };

  const index = Object.fromEntries(
    OPERATIONS.map((operation) => [operation, (...args: unknown[]) => call(operation, args)]),
  ) as unknown as AsyncImageIndex;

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
    rest: () => stop("The image index is resting"),
    close() {
      closed = true;
      return stop("The image index is closing");
    },
  };
}
