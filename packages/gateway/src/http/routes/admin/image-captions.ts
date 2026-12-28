// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Image descriptions for the owner: how far along they are, and writing them again. */

import { z } from "zod";
import { ConflictError } from "../../errors.js";
import { scope } from "../../scope.js";
import { validateQuery } from "../../validate.js";
import type { ImageCaptionService } from "../../../image-captions/service.js";
import type { RouteApp } from "../types.js";

/** Every picture, or only those the model could not describe. */
const which = z.object({ only: z.literal("failed").optional() }).strict();

export function mountImageCaptionRoutes(
  app: RouteApp,
  imageCaptions: ImageCaptionService,
  enabled: () => boolean,
): void {
  // While Image Understanding is off these routes do not exist.
  app.use("/admin/image-captions/*", async (c, next) => (enabled() ? next() : c.notFound()));

  app.get("/admin/image-captions", scope.admin(), (c) => c.json(imageCaptions.details()));

  app.post("/admin/image-captions/redescribe", scope.admin(), validateQuery(which), (c) => {
    if (imageCaptions.status().state === "off") {
      throw new ConflictError("Choose an image description model first.");
    }
    if (c.req.valid("query").only === "failed") imageCaptions.retryFailed();
    else imageCaptions.redescribe();
    return c.json(imageCaptions.details(), 202);
  });
}
