// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** The main thread's handle on the image-index worker. */

import { createLogger } from "@omnesis/core";
import {
  createPreviewStoreWorkerClient,
  type AsyncOperations,
  type PreviewStoreWorkerClient,
  type PreviewStoreWorkerData,
} from "../workers/preview-store-worker-client.js";
import type { ImageIndex } from "./image-index.js";

const OPERATIONS = [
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
] as const;

export type ImageIndexClient = PreviewStoreWorkerClient<
  AsyncOperations<ImageIndex, (typeof OPERATIONS)[number]>
>;

export function createImageIndexClient(data: PreviewStoreWorkerData): ImageIndexClient {
  return createPreviewStoreWorkerClient({
    entry: "./image-index-worker.ts",
    name: "image index",
    operations: OPERATIONS,
    data,
    log: createLogger("gateway:image-search"),
  });
}
