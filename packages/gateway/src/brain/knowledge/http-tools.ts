// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { parseCognitionSynthesisRunPayload } from "../run-payloads.js";
import type { ClaimedCognitionRun } from "../storage/types.js";
import type { ToolHandle, TurnInput } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";

const frontier = "knowledge_next_frontier";
const editing = ["knowledge_edit", "knowledge_retire"];
const joint = "knowledge_organization_complete";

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

const id = z.string().min(1);
// Only the engine's envelope can identify a joint offer. Source contents,
// pending claims and review flags have no bearing on which reads are needed.
const work = z.object({
  batchId: id,
  done: z.boolean(),
  interrupted: z.literal(false).optional(),
  continuation: z.literal(false).optional(),
  heldUntil: z.undefined().optional(),
  organization: z.object({ id, inputFingerprint: id, readyToComplete: z.boolean() }).optional(),
  candidateDecisions: z.array(z.object({ id, revision: z.number() })).optional(),
  items: z.array(
    z
      .object({
        id,
        inputFingerprint: id,
        source: z.object({ id }).optional(),
        sourceRead: z.object({ status: z.enum(["complete", "required", "partial"]) }).optional(),
        node: z.object({ id }).nullish(),
        fetchRequired: z.object({ id }).optional(),
      })
      .refine((item) =>
        item.source
          ? !!item.sourceRead && !item.node && item.id === `source:${item.source.id}`
          : (item.node ?? item.fetchRequired)?.id === item.id,
      ),
  ),
});
const candidates = z.object({ items: z.array(z.unknown()), nextCursor: z.string().nullable() });
const library = z.strictObject({
  pages: z.array(z.unknown()),
  nextPage: id.nullable(),
  candidates,
});
const references = z.union([
  z.object({ ref: id }),
  z.object({ items: z.array(z.object({ ok: z.literal(true) })).min(1) }),
]);
const fetched = z.union([
  z.object({
    id,
    kind: z.enum(["wiki", "root", "loop", "observation", "doc_annotation", "person_annotation"]),
  }),
  z.object({ id, editing: z.boolean(), nextCursor: id.nullable(), jsonPart: z.string() }),
]);

// A failed lookup, including an error inside a batch, restores every
// granted operation. Never parse a model argument or reconstruct a receipt.
function succeeded(tool: ToolHandle, result: ToolResult): boolean {
  const { name } = tool;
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
  if (name === "plan") return result.kind === "plan.updated";
  if (name === "run_sql") return result.kind === "sql.rows";
  if (name === "lookup_document_by_url") return result.kind === "document.byUrl";
  if (result.kind !== "structured") return false;
  if (name.startsWith("knowledge_")) {
    if (result.resultType !== name) return false;
    if (name === "knowledge_list")
      return Array.isArray(result.data) || library.safeParse(result.data).success;
    if (name === "knowledge_links") return Array.isArray(result.data);
    if (name === "knowledge_candidates") return candidates.safeParse(result.data).success;
    if (name === "knowledge_reference") return references.safeParse(result.data).success;
    return true;
  }
  if (name === "entity_context") return result.resultType === "entity_context.reaped";
  if (tool.mutates)
    return (
      result.resultType !== "record.not_saved" && !!result.data && typeof result.data === "object"
    );
  const read = canonicalReads.get(name);
  if (!read || result.resultType !== read.type || !result.data || typeof result.data !== "object")
    return false;
  const field = (result.data as Record<string, unknown>)[read.field];
  return read.field === "id" ? typeof field === "string" && field.length > 0 : Array.isArray(field);
}

const completed = z.strictObject({
  batchId: id,
  done: z.literal(true),
  items: z.tuple([]),
  candidateDecisions: z.tuple([]).optional(),
});

function freshMaintenance(run: ClaimedCognitionRun) {
  if (run.kind !== "synthesis" || run.attempts !== 1) return;
  const payload = parseCognitionSynthesisRunPayload(run.payload);
  if (
    payload?.focus !== "knowledge-maintenance" ||
    !payload.batchId ||
    payload.continuedFromRunId ||
    payload.continuedByRunId ||
    payload.handoffReason ||
    payload.stalledHandoffs
  )
    return;
  return payload;
}

/** An empty, final frontier is already the answer to this internal
 * request. The driver still validates settlement against durable state.
 * Unknown fields, interruptions and continuations use the usual loop. */
export function maintenanceHttpCompletion(
  run: ClaimedCognitionRun,
  tools: readonly ToolHandle[],
): TurnInput["httpToolCompletesTurn"] {
  const payload = freshMaintenance(run);
  if (!payload) return;
  const handles = tools.filter((tool) => tool.name === frontier);
  if (handles.length !== 1 || handles[0]?.mutates !== true) return;
  return (name, result) => {
    if (name !== frontier || result.kind !== "structured" || result.resultType !== frontier)
      return false;
    const parsed = completed.safeParse(result.data);
    return parsed.success && parsed.data.batchId === payload.batchId;
  };
}

