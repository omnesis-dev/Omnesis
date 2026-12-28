// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `annotate_many` — record several document citations in ONE model round-trip.
 * Wraps the singular `annotate` tool so each child reuses its ref resolution
 * and `annotate.recorded` shaping. `annotate` is a SILENT tool (no card): the
 * session synthesises one `agent.citation` event per child result, so the
 * Citations drawer and Timeline fill exactly as they do for singular annotate.
 */

import { z } from "zod";

import { runBatch, BATCH_MAX_ITEMS, type BatchChild } from "./batch.js";
import { annotateArgsSchema, createAnnotateTool, type AnnotateToolDeps } from "./annotate.js";
import type { ToolResult } from "@omnesis/core";

import type { ToolContext, ToolHandle } from "../backend.js";

function batchSchema(item = annotateArgsSchema) {
  return z.object({
    annotations: z
      .array(item)
      .min(1)
      .max(BATCH_MAX_ITEMS)
      .describe(
        "One or more documents to cite at once. Batch every citation for this " +
          "answer into a single call rather than annotating one at a time. Each " +
          "entry takes the same fields as a single annotate (documentId, " +
          "optional quote/quoteAuthor/note).",
      ),
  });
}

// The gateway opts into these descriptions only on turns that can receive
// opened originals. The existing handler, read ledger and validator remain
// authoritative, including the per-item version check on every citation.
export function ownerRecallCitations() {
  const documentId = annotateArgsSchema.shape.documentId.describe(
    "Canonical documentId of this passage from a current read (including knowledge_recall), Open originals or the source link on its OPEN row. Strip source: only. Use cite_record for an addressable SQL row.",
  );
  return {
    schema: batchSchema(annotateArgsSchema.extend({ documentId })),
    description:
      "Record all supporting citations in one batch for the Timeline. Open originals and OPEN bodies in Brain highlights already count as reads this turn. Copy a continuous quote from each body with its own ID. Fetch unopened leads first. Cite a read wiki for what its answerPolicy permits. Retry only failed items. Acceptance confirms a read, not the meaning of the quote.",
  };
}

export function createAnnotateManyTool(deps: AnnotateToolDeps): ToolHandle {
  const singular = createAnnotateTool(deps);
  const schema = batchSchema();
  return {
    name: "annotate_many",
    description:
      "Cite SEVERAL documents that informed your answer at once, in one " +
      "round-trip. Put each citation in `annotations` (documentId + optional " +
      "quote/note). Returns one recorded citation or actionable error per item, " +
      "in order. Correct any invalid documentId and retry it before answering; " +
      "only validated documents become Timeline entries and Citations-drawer cards." +
      (deps.port.requiresCitationRead
        ? " Cite only current documents explicitly fetched this turn. Batch unread IDs with fetch_many first; a fetched wiki can be cited directly without opening every source. Partial body reads require an exact quote from the observed span. A citation records observation, not semantic verification."
        : ""),
    schema,
    summarize(args: unknown): string | undefined {
      const a = (args as { annotations?: unknown[] } | null)?.annotations;
      if (!Array.isArray(a) || a.length === 0) return undefined;
      return a.length === 1 ? singular.summarize?.(a[0]) : `${a.length} citations`;
    },
    async invoke(rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
      const parsed = schema.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          kind: "error",
          code: "invalid_args",
          message: parsed.error.issues[0]?.message ?? "invalid arguments",
        };
      }
      const children: BatchChild<unknown>[] = parsed.data.annotations.map((a) => ({
        args: a,
        summary: singular.summarize?.(a),
      }));
      const items = await runBatch("annotate", children, ctx, (a) => singular.invoke(a, ctx));
      return { kind: "annotate.batch", items } as ToolResult;
    },
  };
}
