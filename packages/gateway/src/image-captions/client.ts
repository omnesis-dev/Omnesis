// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** The main thread's handle on the image-captions worker. */

import { createLogger } from "@omnesis/core";
import {
  createPreviewStoreWorkerClient,
  type AsyncOperations,
  type PreviewStoreWorkerClient,
  type PreviewStoreWorkerData,
} from "../workers/preview-store-worker-client.js";
import type { CaptionState } from "./state.js";

const OPERATIONS = ["pictures"] as const;

export type CaptionStateClient = PreviewStoreWorkerClient<
  AsyncOperations<CaptionState, (typeof OPERATIONS)[number]>
>;

export function createCaptionStateClient(data: PreviewStoreWorkerData): CaptionStateClient {
  return createPreviewStoreWorkerClient({
    entry: "./image-captions-worker.ts",
    name: "picture list",
    operations: OPERATIONS,
    data,
    log: createLogger("gateway:image-captions"),
  });
}
