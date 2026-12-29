// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Holds the image index off the gateway's main event loop: a search compares
// the query with every picture's vector, and listing what still needs a vector
// reads pictures from disk.

import { ImageIndex } from "../image-search/image-index.js";
import { servePreviewStoreWorker } from "./preview-store-worker.js";

servePreviewStoreWorker("image-index", (db) => new ImageIndex(db));
