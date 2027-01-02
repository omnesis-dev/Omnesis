// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `fetch_many` — pull the full bodies of several documents in ONE model
 * round-trip. Wraps the singular `fetch_document` tool so each child reuses its
 * validation, port call, and `document` shaping; children run concurrently and
 * stream per-child progress so each fetch card animates live.
 */

import { z } from "zod";

import { firstDocumentBudget } from "../tool-result-budget.js";
import { runBatch, BATCH_MAX_ITEMS, type BatchChild } from "./batch.js";
import {
  createFetchDocumentTool,
  documentPagingNote,
  fetchDocumentArgsSchema,
  type FetchDocumentToolDeps,
} from "./fetch-document.js";
import { CAPTION_NOTE } from "./caption.js";
import type { ToolResult } from "@omnesis/core";

import type { ToolContext, ToolHandle } from "../backend.js";

export function createFetchManyTool(deps: FetchDocumentToolDeps): ToolHandle {
  const singular = createFetchDocumentTool(deps);
  const schema = z.object({
    documents: z
      .array(fetchDocumentArgsSchema)
      .min(1)
      .max(BATCH_MAX_ITEMS)
      .describe(
        "One or more documents to fetch concurrently. Batch every body you " +
          "need into a single call rather than fetching one at a time. Each " +
          "entry takes the same fields as a single fetch (documentId, optional " +
          "includeNeighbors, contentOffset and maxContentChars).",
      ),
  });
  return {
    name: "fetch_many",
    get description() {
      return (
        "Fetch the full bodies of SEVERAL previously surfaced documents at once, " +
        "concurrently, in one round-trip. Put each documentId in `documents`. " +
        "Returns one document (or error) per entry in order. Only fetch the hits " +
        "likely to answer the question, not every candidate." +
        (deps.port.supportsKnowledgeAliases
          ? " documentId also accepts wiki:<pageId> links from maintained context. Copy a wiki:<pageId> alias only from an actual wiki link. knowledgeContext separates claim provenance from navigation; its returned documentIds are opaque corpus IDs: copy them exactly, without adding wiki: or any other prefix. Use search when a page is unavailable."
          : "") +
        (deps.imageUnderstanding?.() ? CAPTION_NOTE : "") +
        documentPagingNote(deps.defaultMaxContentChars)
      );
    },
    schema,
    summarize(args: unknown): string | undefined {
      const d = (args as { documents?: unknown[] } | null)?.documents;
      if (!Array.isArray(d) || d.length === 0) return undefined;
      const first = (d[0] as { documentId?: string }).documentId;
      return d.length === 1 ? first?.slice(0, 24) : `${d.length} documents`;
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
      const children: BatchChild<unknown>[] = parsed.data.documents.map((d) => ({
        args: d,
        summary: singular.summarize?.(d) ?? String((d as { documentId?: string }).documentId ?? ""),
      }));
      // A batch can request different spans of the same document. The host
      // must know which position survived, independently of completion order.
      const deliver = ctx.deliverDocumentRead;
      const limit = ctx.structuredReadDelivery?.maxCharacters;
      const first =
        deps.defaultMaxContentChars !== undefined &&
        limit !== undefined &&
        Number.isFinite(limit) &&
        !ctx.knowledgeFocus &&
        !ctx.recallSnippets
          ? createFetchDocumentTool(deps, firstDocumentBudget(limit, children.length))
          : singular;
      const items = await runBatch("fetch_document", children, ctx, (a, index) =>
        (index === 0 ? first : singular).invoke(
          a,
          deliver
            ? { ...ctx, deliverDocumentRead: (id, commit) => deliver(id, commit, index) }
            : ctx,
        ),
      );
      return { kind: "document.batch", items } as ToolResult;
    },
  };
}
