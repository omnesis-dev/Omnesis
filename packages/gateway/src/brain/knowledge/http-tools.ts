// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { parseCognitionSynthesisRunPayload } from "../run-payloads.js";
import type { ClaimedCognitionRun } from "../storage/types.js";
import type { ToolHandle, TurnInput } from "@omnesis/agent";

const frontier = "knowledge_next_frontier";
// Edits and retirements need an editing read in this run. Joint completion
// requires an organization offer. Keep knowledge_save: it also publishes
// new pages and handles canonical owners. Preserve every discovery path.
const later = new Set(["knowledge_edit", "knowledge_retire", "knowledge_organization_complete"]);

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

/** Grow the offer at most twice, keeping the prefix stable after discovery. */
export function maintenanceHttpToolSelection(
  run: ClaimedCognitionRun,
  tools: readonly ToolHandle[],
): TurnInput["httpToolSelection"] {
  if (run.kind !== "synthesis") return;
  const payload = parseCognitionSynthesisRunPayload(run.payload);
  if (
    payload?.focus !== "knowledge-maintenance" ||
    !payload.batchId ||
    !tools.some((tool) => tool.name === frontier)
  )
    return;
  const discovery = new Set(tools.map((tool) => tool.name).filter((name) => !later.has(name)));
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
    if (result.kind !== "structured" || result.resultType !== name) return;
    // Only direct source completions and fresh source-only offers can keep
    // the smaller list. Any other operation (including a knowledge_fetch),
    // conflict or uncertain state restores all granted tools permanently.
    if (name === "knowledge_discovery_complete") return discovery;
    if (name !== frontier) return;
    const packet = completeSources.safeParse(result.data);
    if (
      packet.success &&
      packet.data.batchId === payload.batchId &&
      packet.data.items.every((item) => item.id === `source:${item.source.id}`)
    )
      return discovery;
    return undefined;
  };
}
