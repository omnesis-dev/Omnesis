// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  buildSearchDocumentsArgsSchema,
  fetchDocumentArgsSchema,
  type ToolHandle,
} from "@omnesis/agent";
import { z } from "zod";

/** Separate allowances leave room to page originals, check for duplicates
 * and submit a grounded finding even after the last allowed search. */
export const COMPACT_REFLECTION = {
  searches: 2,
  queries: 2,
  hits: 5,
  fetches: 4,
  documents: 3,
  pageChars: 8192,
  lists: 2,
  notes: 2,
} as const;

const investigation = new Set([
  "run_sql",
  "lookup_people",
  "lookup_document_by_url",
  "temporal_query",
]);

/** Narrow the granted tools, preserving the underlying source and task fences.
 * Reserve before awaiting the read. Exhausting a budget refuses just that
 * operation, so the model can still finish the turn normally. */
function limited(tool: ToolHandle, calls: number, schema?: ToolHandle["schema"]): ToolHandle {
  return {
    ...tool,
    schema: schema ?? tool.schema,
    async invoke(args, context) {
      if (calls <= 0)
        return {
          kind: "error",
          code: "reflection_limit",
          message:
            "No calls left for this tool. Do not retry. Finish without a finding if evidence is incomplete.",
        };
      calls--;
      if (!schema) return tool.invoke(args, context);
      const parsed = schema.safeParse(args);
      if (!parsed.success)
        return {
          kind: "error",
          code: "invalid_args",
          message: parsed.error.issues[0]?.message ?? "Invalid arguments.",
        };
      return tool.invoke(parsed.data, context);
    },
  };
}

export function reflectionTools(
  tools: ToolHandle[],
  compact: boolean,
  readChars: number,
): ToolHandle[] {
  const cap = COMPACT_REFLECTION;
  const page = compact ? Math.min(readChars, cap.pageChars) : readChars;
  return tools.flatMap((tool): ToolHandle[] => {
    switch (tool.name) {
      case "search_many":
        if (!compact) return [tool];
        return [
          limited(
            tool,
            cap.searches,
            z.object({
              queries: z
                .array(
                  buildSearchDocumentsArgsSchema().extend({
                    limit: z.number().int().min(1).max(cap.hits).default(cap.hits),
                  }),
                )
                .min(1)
                .max(cap.queries),
            }),
          ),
        ];
      case "fetch_many": {
        // The interactive description permits a quote from a single span.
        // Noticing needs complete originals and cannot cite a maintained page.
        const fetch = {
          ...tool,
          description: `Read originals by documentId. Noticing requires complete sources even for exact quotes. Follow contentRange.nextOffset as contentOffset until each is complete. Pages default to ${page} characters.`,
        };
        if (!compact) return [fetch];
        const document = fetchDocumentArgsSchema
          .omit({ includeNeighbors: true })
          .extend({
            maxContentChars: z.number().int().min(1).max(page).default(page),
          })
          .strict();
        return [
          limited(
            fetch,
            cap.fetches,
            z.object({ documents: z.array(document).min(1).max(cap.documents) }),
          ),
        ];
      }
      case "observation_list":
        return [compact ? limited(tool, cap.lists) : tool];
      case "observation_note":
        return [compact ? limited(tool, cap.notes) : tool];
      case "trace_connections":
        // The interactive description also tells the agent to annotate a timeline.
        return compact
          ? []
          : [
              {
                ...tool,
                description:
                  "Trace connected records chronologically from seedIds. Check attachments, replies and linked events for context or a later reversal. Read the originals before drawing conclusions.",
              },
            ];
      default:
        return !compact && investigation.has(tool.name) ? [tool] : [];
    }
  });
}
