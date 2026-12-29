// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The worker's end of `preview-store-worker-client.ts`: opens the preview
 * store and answers each message with the operation it names.
 */

import { parentPort, workerData } from "node:worker_threads";
import { openEncryptedSqlite } from "../sqlite-encryption.js";
import { deprioritizeBackgroundWorker } from "./worker-priority.js";
import type Database from "better-sqlite3";
import type {
  MainToPreviewStoreWorker,
  PreviewStoreWorkerData,
  PreviewStoreWorkerToMain,
} from "./preview-store-worker-client.js";

export function servePreviewStoreWorker(name: string, load: (db: Database.Database) => object) {
  if (!parentPort) throw new Error(`${name}-worker must run in a worker thread`);
  const port = parentPort;
  const init = workerData as PreviewStoreWorkerData;
  const post = (message: PreviewStoreWorkerToMain): void => port.postMessage(message);

  const db = openEncryptedSqlite(init.path, {
    key: init.keyHex ? Buffer.from(init.keyHex, "hex") : null,
    fileMustExist: true,
    migratePlaintext: false,
  });
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  const index = load(db) as Record<string, (...args: unknown[]) => unknown>;

  // The main event loop and the writer come first.
  deprioritizeBackgroundWorker(init.backgroundWorkerNice, name, (message) =>
    post({ type: "log", message }),
  );

  const fail = (id: number, error: unknown): void =>
    post({ type: "error", id, message: error instanceof Error ? error.message : String(error) });
  port.on("message", ({ id, operation, args }: MainToPreviewStoreWorker) => {
    try {
      const value = index[operation]!.apply(index, args);
      if (value instanceof Promise) {
        value.then(
          (settled: unknown) => post({ type: "result", id, value: settled }),
          (error: unknown) => fail(id, error),
        );
      } else post({ type: "result", id, value });
    } catch (error) {
      fail(id, error);
    }
  });
}
