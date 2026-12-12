// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { storedSourceFilterSchema } from "../../access/scope-policy.js";

export const sourceFilterOptionsQuery = z.strictObject({
  /** A declared field's path, or `$people`. */
  field: z.string().min(1).max(256),
  q: z.string().max(256).optional(),
  parentId: z.string().min(1).max(512).optional(),
  device: z.string().min(1).max(512).optional(),
  cursor: z.string().min(1).max(8192).optional(),
  includeRelatedRefs: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});
export const sourceFilterPreviewBody = z.strictObject({ policy: storedSourceFilterSchema });
export const filterIdentifierCheckBody = z.strictObject({
  type: z.enum(["phone", "email", "domain"]),
  value: z.string().max(512),
});

export const sourceFilterUncheckedBody = z.strictObject({
  policy: storedSourceFilterSchema,
  after: z.string().min(1).max(1024).optional(),
  kind: z.enum(["all", "older", "unknown"]).optional(),
});
