// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Finds the kept pictures that are the same one, off the gateway's main event
// loop: every new picture is decoded and compared with the others.

import { SamePictureIndex } from "../same-picture/same-picture-index.js";
import { servePreviewStoreWorker } from "./preview-store-worker.js";
import type { PicturePixelReader } from "@omnesis/attachments";

let reader: Promise<PicturePixelReader | null> | undefined;

servePreviewStoreWorker(
  "same-picture",
  (db) =>
    new SamePictureIndex(
      db,
      () =>
        (reader ??= import("@omnesis/attachments").then((module) =>
          module.loadPicturePixelReader(),
        )),
    ),
);
