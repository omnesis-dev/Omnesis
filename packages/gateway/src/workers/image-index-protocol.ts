// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ImageIndex } from "../image-search/image-index.js";

/** Passed as `workerData` when the image-index worker is spawned. */
export interface ImageIndexWorkerData {
  /** Path of the preview store. */
  path: string;
  /** Its SQLCipher key as hex, absent when the store is not encrypted. */
  keyHex?: string;
  /** OS nice value the thread lowers itself to. */
  backgroundWorkerNice: number;
}

/** The {@link ImageIndex} operations the main thread may ask for. */
export type ImageIndexOperation =
  | "servingModel"
  | "setServingModel"
  | "counts"
  | "pending"
  | "store"
  | "recordFailure"
  | "pictureStored"
  | "picturesDeleted"
  | "search"
  | "load"
  | "forget"
  | "forgetOthers";

export interface MainToImageIndex {
  id: number;
  operation: ImageIndexOperation;
  args: unknown[];
}

export type ImageIndexToMain =
  | { type: "log"; message: string }
  | { type: "result"; id: number; value: unknown }
  | { type: "error"; id: number; message: string };

/** {@link ImageIndex} as the main thread sees it: every operation answers later. */
export type AsyncImageIndex = {
  [K in ImageIndexOperation]: (
    ...args: Parameters<ImageIndex[K]>
  ) => Promise<Awaited<ReturnType<ImageIndex[K]>>>;
};
