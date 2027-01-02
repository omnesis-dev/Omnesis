// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `fetch_document` — pull the full body of a document the agent already
 * surfaced via context or another retrieval tool.
 *
 * The agent uses this when a snippet isn't enough — usually one or two times
 * per turn, on the most relevant hits. The returned `document` payload is
 * opaque to the protocol; the gateway side wraps the stored `Document`
 * struct verbatim so the portal renderer can paint a source-shaped card.
 */

import { z } from "zod";

import { fitKnowledgeContext, serializeToolResultForModel } from "../tool-result-text.js";
import { instantSafeEnd } from "../local-times.js";
import { CAPTION_NOTE } from "./caption.js";
import type { ToolResult } from "@omnesis/core";

import type { ToolContext, ToolHandle } from "../backend.js";
import type { CitationReads } from "./citation-reads.js";
import type { DocumentPort, DocumentPortResult } from "./types.js";

type DocumentResult = Extract<ToolResult, { kind: "document" }>;

/** A focused owner read is exactly one slot of fetch_many. Choose a
 * smaller authorized overlay before staging its proof. Keep the body and
 * the original full/partial receipt intact. Local time affects the fit. */
function fitFocusedRead(ctx: ToolContext, read: DocumentPortResult, item: DocumentResult) {
  const limit = ctx.structuredReadDelivery?.maxCharacters;
  if (
    !ctx.knowledgeFocus ||
    !item.document.knowledgeContext ||
    typeof item.document.knowledgeContext !== "object" ||
    !read.smallerKnowledgeViews ||
    !read.readSnapshot ||
    limit === undefined ||
    !Number.isFinite(limit) ||
    (item.document.content?.length ?? 0) > limit
  )
    return { read, item };
  const fits = fitKnowledgeContext(item, limit, ctx.timeZone);
  if (!fits || fits(item.document.knowledgeContext)) return { read, item };
  for (const choice of read.smallerKnowledgeViews()) {
    if (!fits(choice.context)) continue;
    const document = { ...item.document, knowledgeContext: choice.context };
    const reduced = { ...item, document };
    // The complete set of qualified statements survives together or the
    // reduced view is navigation only. Never grant a partial selection.
    const snapshot = choice.keepFocusedProof
      ? read.readSnapshot
      : { ...read.readSnapshot, focusedAuthorities: undefined };
    return {
      item: reduced,
      read: {
        ...read,
        document,
        readSnapshot: snapshot,
      },
    };
  }
  // The ordinary transport will cut this read and discard its receipt.
  return { read, item };
}

export const fetchDocumentArgsSchema = z.object({
  documentId: z
    .string()
    .min(1)
    .describe(
      "Opaque documentId supplied in authorized context or returned by a retrieval tool. " +
        "Copy it exactly; do not add a prefix. An alias is allowed only when explicitly supported by this tool description.",
    ),
  contentOffset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Optional character offset for a bounded body read; use with maxContentChars."),
  maxContentChars: z
    .number()
    .int()
    .min(1)
    .max(65536)
    .optional()
    .describe(
      "Optional body character limit. Partial reads can be cited only with an exact quote from the returned span; fetch another span when needed.",
    ),
  includeNeighbors: z
    .boolean()
    .optional()
    .describe(
      "When true, also returns the documents that link to and from this one. " +
        "Useful for tracing the reference graph (an email's attached PDF, a " +
        "page's child pages).",
    ),
});

export type FetchDocumentArgs = z.infer<typeof fetchDocumentArgsSchema>;

export interface FetchDocumentToolDeps {
  port: DocumentPort;
  /** Whether Image Understanding is on, so a document can carry a `caption`; absent means off. */
  imageUnderstanding?: () => boolean;
  citationReads?: CitationReads;
  /**
   * Body characters returned when a call names no `maxContentChars`. Unset
   * returns the whole body. A host whose sessions run long tool loops sets it
   * so one read cannot fill the model's context; longer bodies are paged.
   */
  defaultMaxContentChars?: number;
}

