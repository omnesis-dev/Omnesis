// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Lists the kept pictures and how far each has come, off the gateway's main
// event loop: every row of the list is a read of its own from disk.

import { CaptionState } from "../image-captions/state.js";
import { servePreviewStoreWorker } from "./preview-store-worker.js";

servePreviewStoreWorker("image-captions", (db) => new CaptionState(db));
