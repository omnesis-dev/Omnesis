// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Image descriptions for the owner: how far along they are, and writing them all again. */

import { ConflictError } from "../../errors.js";
import { scope } from "../../scope.js";
import type { ImageCaptionService } from "../../../image-captions/service.js";
import type { RouteApp } from "../types.js";

export function mountImageCaptionRoutes(app: RouteApp, imageCaptions: ImageCaptionService): void {
  app.get("/admin/image-captions", scope.admin(), (c) => c.json(imageCaptions.details()));

  app.post("/admin/image-captions/redescribe", scope.admin(), (c) => {
    if (imageCaptions.status().state === "off") {
      throw new ConflictError("Choose an image description model first.");
    }
    imageCaptions.redescribe();
    return c.json(imageCaptions.details(), 202);
  });
}
