// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Image search for the owner: how far along it is, what the kept small copies
 * take per source and deleting them, the sources whose older pictures can be
 * read again, and embedding every copy again.
 */

import { BadRequestError, ConflictError } from "../../errors.js";
import { scope } from "../../scope.js";
import type { ImageSearchService } from "../../../image-search/service.js";
import type { DocumentPreviewService } from "../../../previews/service.js";
import type { OlderPictures } from "../../services/source-content-passes.js";
import type { RouteApp } from "../types.js";

export function mountImageSearchRoutes(
  app: RouteApp,
  imageSearch: ImageSearchService,
  enabled: () => boolean,
  olderPictures: () => OlderPictures[],
  previews: DocumentPreviewService | undefined,
): void {
  // While Image Understanding is off these routes do not exist.
  app.use("/admin/image-search/*", async (c, next) => (enabled() ? next() : c.notFound()));

  app.get("/admin/image-search", scope.admin(), (c) =>
    c.json({
      ...imageSearch.status(),
      sources: imageSearch.usageBySource(),
      olderPictures: olderPictures(),
      // Tells a client that the route below exists.
      deletesCopies: previews !== undefined,
    }),
  );

  // `DELETE /documents/previews` lets a phone or a collector delete only what
  // it sent itself. This one is the owner deciding, from whichever device.
  app.delete("/admin/image-search/copies", scope.admin(), async (c) => {
    const sourceId = c.req.query("sourceId");
    if (!sourceId) throw new BadRequestError("sourceId is required");
    if (!previews) throw new ConflictError("This gateway keeps no small copies.");
    return c.json({ deleted: await previews.deleteAllForSource(sourceId) });
  });

  app.post("/admin/image-search/reembed", scope.admin(), (c) => {
    if (imageSearch.status().state === "off") {
      throw new ConflictError("Choose an image search model first.");
    }
    imageSearch.reembed();
    return c.json({ started: true }, 202);
  });
}
