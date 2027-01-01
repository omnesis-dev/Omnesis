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
  "A hit's source says where its picture came from: when the user names a place, such " +
  "as their phone's photos or a chat, and the picture is from another, never present it " +
  "as from there. When that place has no match but another does, say so, show that " +
  "picture and name where it is from. " +
  `Text opening with "${CAPTION_LABEL}", in a hit's snippet or as \`imageDescription\` ` +
  "on a hit or a linked document, is a model's description of the picture, which can be " +
  "wrong; on a linked document it is only the start.";

const QUERY_DESCRIPTION =
  "Search query in the gateway's search syntax. Supports operators like " +
  "from:NAME, to:NAME, source:TYPE, after:DATE, before:DATE, and plain " +
  "free text. after:/before: filter by when a document was written, not by " +
  "the date it is about. The pipeline handles tokenization, BM25, and vectors.";

function searchFilterFields() {
  return {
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
  };
}

/**
 * Build the `search_documents` argument schema. A fresh instance per call so
 * each tool owns its own schema object.
 */
export function buildSearchDocumentsArgsSchema() {
  return z.object({
    query: z.string().min(1).max(1024).describe(QUERY_DESCRIPTION),
    filters: z.object(searchFilterFields()).optional(),
    limit: cappedLimit(50).optional(),
  });
}

/** The same with `filters.imagesOnly`, for a caller with Image Understanding on. */
function buildPictureSearchArgsSchema() {
  const args = z.object({
    query: z.string().max(1024).describe(QUERY_DESCRIPTION),
    filters: z
      .object({
        ...searchFilterFields(),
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

/** The schema that applies now: a switch in Omnesis Lab can change it between calls. */
export function searchArgsSchemas(
  imageUnderstanding: (() => boolean) | undefined,
): () => z.ZodType<PictureSearchArgs> {
  const plain = buildSearchDocumentsArgsSchema();
  const pictures = buildPictureSearchArgsSchema();
  return () => (imageUnderstanding?.() ? pictures : plain);
}

type PictureSearchArgs = z.infer<ReturnType<typeof buildPictureSearchArgsSchema>>;

/**
 * The argument schema. Exported for consumers that need the shape (type
 * inference, tests); `createSearchDocumentsTool` builds its own instance.
 */
export const searchDocumentsArgsSchema = buildSearchDocumentsArgsSchema();

export type SearchDocumentsArgs = z.infer<typeof searchDocumentsArgsSchema>;

export interface SearchToolDeps {
  port: SearchPort;
  /** Whether Image Understanding is on; absent means off. */
  imageUnderstanding?: () => boolean;
  /** Default limit when the model omits one. */
  defaultLimit?: number;
}

export function createSearchDocumentsTool(deps: SearchToolDeps): ToolHandle {
  const defaultLimit = deps.defaultLimit ?? 8;
  const schema = searchArgsSchemas(deps.imageUnderstanding);

  return {
    name: "search_documents",
    get description() {
      return (
        "Search the user's indexed documents (email, chat, notes, calendar, files) " +
        "by free-text query plus optional filters. Returns the most relevant " +
        "documents with brief snippets — call fetch_document to read a full " +
        "body. Prefer one specific search over many broad ones." +
        (deps.imageUnderstanding?.() ? ` ${IMAGE_SEARCH_HINT}` : "")
      );
    },
    get schema() {
      return schema();
    },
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
      const parsed = schema().safeParse(rawArgs);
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
            ...(ctx.omitKnowledge ? { omitKnowledge: true } : {}),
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
          ...(r.sources?.length ? { sources: r.sources } : {}),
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
