// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { Trace } from "../dialogue-trace.mjs";

// Error strings are externally supplied. Retain only static annotation codes,
// counting item errors separately from the number of affected tool batches.
export const annotationError = z.enum([
  "invalid_args",
  "document_not_found",
  "citation_read_required",
  "document_lookup_failed",
  "other",
]);
export function annotationErrors(steps: Pick<Trace["steps"][number], "tool" | "errors">[]) {
  return steps.flatMap((step) =>
    step.tool === "annotate_many"
      ? step.errors.map((value) => annotationError.safeParse(value).data ?? "other")
      : [],
  );
}
