// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { bodyLimit } from "hono/body-limit";
import { notesRateLimiter } from "../../rate-limit.js";
import { BadRequestError, HttpError, ValidationError } from "../errors.js";
import { shareMetadata, shareRefresh } from "../schemas/notes.js";
import { scope } from "../scope.js";
import { credentialRateLimitKey, isLoopbackRequest } from "./admin/internals.js";
import type { RouteApp } from "./types.js";
import type { ShareService } from "../../shares/service.js";

const fileLimit = 32 * 1024 * 1024;
const tooLarge = () => new HttpError(413, "PAYLOAD_TOO_LARGE", "Shared files exceed 32 MiB");

export function mountShareRoutes(app: RouteApp, service: ShareService, canGrow?: () => void) {
  const limiter = notesRateLimiter();
  app.post(
    "/notes/share",
    scope.admin(),
    bodyLimit({
      maxSize: fileLimit + 4 * 1024 * 1024,
      onError: () => {
        throw tooLarge();
      },
    }),
    async (c) => {
      if (!isLoopbackRequest(c) && limiter.consume(credentialRateLimitKey(c)))
        throw new HttpError(429, "RATE_LIMITED", "Too many captures");
      canGrow?.();
      let form: FormData;
      let value: unknown;
      try {
        form = await c.req.formData();
        const note = form.get("note");
        if (typeof note !== "string") throw new Error();
        value = JSON.parse(note);
      } catch {
        throw new BadRequestError("Expected multipart data with a JSON note part");
      }
      const parsed = shareMetadata.safeParse(value);
      if (!parsed.success) throw new ValidationError("Invalid share", parsed.error.issues);
      const files = new Map<number, File>();
      let bytes = 0;
      for (const [index, item] of parsed.data.items.entries()) {
        if (item.kind !== "file") continue;
        const file = form.get(`item${index}`);
        if (!(file instanceof File) || file.size === 0)
          throw new BadRequestError("Missing or empty file");
        bytes += file.size;
        if (bytes > fileLimit) throw tooLarge();
        files.set(index, file);
      }
      if ([...form.keys()].length !== files.size + 1)
        throw new BadRequestError("Unexpected multipart fields");
      return c.json(await service.accept(parsed.data, files, c.get("auth").deviceId), 202);
    },
  );
  app.get("/notes/share/:id", scope.admin(), (c) =>
    c.json(service.receipt(c.req.param("id"), c.req.query("summary") === "1")),
  );
  app.post("/notes/share/:id/enrich", scope.admin(), bodyLimit({ maxSize: 1024 }), async (c) => {
    if (!isLoopbackRequest(c) && limiter.consume(credentialRateLimitKey(c)))
      throw new HttpError(429, "RATE_LIMITED", "Too many captures");
    const data = shareRefresh.safeParse(await c.req.json().catch(() => null));
    if (!data.success) throw new BadRequestError("Expected link index and enrichment mode");
    return c.json(await service.refresh(c.req.param("id"), data.data.index, data.data.enrich), 202);
  });
  app.get("/notes/share/:id/original/:index", scope.admin(), (c) => {
    const bytes = service.original(c.req.param("id"), Number(c.req.param("index")));
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  });
}
