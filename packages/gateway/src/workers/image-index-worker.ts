// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Holds the image index off the gateway's main event loop: a search compares
// the query with every picture's vector, and listing what still needs a vector
// reads pictures from disk.

import { parentPort, workerData } from "node:worker_threads";
import { openEncryptedSqlite } from "../sqlite-encryption.js";
import { ImageIndex } from "../image-search/image-index.js";
import { deprioritizeBackgroundWorker } from "./worker-priority.js";
import type {
  ImageIndexToMain,
  ImageIndexWorkerData,
  MainToImageIndex,
} from "./image-index-protocol.js";

if (!parentPort) throw new Error("image-index-worker must run in a worker thread");

const port = parentPort;
const init = workerData as ImageIndexWorkerData;
const post = (message: ImageIndexToMain): void => port.postMessage(message);

const db = openEncryptedSqlite(init.path, {
  key: init.keyHex ? Buffer.from(init.keyHex, "hex") : null,
  fileMustExist: true,
  migratePlaintext: false,
});
db.pragma("synchronous = NORMAL");
db.pragma("busy_timeout = 5000");
const index = new ImageIndex(db);

// People wait on searches, but the main event loop and the writer come first.
deprioritizeBackgroundWorker(init.backgroundWorkerNice, "image-index", (message) =>
  post({ type: "log", message }),
);

port.on("message", ({ id, operation, args }: MainToImageIndex) => {
  try {
    const run = index[operation] as (...args: unknown[]) => unknown;
    post({ type: "result", id, value: run.apply(index, args) });
  } catch (error) {
    post({ type: "error", id, message: error instanceof Error ? error.message : String(error) });
  }
});
