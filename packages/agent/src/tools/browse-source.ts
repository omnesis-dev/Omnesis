// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { ToolHandle } from "../backend.js";
import type { SourceBrowsePort } from "./types.js";

export const browseSourceSchema = z
  .object({
    sourceId: z.string().min(1).max(512).optional(),
    field: z.string().min(1).max(512).optional(),
    deviceId: z.string().max(512).optional(),
    containerId: z.string().min(1).max(2_000).optional(),
    query: z.string().max(200).optional(),
    after: z.string().max(32_768).optional(),
    includeDescendants: z.boolean().default(true),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();

export function createBrowseSourceTool(port: SourceBrowsePort): ToolHandle {
  return {
    name: "browse_source",
    mutates: false,
    description:
      "Browse source-owned containers such as folders; containers need not be documents and cannot be found by document search. " +
      "Omit sourceId to discover sources and their container fields. Pass a sourceId and optional query to find named containers; use the returned field, deviceId and containerId to list their indexed documents. " +
      "Folders inside are included by default. Follow nextAfter with the same arguments until absent; a partial page is not a complete inventory. Fetch returned documentIds with fetch_many before citing their contents. READ-ONLY.",
    schema: browseSourceSchema,
    summarize: (args) =>
      typeof args === "object" &&
      args !== null &&
      "sourceId" in args &&
      typeof args.sourceId === "string"
        ? args.sourceId
        : "Source containers",
    async invoke(args, context) {
      const parsed = browseSourceSchema.safeParse(args);
      if (!parsed.success)
        return {
          kind: "error",
          code: "invalid_args",
          message: parsed.error.issues[0]?.message ?? "Invalid arguments.",
        };
      const data = await port.browse(parsed.data, context.abortSignal);
      return { kind: "structured", resultType: "source.browse", data };
    },
  };
}