/** How the model pages a body longer than the default read, for tool descriptions. */
export function documentPagingNote(maxChars: number | undefined): string {
  return maxChars === undefined
    ? ""
    : ` Read up to ${maxChars} body characters by default. The reply limit can shorten a page. Follow contentRange.nextOffset by fetching again with contentOffset set to nextOffset. Stop paging forward at endOfDocument. A final page alone does not cover earlier gaps.`;
}

// A chunk is a position hint. Find a distinctive literal passage on the
// current read, or keep the normal first page. Bound the amount of text a
// tool call can scan, including repeated lines or giant single-line bodies.
function locatePassage(text: string, limit: number, snippet?: string): number {
  if (!snippet || text.length <= limit || limit < 256) return 0;
  // A matching chunk can fill the read. Dropping its tail loses a late
  // correction and can make different sections look identical.
  const anchor = snippet.slice(0, Math.min(2048, limit)).trim();
  if (anchor.length < 24) return 0;
  const prefix = text.slice(0, 262144);
  let literal = anchor;
  let match = prefix.indexOf(literal);
  if (match < 0) {
    // Later whitespace can be normalized during indexing. Keep the
    // original position hint only when its prefix is itself distinctive.
    literal = anchor.slice(0, Math.min(1400, Math.floor(limit * 0.75))).trimEnd();
    if (literal.length < 24 || literal === anchor) return 0;
    match = prefix.indexOf(literal);
  }
  if (match < 0 || prefix.indexOf(literal, match + 1) >= 0) return 0;
  const desired = Math.max(
    0,
    Math.min(text.length - limit, match - Math.floor((limit - anchor.length) / 2)),
  );
  const offset = instantSafeEnd(text, 0, desired);
  return offset > 0 && /[\uDC00-\uDFFF]/.test(text[offset]!) ? offset - 1 : offset;
}

