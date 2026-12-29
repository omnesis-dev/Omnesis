// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** The main thread's handle on the same-picture worker. */

import { createLogger } from "@omnesis/core";
import {
  createPreviewStoreWorkerClient,
  type AsyncOperations,
  type PreviewStoreWorkerClient,
  type PreviewStoreWorkerData,
} from "../workers/preview-store-worker-client.js";
import type { SamePictureIndex } from "./same-picture-index.js";

const OPERATIONS = [
  "pending",
  "compare",
  "settle",
  "linkedDocuments",
  "unsettle",
  "counts",
] as const;

export type SamePictureClient = PreviewStoreWorkerClient<
  AsyncOperations<SamePictureIndex, (typeof OPERATIONS)[number]>
>;

export function createSamePictureClient(data: PreviewStoreWorkerData): SamePictureClient {
  return createPreviewStoreWorkerClient({
    entry: "./same-picture-worker.ts",
    name: "same-picture index",
    operations: OPERATIONS,
    data,
    log: createLogger("gateway:same-picture"),
  });
}