/** Grow the offer within this turn. Returning undefined restores all grants permanently. */
export function maintenanceHttpToolSelection(
  run: ClaimedCognitionRun,
  tools: readonly ToolHandle[],
  parallelReconciliation = false,
): TurnInput["httpToolSelection"] {
  const payload = freshMaintenance(run);
  const grants = new Map(tools.map((tool) => [tool.name, tool]));
  if (
    !payload ||
    grants.size !== tools.length ||
    !grants.has(frontier) ||
    !grants.has("knowledge_discovery_complete") ||
    !grants.has("knowledge_fetch") ||
    grants.get("knowledge_fetch")?.mutates
  )
    return;
  // Only delay declared mutations. In a source-only fenced batch a new
  // wiki requires both inventory reads. An existing owner can instead be
  // saved as soon as it appears on the frontier. Never require the
  // publication reads for unrelated work, or hide a missing prerequisite.
  const mutation = (name: string) => grants.get(name)?.mutates === true;
  const waiting = new Set([...editing, joint].filter(mutation));
  const inventory = new Set(["knowledge_list", "knowledge_candidates"]);
  if (parallelReconciliation) {
    if (
      mutation("knowledge_save") &&
      [...inventory].every((name) => grants.get(name)?.mutates === false)
    )
      waiting.add("knowledge_save");
    for (const [read, { writes }] of canonicalReads) {
      if (!writes.some(mutation)) continue;
      const handle = grants.get(read);
      if (!handle || handle.mutates) return;
      for (const name of writes) if (mutation(name)) waiting.add(name);
    }
  }
  // A source-only run can open many adjacent pages while looking for a
  // target. An edit needs both a node offer and a possible editing read
  // of that same id, in either order with an explicit fingerprint. This
  // only changes the menu. The writer still checks the actual receipts.
  const pageSteps = new Map<string, "offered" | "read">();
  const pageStep = (id: string, step: "offered" | "read") => {
    if (!waiting.has("knowledge_edit")) return;
    const previous = pageSteps.get(id);
    if (previous && previous !== step) {
      waiting.delete("knowledge_edit");
      pageSteps.clear();
    } else pageSteps.set(id, step);
  };
  let offered = new Set([frontier]);
  return (previous) => {
    if (!previous.length) return offered;
    // These isolated preflight refusals committed nothing. The required
    // reads and the rejected operation are already available. Don't unlock
    // other mutations on this signal or replay the entire catalog forever.
    const only = previous.length === 1 ? previous[0] : undefined;
    if (only?.result.kind === "error" && offered.has(only.name) && mutation(only.name)) {
      const { code } = only.result;
      if (
        (only.name === "knowledge_discovery_complete" &&
          (only.result.completedPrefixLength === undefined ||
            only.result.completedPrefixLength === 0) &&
          (code === "source_use_required" ||
            (code === "source_read_required" && offered.has("fetch_many")) ||
            code === "review_group_ineligible" ||
            (code === "invalid_args" && only.result.completedPrefixLength === 0))) ||
        ((only.name === "knowledge_save" || only.name === "knowledge_edit") &&
          (code === "reconciliation_not_offered" || code === "reconciliation_read_required"))
      )
        return offered;
    }
    // Validate every sibling against the menu it actually saw. Never let a
    // concurrent search make an unoffered sibling write look legitimate.
    let sawFrontier = false;
    for (const { name, result } of previous) {
      const tool = grants.get(name);
      if (!tool || !offered.has(name) || !succeeded(tool, result)) return;
      if (name === frontier) {
        if (sawFrontier || result.kind !== "structured") return;
        sawFrontier = true;
        const packet = work.safeParse(result.data);
        if (!packet.success || packet.data.batchId !== payload.batchId) return;
        const { done, items, organization, candidateDecisions } = packet.data;
        if (done) {
          if (items.length || organization || candidateDecisions?.length) return;
        } else {
          if (!items.length && !organization?.readyToComplete && !candidateDecisions?.length)
            return;
          if (payload.organizationCohortId && organization?.id !== payload.organizationCohortId)
            return;
        }
        if (organization) waiting.delete(joint);
        for (const item of items) if (!item.source) pageStep(item.id, "offered");
        if (
          done ||
          organization ||
          candidateDecisions?.length ||
          items.some((item) => !item.source)
        )
          waiting.delete("knowledge_save");
      } else if (name === "knowledge_fetch") {
        if (result.kind !== "structured") return;
        const page = fetched.safeParse(result.data);
        if (!page.success) return;
        // Complete editing and ordinary reads have identical envelopes.
        // A last cursor page can be an editing read of either kind.
        if ("kind" in page.data) {
          if (page.data.kind === "root") pageStep(page.data.id, "read");
          if (page.data.kind !== "wiki") continue;
        } else if (!page.data.editing || page.data.nextCursor) continue;
        pageStep(page.data.id, "read");
        // Retirement requires a wiki read but no assignment.
        waiting.delete("knowledge_retire");
      }
      inventory.delete(name);
      if (name === "knowledge_list" && result.kind === "structured" && !Array.isArray(result.data))
        inventory.delete("knowledge_candidates");
      if (!inventory.size || name === "knowledge_propose_page" || name === "knowledge_fetch")
        waiting.delete("knowledge_save");
      for (const write of canonicalReads.get(name)?.writes ?? []) waiting.delete(write);
    }
    offered = new Set([...grants.keys()].filter((key) => !waiting.has(key)));
    return offered;
  };
}