export function createFetchDocumentTool(
  deps: FetchDocumentToolDeps,
  replyBudget?: number,
): ToolHandle {
  return {
    name: "fetch_document",
    get description() {
      return (
        "Fetch the full body of a previously surfaced document. Returns the " +
        "document plus, if asked, its neighbors in the reference graph. Call " +
        "this when a search snippet is insufficient — don't fetch every " +
        "candidate, only the ones likely to answer the question." +
        (deps.port.supportsKnowledgeAliases
          ? " Also accepts wiki:<pageId> links from maintained context. Copy a wiki:<pageId> alias only from an actual wiki link. A knowledgeContext overlay separates claim provenance from navigation; its returned documentIds are opaque corpus IDs: copy them exactly into fetch tools, without adding wiki: or any other prefix. Missing or stale projections are unavailable, so use search instead."
          : "") +
        (deps.imageUnderstanding?.() ? CAPTION_NOTE : "") +
        documentPagingNote(deps.defaultMaxContentChars)
      );
    },
    schema: fetchDocumentArgsSchema,
    summarize(args: unknown): string | undefined {
      if (!args || typeof args !== "object") return undefined;
      const a = args as Record<string, unknown>;
      if (typeof a.documentId !== "string") return undefined;
      return a.documentId.slice(0, 24);
    },
    async invoke(rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
      const parsed = fetchDocumentArgsSchema.safeParse(rawArgs);
      if (!parsed.success) {
        return {
          kind: "error",
          code: "invalid_args",
          message: parsed.error.issues[0]?.message ?? "invalid arguments",
        };
      }
      const args = parsed.data;
      try {
        const r = await deps.port.fetch(args.documentId, {
          includeNeighbors: args.includeNeighbors ?? false,
          ...(ctx.recallSnippets !== undefined ? { originalsOnly: true } : {}),
          ...(ctx.knowledgeFocus ? { knowledgeFocus: ctx.knowledgeFocus } : {}),
        });
        if (!r) {
          return {
            kind: "error",
            code: "not_found",
            message: `no document with id ${args.documentId}`,
          };
        }
        // The port permits opaque documents. Validate the body before paging
        // and preserve the complete envelope when measuring the host limit.
        const result = (value: unknown): DocumentResult => ({
          kind: "document",
          ref: r.ref,
          document: value as DocumentResult["document"],
          neighbors: r.neighbors ? [...r.neighbors] : undefined,
          neighborsTruncated: r.neighborsTruncated,
        });
        const document = r.document;
        let page = result(document);
        let full = true;
        let offset = args.contentOffset ?? 0;
        let observed: string | undefined;
        if (
          document &&
          typeof document === "object" &&
          "content" in document &&
          typeof document.content === "string"
        ) {
          const limit =
            args.maxContentChars ??
            deps.defaultMaxContentChars ??
            (args.contentOffset === undefined ? document.content.length : 65536);
          if (args.contentOffset === undefined)
            offset = locatePassage(
              document.content,
              limit,
              ctx.recallSnippets?.get(args.documentId),
            );
          // Fit before recording any citation or source receipt. A shorter
          // delivered page must never inherit the original's full read.
          const body = document.content;
          const bounded = deps.defaultMaxContentChars !== undefined;
          // Offsets count UTF-16 units. A pair cannot be resumed in the
          // middle or returned when the request allows only one unit.
          const splitsPair = (at: number) => (body.codePointAt(at - 1) ?? 0) > 0xffff;
          if (bounded && (splitsPair(offset) || (limit === 1 && splitsPair(offset + 1))))
            return {
              kind: "error",
              code: "invalid_args",
              message: "Start at a whole character boundary and allow at least two UTF-16 units.",
            };
          let includeEndNote = bounded && offset > 0 && offset >= body.length;
          let end = Math.min(
            body.length,
            offset + Math.min(limit, Math.max(0, replyBudget ?? Infinity)),
          );
          for (;;) {
            end = instantSafeEnd(body, offset, end);
            if (bounded && splitsPair(end)) end--;
            observed = body.slice(offset, end);
            full = offset === 0 && observed.length === body.length;
            if (!full)
              page = result({
                ...document,
                content: observed,
                contentRange: {
                  offset,
                  returnedCharacters: observed.length,
                  totalCharacters: body.length,
                  truncated: true,
                  ...(end < body.length ? { nextOffset: end } : {}),
                  // A suffix is still a partial read. Mark the boundary
                  // separately, inside the measured reply envelope.
                  ...(bounded && end === body.length ? { endOfDocument: true } : {}),
                  ...(includeEndNote
                    ? {
                        note: "Stop paging forward. No text here. Check for earlier gaps or move on.",
                      }
                    : {}),
                },
              });
            if (replyBudget === undefined) break;
            const excess =
              serializeToolResultForModel(page, { timeZone: ctx.timeZone }).length - replyBudget;
            if (excess <= 0 && (observed.length || offset >= body.length)) break;
            if (includeEndNote) {
              includeEndNote = false;
              continue;
            }
            if (
              observed.length <= 1 ||
              (excess >= observed.length &&
                serializeToolResultForModel(result({ ...document, content: "" }), {
                  timeZone: ctx.timeZone,
                }).length > replyBudget)
            )
              return {
                kind: "error",
                code: "result_too_large",
                message:
                  "Document details exceed the reply limit. Request one document without neighbors or read its source reference.",
              };
            end -= Math.min(excess, Math.ceil(observed.length / 5));
          }
        }
        const { read, item } = fitFocusedRead(ctx, r, page);
        const emptyRange = deps.defaultMaxContentChars !== undefined && !full && observed === "";
        const recorded =
          !emptyRange &&
          deps.citationReads?.record(
            ctx,
            read,
            full,
            full ? undefined : { offset, length: observed?.length ?? 0 },
          );
        if (read.readSnapshot?.focusedAuthorities && !recorded)
          return {
            kind: "error",
            code: "focus_unavailable",
            message: "Could not record this focused proof. Fetch the page and check its sources.",
          };
        if (ctx.recallSnippets !== undefined && !recorded)
          return {
            kind: "error",
            code: "recall_unavailable",
            message:
              "Could not record an authorized recall read. Fetch this document with fetch_many.",
          };
        return item;
      } catch (err) {
        return {
          kind: "error",
          code: "fetch_failed",
          message: (err as Error).message ?? "fetch failed",
        };
      }
    },
  };
}
