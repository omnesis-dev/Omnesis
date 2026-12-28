// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `search_documents` — the agent's workhorse retrieval tool.
 *
 * Takes a natural-language query plus optional structural filters, runs it
 * through the gateway's `SearchPipeline` (via `SearchPort`), and returns the
 * top-N compact `DocRef`s as a `search.results` tool result.
 *
 * The agent should describe what it's looking for in plain text *before*
 * calling this tool — the renderer surfaces the `intent` and `query`
 * inline so a demo audience can follow along.
 */

import { z } from "zod";
import { CAPTION_LABEL, type ToolResult } from "@omnesis/core";
import { cappedLimit } from "./limit.js";

import { UnsupportedSearchFilterError, type SearchPort } from "./types.js";

import type { ToolContext, ToolHandle } from "../backend.js";

/** Told to the model wherever it can search documents. */
export const IMAGE_SEARCH_HINT =
  "When the user has image search on, photos and picture attachments are also " +
  'found by what they show: to look for one, describe the scene ("red bicycle"). ' +
  "When the user asks for a picture (a photo, a screenshot, an image), set " +
  "filters.imagesOnly, which returns nothing but pictures; leave it out of every other " +
  "search, and search again without it when no picture answers. " +
  `Text opening with "${CAPTION_LABEL}", in a hit's snippet or as \`imageDescription\` ` +
  "on a hit or a linked document, is a model's description of the picture, which can be " +
  "wrong; on a linked document it is only the start.";

/**
 * Build the `search_documents` argument schema. A fresh instance per call so
 * each tool owns its own schema object.
 */
export function buildSearchDocumentsArgsSchema() {
  const args = z.object({
    query: z
      .string()
      .max(1024)
      .describe(
        "Search query in the gateway's search syntax. Supports operators like " +
          "from:NAME, to:NAME, source:TYPE, after:DATE, before:DATE, and plain " +
          "free text. after:/before: filter by when a document was written, not by " +
          "the date it is about. The pipeline handles tokenization, BM25, and vectors.",
      ),
    filters: z
      .object({
        sourceIds: z.array(z.string()).optional(),
        documentTypes: z.array(z.string()).optional(),
        dateFrom: z
          .string()
          .describe(
            "Keep documents written, sent or recorded on or after this date (YYYY-MM-DD). " +
              "It is the document's own date, not the date it is about.",
          )
          .optional(),
        dateTo: z
          .string()
          .describe(
            "Keep documents written, sent or recorded on or before this date (YYYY-MM-DD). " +
              "It is the document's own date, not the date it is about.",
          )
          .optional(),
        imagesOnly: z
          .boolean()
          .describe(
            "Return only documents that are pictures: photos, screenshots and image files. " +
              "They still match by their text, their description or what they show. With an " +
              "empty query, lists the newest ones.",
          )
          .optional(),
      })
      .optional(),
    limit: cappedLimit(50).optional(),
  });
  return args.refine(({ query, filters }) => query.length > 0 || filters?.imagesOnly === true, {
    path: ["query"],
    message: "query must not be empty, except with filters.imagesOnly",
  });
}

/**
 * The argument schema. Exported for consumers that need the shape (type
 * inference, tests); `createSearchDocumentsTool` builds its own instance.
 */
export const searchDocumentsArgsSchema = buildSearchDocumentsArgsSchema();

export type SearchDocumentsArgs = z.infer<typeof searchDocumentsArgsSchema>;

export interface SearchToolDeps {
  port: SearchPort;
  /** Default limit when the model omits one. */
  defaultLimit?: number;
}

export function createSearchDocumentsTool(deps: SearchToolDeps): ToolHandle {
  const defaultLimit = deps.defaultLimit ?? 8;
  const schema = buildSearchDocumentsArgsSchema();

  return {
    name: "search_documents",
    description:
      "Search the user's indexed documents (email, chat, notes, calendar, files) " +
      "by free-text query plus optional filters. Returns the most relevant " +
      "documents with brief snippets — call fetch_document to read a full " +
      "body. Prefer one specific search over many broad ones. " +
      IMAGE_SEARCH_HINT,
    schema,
    summarize(args: unknown): string | undefined {
      if (!args || typeof args !== "object") return undefined;
      const a = args as Record<string, unknown>;
      if (typeof a.query !== "string") return undefined;
      const extras: string[] = [];
      if ((a.filters as { imagesOnly?: unknown } | undefined)?.imagesOnly === true) {
        extras.push("pictures only");
      }
      if (typeof a.limit === "number") extras.push(`limit=${a.limit}`);
      if (extras.length === 0) return a.query;
      return a.query ? `${a.query} (${extras.join(", ")})` : extras.join(", ");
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
      const args = parsed.data;
      try {
        const r = await deps.port.search(
          {
            query: args.query,
            filters: args.filters,
            limit: args.limit ?? defaultLimit,
            currentConversationId: ctx.sessionId,
            ...(ctx.timeZone ? { timeZone: ctx.timeZone } : {}),
          },
          ctx.abortSignal,
        );
        return {
          kind: "search.results",
          query: r.query,
          durationMs: r.durationMs,
          candidates: r.totalCandidates,
          ...(r.coverage ? { coverage: r.coverage } : {}),
          ...(r.note ? { note: r.note } : {}),
          results: [...r.results],
        };
      } catch (err) {
        if (err instanceof UnsupportedSearchFilterError) {
          return { kind: "error", code: "unsupported_filter", message: err.message };
        }
        return {
          kind: "error",
          code: "search_failed",
          message: (err as Error).message ?? "search failed",
        };
      }
    },
  };
}
