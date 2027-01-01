// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createKnowledgeSourceReadGuard } from "../knowledge/source-read-receipts.js";
import { knowledgeHash } from "../knowledge/storage-validation.js";
import { getObservation, staleObservationIds } from "../storage/observations.js";
import { temporalObservationList } from "./temporal-duplicates.js";
import { temporalPair } from "./temporal-pair.js";
import type { TemporalDisposition } from "./temporal-disposition.js";
import type { CognitionSynthesisRunPayload } from "../run-payloads.js";
import type { BrainSourceFence } from "../source-exclusion.js";
import type { Clock } from "../storage/types.js";
import type { TemporalObservationPair } from "../storage/temporal-observation.js";
import type { ToolHandle, ToolContext } from "@omnesis/agent";
import type { TemporalQueryResult, ToolResult } from "@omnesis/core";
import type Database from "better-sqlite3";

export interface TemporalReview {
  observationId: string;
  authorize(
    citations: readonly string[],
  ): { kind: "authorized"; pair: TemporalObservationPair } | Extract<ToolResult, { kind: "error" }>;
  observationList: ToolHandle;
  reads: ReturnType<typeof createKnowledgeSourceReadGuard>;
  wrap(tools: ToolHandle[]): ToolHandle[];
  validate(outcome: TemporalDisposition, observationAttempted: boolean): string | null;
}

/** Proof belongs to this attempt. Keep positive receipts for the two entries,
 * so a corrected call can finish a partial batch without repeating good reads. */
export function createTemporalReview(
  db: Database.Database,
  payload: CognitionSynthesisRunPayload,
  sourceFence: BrainSourceFence,
  tasksEnabled: () => boolean,
  clock: Clock,
): TemporalReview | undefined {
  const ids = payload.temporalAnnotationIds;
  const revisions = payload.temporalVersions;
  if (payload.focus !== "collision" || !revisions || ids?.length !== 2) return;
  const tasks = tasksEnabled();
  // A retry or a replacement after a crash may already have committed this
  // pair's observation. A new revision has its own identity, even on a fold.
  const observationId = `obs_overlap_${knowledgeHash([ids, revisions])}`;
  const reads = createKnowledgeSourceReadGuard(db, { sourceFence, requireObservationReads: true });
  const seen = new Set<string>();
  let loops = false;
  let listed: boolean | undefined;
  let attempted = false;
  const pair = () => temporalPair(db, payload, sourceFence.entries(), tasksEnabled(), clock());
  const observationList = temporalObservationList(db, {
    observationId,
    pair,
    sourceFence,
    tasksEnabled,
    clock,
    setComplete(complete) {
      listed = complete;
    },
  });
  const investigation = (entries: { documentIds: string[] }[]) => {
    if (tasks !== tasksEnabled()) return "The review permissions changed.";
    if (seen.size !== ids.length) return "Check both time entries with temporal_query.";
    if (tasks && !loops) return "Check related work with open_loop_search.";
    if (listed === false)
      return "Complete the duplicate check with observation_list. Pass each nextCursor as cursor until null.";
    if (entries.some((entry) => entry.documentIds.some((id) => !reads.routeRevision(id))))
      return "Read each cited source with fetch_many, following nextOffset to the end.";
    return null;
  };
  const remember = (result: ToolResult, context: ToolContext) => {
    if (result.kind !== "structured" || !result.data || typeof result.data !== "object") return;
    const data = result.data;
    const commit = () => {
      if (result.resultType === "open_loop.search_results") loops = true;
      if (result.resultType === "temporal.results") {
        for (const item of (data as TemporalQueryResult).items) {
          const i = ids.indexOf(item.id);
          if (i >= 0 && item.origin === "annotation" && item.annotation?.revision === revisions[i])
            seen.add(item.id);
        }
      }
    };
    if (context.structuredReadDelivery) context.structuredReadDelivery.stage(data, commit);
    else commit();
  };

  const authorize = db.transaction<TemporalReview["authorize"]>((citations) => {
    const current = pair();
    if (current.status !== "current")
      return { kind: "error", code: "revision_conflict", message: "The pair is unavailable." };
    const missing = investigation(current.entries);
    if (missing || !listed)
      return {
        kind: "error",
        code: "source_read_required",
        message: missing ?? "Read observation_list before noting the overlap.",
      };
    const side = (entry: (typeof current.entries)[number]) => {
      const documentId = entry.documentIds.find((id) => citations.includes(id));
      if (!documentId) return;
      return {
        id: entry.id,
        revision: entry.revision,
        start: entry.intervalStartMs,
        end: entry.intervalEndMs,
        documentId,
      };
    };
    const a = side(current.entries[0]);
    const b = side(current.entries[1]);
    if (!a || !b)
      return {
        kind: "error",
        code: "invalid_args",
        message:
          "Cite an original source for each time entry. If either lacks one, do not propose an observation.",
      };
    return { kind: "authorized", pair: [a, b] };
  });

  function wrap(tools: ToolHandle[]): ToolHandle[] {
    const allowed = tools.filter((t) =>
      t.mutates ? tasks && t.name === "observation_note" : tasks || t.name !== "observation_list",
    );
    return allowed.map((tool): ToolHandle => {
      if (
        !["temporal_query", "open_loop_search", "observation_list", "observation_note"].includes(
          tool.name,
        )
      )
        return tool;
      return {
        ...tool,
        async invoke(args, context) {
          if (tool.name === "observation_note") {
            attempted = true;
            return tool.invoke(args, context);
          }
          if (tool.name === "observation_list") {
            listed ??= false;
            return tool.invoke(args, context);
          }
          const result = await tool.invoke(args, context);
          remember(result, context);
          return result;
        },
      };
    });
  }

  // Read the pair, source revisions and any saved note from one snapshot.
  const validate = db.transaction(
    (outcome: TemporalDisposition, observationAttempted: boolean): string | null => {
      const current = pair();
      if (current.status === "stale") return null;
      if (current.status !== "current") return "The pair is unavailable.";
      const missing = investigation(current.entries);
      if (missing || !tasks) return missing;
      if (outcome !== "actionable" && !attempted && !observationAttempted) return null;
      const note = listed && getObservation(db, observationId);
      return note && note.state !== "dropped" && !staleObservationIds(db, [note]).size
        ? null
        : "No observation was saved for this overlap.";
    },
  );
  return { observationId, observationList, authorize, reads, wrap, validate };
}
