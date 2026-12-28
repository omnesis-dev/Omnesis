// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { parseCognitionSynthesisRunPayload } from "../run-payloads.js";
import type { ClaimedCognitionRun } from "../storage/types.js";
import type { ToolHandle, TurnInput } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";

const frontier = "knowledge_next_frontier";
// Edits and retirements need an editing read in this run. Joint completion
// requires an organization offer. Keep knowledge_save: it also publishes
// new pages and handles canonical owners. Preserve every discovery path.
const later = new Set(["knowledge_edit", "knowledge_retire", "knowledge_organization_complete"]);

// Parallel canonical writes already require these reads in canonical-tool-fence.ts.
// Expose the family after a lookup, even if another page or subject is needed.
// The write gate alone decides whether the resulting receipt suffices.
const loopChanges = ["open_loop_update", "open_loop_ledger_append", "open_loop_delete"];
const canonicalReads = new Map([
  ["open_loop_fetch", { type: "open_loop.fetched", field: "id", writes: loopChanges }],
  [
    "open_loop_search",
    {
      type: "open_loop.search_results",
      field: "loops",
      writes: [...loopChanges, "open_loop_create"],
    },
  ],
  [
    "observation_list",
    {
      type: "observation.list",
      field: "observations",
      writes: ["observation_note", "observation_withdraw"],
    },
  ],
  [
    "annotation_search",
    {
      type: "annotation.search_results",
      field: "annotations",
      writes: [
        "annotate_durable",
        "annotation_revise",
        "annotation_retract",
        "annotation_supersede",
        "annotate_person",
        "person_annotation_revise",
        "person_annotation_retract",
        "person_annotation_supersede",
      ],
    },
  ],
  [
    "temporal_query",
    {
      type: "temporal.results",
      field: "items",
      writes: [
        "temporal_annotation_add",
        "temporal_annotation_update",
        "temporal_annotation_delete",
      ],
    },
  ],
]);

const candidateInventory = z.object({
  items: z.array(z.unknown()),
  nextCursor: z.string().nullable(),
});

// Only known successful lookups which cannot deliver an editing read or an
// organization offer. A batch can contain errors despite its successful wrapper.
function discoveryLookup(name: string, result: ToolResult): boolean {
  if (name === "search_many")
    return (
      result.kind === "search.batch" &&
      result.items.length > 0 &&
      result.items.every((item) => item.kind === "search.results")
    );
  if (name === "fetch_many")
    return (
      result.kind === "document.batch" &&
      result.items.length > 0 &&
      result.items.every((item) => item.kind === "document")
    );
  if (name === "lookup_people") return result.kind === "person.results";
  if (name === "trace_connections") return result.kind === "event_trail.built";
  if (result.kind !== "structured") return false;
  if (name === "knowledge_list" || name === "knowledge_links")
    return result.resultType === name && Array.isArray(result.data);
  if (name === "knowledge_candidates")
    return result.resultType === name && candidateInventory.safeParse(result.data).success;
  const read = canonicalReads.get(name);
  if (!read || result.resultType !== read.type || !result.data || typeof result.data !== "object")
    return false;
  const field = (result.data as Record<string, unknown>)[read.field];
  return read.field === "id" ? typeof field === "string" && field.length > 0 : Array.isArray(field);
}

// Only inspect the envelope produced by the engine and the source-read
// guard. Source text, the prompt and the model's arguments are never parsed.
const completeSources = z.object({
  batchId: z.string(),
  done: z.literal(false),
  organization: z.undefined().optional(),
  candidateDecisions: z.array(z.never()).optional(),
  continuation: z.literal(false).optional(),
  interrupted: z.literal(false).optional(),
  heldUntil: z.undefined().optional(),
  items: z
    .array(
      z.object({
        id: z.string(),
        inputFingerprint: z.string().min(1),
        source: z.object({ id: z.string().min(1), contentTruncated: z.literal(false).optional() }),
        sourceRead: z.object({ status: z.literal("complete") }),
        node: z.null().optional(),
        fetchRequired: z.undefined().optional(),
        inputVersionsOmitted: z.literal(false).optional(),
      }),
    )
    .min(1),
});

/** Grow the offer within this turn. Returning undefined restores all grants permanently. */
export function maintenanceHttpToolSelection(
  run: ClaimedCognitionRun,
  tools: readonly ToolHandle[],
  parallelReconciliation = false,
): TurnInput["httpToolSelection"] {
  if (run.kind !== "synthesis") return;
  const payload = parseCognitionSynthesisRunPayload(run.payload);
  if (
    payload?.focus !== "knowledge-maintenance" ||
    !payload.batchId ||
    !tools.some((tool) => tool.name === frontier)
  )
    return;
  const discovery = new Map(
    tools.filter((tool) => !later.has(tool.name)).map((tool) => [tool.name, tool]),
  );
  const waiting = new Set<string>();
  if (parallelReconciliation) {
    for (const [read, { writes }] of canonicalReads) {
      const lookup = discovery.get(read);
      if (!lookup || lookup.mutates) continue;
      for (const name of writes) if (discovery.get(name)?.mutates) waiting.add(name);
    }
  }
  let sourceOnly = false;
  return (previous) => {
    if (!previous.length) return new Set([frontier]);
    if (
      previous.length !== 1 ||
      !discovery.has("knowledge_fetch") ||
      !discovery.has("knowledge_discovery_complete") ||
      run.attempts !== 1 ||
      payload.continuedFromRunId ||
      payload.organizationCohortId ||
      payload.schedulingClass
    )
      return;
    const { name, result } = previous[0]!;
    const tool = discovery.get(name);
    if (!tool || waiting.has(name)) return;
    if (name === frontier) {
      if (result.kind !== "structured" || result.resultType !== name) return;
      const packet = completeSources.safeParse(result.data);
      if (
        !packet.success ||
        packet.data.batchId !== payload.batchId ||
        !packet.data.items.every((item) => item.id === `source:${item.source.id}`)
      )
        return;
      sourceOnly = true;
    } else if (!sourceOnly) return;
    else if (name === "knowledge_discovery_complete") {
      if (result.kind !== "structured" || result.resultType !== name) return;
    } else {
      if (tool.mutates || !discoveryLookup(name, result)) return;
      for (const write of canonicalReads.get(name)?.writes ?? []) waiting.delete(write);
    }
    return new Set([...discovery.keys()].filter((key) => !waiting.has(key)));
  };
}
