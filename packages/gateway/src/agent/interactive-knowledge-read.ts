// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { MAX_KNOWLEDGE_FOCUS_CHARS } from "../brain/knowledge/document-context-focus.js";
import {
  claimInstant,
  historicalKnowledgeContext,
} from "../brain/knowledge/evidence-chronology.js";
import { isClaimIdentifier, parseClaimReference } from "../brain/knowledge/references.js";
import type { ToolHandle } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";

const readArgs = z.strictObject({
  id: z.string().min(1).max(256),
  editing: z.boolean().optional(),
  cursor: z.string().uuid().optional().describe("Only for continuing an editing read."),
  claimId: z
    .string()
    .max(128)
    .refine(isClaimIdentifier)
    .optional()
    .describe(
      "Follow a wiki premise with claimId=targetClaimId and id=documentId from provenance. A recheck gives claimId directly. Omit question and editing. Check the originals.",
    ),
  question: z
    .string()
    .trim()
    .min(1)
    .max(MAX_KNOWLEDGE_FOCUS_CHARS)
    .optional()
    .describe(
      "Question or distinctive terms to prioritize complete groups of claim evidence on a long page. Omit when editing.",
    ),
  asOf: claimInstant
    .optional()
    .describe(
      "Optional event time in epoch milliseconds for the chronology of a normal read. Incompatible with editing.",
    ),
});
function pageAlias(id: string): string | null {
  if (isClaimIdentifier(id)) return `wiki:${id}`;
  try {
    const ref = parseClaimReference(id);
    return ref.kind === "wiki" && !ref.selector ? ref.raw : null;
  } catch {
    return null;
  }
}
const unavailable = (): ToolResult => ({
  kind: "error",
  code: "knowledge_read_unavailable",
  message:
    "No accessible maintained wiki/root page was available through this read surface. " +
    "Use fetch_loop for a tracked outcome, or the scoped document, people and search tools. " +
    "Use editing=true only when preparing a canonical synthesis edit.",
});

/** Normal interactive wiki reads use the existing authorized document/citation
 * pipeline. Canonical editing snapshots remain on their original tool boundary.
 * The background toolset is never passed through this adapter.
 */
export function adaptInteractiveKnowledgeReads(
  tools: readonly ToolHandle[],
  readTools: readonly ToolHandle[],
  supportsKnowledgeAliases: boolean,
  /** Maps a maintained page's search-hit document id to its `wiki:` reference. */
  pageRefForDocument?: (documentId: string) => string | null,
): ToolHandle[] {
  const fetchMany = readTools.find((tool) => tool.name === "fetch_many");
  return tools.map((tool): ToolHandle => {
    if (tool.name !== "knowledge_fetch") return tool;
    return {
      ...tool,
      schema: readArgs,
      description:
        "Read a maintained wiki or root page using its exact bare node ID, a wiki:<nodeId> " +
        "reference without a claim selector, or the documentId of its search hit. Normal reads return " +
        "the same document.batch result as fetch_many, including qualified knowledgeContext " +
        "and a turn-bound citation read. Follow knowledgeContext.answerPolicy: mode=verified_support permits citing the page only from exact returned verifiedSupport, preserving qualifications. Cite this fetched page, not unread originals. Always check personal facts independently with search_many and original reads. Missing policy or mode=source_checks requires supporting-source checks even when verifiedSupport is nonempty. Newest/current-status questions and conflicts still need later-evidence checks. This does not read cited original documents. " +
        "Pass question to prioritize matches, or claimId to follow a specific link with its enclosing claims and disputes. Other claims can be omitted. " +
        "For historical questions pass asOf (integer epoch milliseconds) to group currently readable sources by claim validity. This does not recover old revisions. " +
        "When editing=true returns jsonPart, concatenate parts in order. Repeat with the same id, editing=true and cursor=nextCursor until nextCursor is null. " +
        "Other record kinds use fetch_loop or scoped people/document/search tools.",
      async invoke(rawArgs, context) {
        const parsed = readArgs.safeParse(rawArgs);
        if (
          !parsed.success ||
          (parsed.data.claimId !== undefined && parsed.data.question !== undefined) ||
          (parsed.data.editing &&
            (parsed.data.asOf !== undefined ||
              parsed.data.question !== undefined ||
              parsed.data.claimId !== undefined)) ||
          (parsed.data.cursor !== undefined && !parsed.data.editing) ||
          !tool.schema.safeParse(parsed.data.editing ? rawArgs : { id: parsed.data.id }).success
        )
          return {
            kind: "error",
            code: "invalid_args",
            message: "Invalid knowledge read arguments",
          };
        if (parsed.data.editing === true) return tool.invoke(rawArgs, context);
        if (!fetchMany || !supportsKnowledgeAliases) return unavailable();
        const documentId = pageRefForDocument?.(parsed.data.id) ?? pageAlias(parsed.data.id);
        if (!documentId) return unavailable();
        // Alias resolution itself restricts to wiki/root, applies authorization,
        // and never falls back to a raw canonical row or an arbitrary source ID.
        const { question, asOf, claimId } = parsed.data;
        // An empty host-only question denotes a date or link without a text filter.
        // Caller-supplied questions must be non-empty.
        const result = await fetchMany.invoke(
          { documents: [{ documentId }] },
          question !== undefined || asOf !== undefined || claimId !== undefined
            ? { ...context, knowledgeFocus: { question: question ?? "", asOf, claimId } }
            : context,
        );
        if (
          result.kind !== "document.batch" ||
          !result.items.some((item) => item.kind === "document")
        )
          return unavailable();
        if (asOf === undefined) return result;
        // The ordinary read owns the citation snapshot. Only narrow its
        // already-visible pointers, with no fallback to canonical history.
        const items: typeof result.items = [];
        for (const item of result.items) {
          if (item.kind !== "document") {
            items.push(item);
            continue;
          }
          const historical = historicalKnowledgeContext(item.document.knowledgeContext, asOf);
          if (!historical) return unavailable();
          items.push({ ...item, document: { ...item.document, knowledgeContext: historical } });
        }
        return { ...result, items };
      },
    };
  });
}
