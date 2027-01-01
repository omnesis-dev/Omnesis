// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { CitationReads, type SearchPort, type ToolContext } from "@omnesis/agent";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { MAX_UNOPENED_HITS } from "@omnesis/core";
import {
  MAX_PREVIEW_BODY_BYTES,
  MAX_SURVEY_HITS,
  recallTool,
  surveyPassage,
} from "@omnesis/gateway/src/agent/knowledge-recall.js";
import { digest, type Call, type Original, type Selection } from "./captured-recall-input.mjs";
import { projectLeads } from "./dialogue-documents.mjs";
import { SOURCE } from "./gateway.mjs";
import { production, type RankerProfile } from "./production.mjs";

// Same fallback as pushRows. The index receives the entire original pool
// at once, including records whose source time describes a future event.
export const created = (r: Original) => r.created || "2026-10-03T11:00:00.000Z";
export type Replay = Selection & { lookups: string[][]; previewBytes: number };

// The seam accepts only synthetic originals and the captured arguments.
// Never pass probes, outcomes, previous reads, or keys to the search side.
export function reader(rows: readonly Original[], port: SearchPort) {
  // Keep fixture IDs in the index and reports. The live gateway allocates
  // UUIDs, whose width counts toward both preview budgets. Assign aliases
  // in the selector's tie order so only the space available to previews changes.
  const aliases = new Map<string, string>();
  const sources = new Map<string, Original & { version: string }>();
  for (const [index, row] of [...rows].sort((a, b) => a.id.localeCompare(b.id)).entries()) {
    const alias = `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
    aliases.set(row.id, alias);
    sources.set(alias, { ...row, version: digest([SOURCE, row]) });
  }
  if (aliases.size !== rows.length) throw Error("Duplicate replay source");
  function original(id: string) {
    const row = sources.get(id);
    if (!row) throw Error("Unmapped replay source");
    return row;
  }
  return async ({ id, at, args }: Call): Promise<Replay> => {
    const lookups: string[][] = [];
    const counted: SearchPort = {
      async search(q, signal) {
        if (!q.literal || !q.originalsOnly || q.filters || !q.limit || q.limit > 16)
          throw Error("Invalid search bounds");
        const i = lookups.push([]) - 1;
        const result = await port.search(q, signal);
        const results = result.results.map((hit) => {
          const documentId = aliases.get(hit.documentId);
          if (!documentId) throw Error("Unmapped replay source");
          return { ...hit, documentId };
        });
        lookups[i] = result.results.map((hit) => hit.documentId);
        return { ...result, results };
      },
      originalRevision: (id) => original(id).version,
      originalsCurrent: (rows) =>
        rows.every(
          ({ documentId, sourceId, revision }) =>
            sourceId === SOURCE && original(documentId).version === revision,
        ),
      originalSnapshot: (ids) => digest(ids.map((id) => original(id).version)),
      originalPreviews(hits, includeOpening, terms) {
        if (hits.length > MAX_SURVEY_HITS) return null;
        return hits.map(({ documentId, snippet }) => {
          const row = original(documentId);
          const lead = includeOpening?.has(documentId);
          const body =
            (snippet || lead) && Buffer.byteLength(row.content) <= MAX_PREVIEW_BODY_BYTES
              ? row.content
              : null;
          return {
            documentId,
            sourceId: SOURCE,
            sourceType: "synthetic",
            title: Array.from(row.title).slice(0, 128).join(""),
            ts: Date.parse(created(row)),
            snippet: surveyPassage(body, snippet, lead, terms),
          };
        });
      },
    };
    const receipts = new CitationReads();
    const ctx: ToolContext = {
      sessionId: "offline",
      messageId: id,
      caller: { kind: "operator" },
      timeZone: "UTC",
    };
    const fetchMany = createFetchManyTool({
      citationReads: receipts,
      port: {
        fetch(documentId) {
          const row = original(documentId);
          return Promise.resolve({
            ref: { documentId, sourceId: SOURCE, sourceType: "synthetic", title: row.title },
            document: { id: documentId, content: row.content, at: created(row) },
            readSnapshot: { documentId, version: row.version, sourceRevision: row.version },
          });
        },
      },
    });
    const tool = recallTool(
      counted,
      fetchMany,
      () => true,
      undefined,
      () => Date.parse(at),
      receipts,
    );
    const result = await tool.invoke(structuredClone(args), ctx);
    const spans = receipts.snapshot(ctx);
    if (args.survey) {
      if (result.kind !== "search.results" || spans.length) throw Error("Invalid survey " + id);
      const hits = result.results.map(({ documentId }) => {
        if (!receipts.requiresRead(ctx, documentId)) throw Error("Missing survey fence");
        return original(documentId).id;
      });
      return {
        lookups,
        hits,
        reads: [],
        previewBytes: result.results.reduce((s, r) => s + Buffer.byteLength(r.snippet ?? ""), 0),
      };
    }
    if (
      result.kind !== "document.batch" ||
      result.items.length > (args.limit ?? 6) ||
      spans.length !== result.items.length
    )
      throw Error("Invalid direct recall " + id);
    const reads = result.items.map((item) => {
      if (item.kind !== "document" || typeof item.document.content !== "string")
        throw Error("Invalid read " + id);
      const body = item.document.content;
      const row = original(item.ref.documentId);
      const receipt = spans.find((s) => s.documentId === item.ref.documentId);
      if (
        !receipt ||
        receipt.version !== row.version ||
        (receipt.full
          ? row.content !== body
          : !receipt.spans.some(
              (s) =>
                s.length === body.length &&
                row.content.slice(s.offset, s.offset + s.length) === body,
            ))
      )
        throw Error("Unreceipted excerpt " + id);
      return { id: row.id, body };
    });
    const raw = (result.unopened ?? []).map((r) => r.documentId);
    const returned = [...raw, ...spans.map((r) => r.documentId)];
    if (
      raw.length > (args.includeLeads ? MAX_UNOPENED_HITS : 0) ||
      new Set(returned).size !== returned.length ||
      !raw.every((id) => sources.has(id) && receipts.requiresRead(ctx, id))
    )
      throw Error("Invalid unopened hit " + id);
    const leads = raw.length ? projectLeads(result).leads : [];
    return {
      lookups,
      hits: leads.map((r) => original(r.documentId).id),
      reads,
      previewBytes: leads.reduce((s, r) => s + Buffer.byteLength(r.snippet ?? ""), 0),
    };
  };
}

export async function replay(rows: Original[], calls: Call[], profile: RankerProfile) {
  const engine = production(profile);
  try {
    const search = reader(rows, engine.port);
    const output = new Map<string, Replay>();
    const sorted = [...calls].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const call of sorted) {
      if (output.has(call.id)) throw Error("Duplicate opening");
      await engine.advance(
        Date.parse(call.at),
        output.size
          ? []
          : rows.map((r) => ({
              id: r.id,
              title: r.title,
              body: r.content,
              channel: SOURCE,
              at: created(r),
              arrived: call.at,
            })),
        [],
      );
      output.set(call.id, await search(call));
    }
    return output;
  } finally {
    await engine.close();
  }
}
