// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Image search for the owner: how far along it is, what the kept small copies
 * take per source, and embedding them all again.
 */

import { ConflictError } from "../../errors.js";
import { scope } from "../../scope.js";
import type { ImageSearchService } from "../../../image-search/service.js";
import type { RouteApp } from "../types.js";

export function mountImageSearchRoutes(app: RouteApp, imageSearch: ImageSearchService): void {
  app.get("/admin/image-search", scope.admin(), (c) =>
    c.json({ ...imageSearch.status(), sources: imageSearch.usageBySource() }),
  );

  app.post("/admin/image-search/reembed", scope.admin(), (c) => {
    if (imageSearch.status().state === "off") {
      throw new ConflictError("Choose an image search model first.");
    }
    imageSearch.reembed();
    return c.json({ started: true }, 202);
  });
}
