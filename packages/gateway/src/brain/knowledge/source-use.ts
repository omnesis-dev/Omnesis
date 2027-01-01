// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { KnowledgeNode } from "./types.js";
import type { ToolContext } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";
import type Database from "better-sqlite3";

const ids = z.array(z.string());
const report = Symbol("knowledge-source-use");
export type RecordSourceUse = (sources: readonly string[]) => void;
type Invocation = ToolContext & { [report]?: RecordSourceUse };

/** The writer reports the originals it accepted, even when the tool
 * returns only a summary. This hook stays inside one invocation. It
 * cannot grant read or write authority, or create a dependency. */
export function trackSourceUse(context: ToolContext, record: RecordSourceUse): Invocation {
  return { ...context, [report]: record };
}

export function recordSourceUse(context?: ToolContext): RecordSourceUse | undefined {
  return (context as Invocation | undefined)?.[report];
}

/** The writer's claim diff includes version-only repairs. Join it to the
 * same revision's live dependencies so retained claims and removals earn
 * no receipt, and a concurrent revision cannot lend us its sources. */
export function usedPageSources(
  db: Database.Database,
  node: Pick<KnowledgeNode, "id" | "revision">,
): string[] {
  try {
    return db
      .prepare<[string, number], { id: string }>(
        `SELECT DISTINCT d.target_id AS id FROM knowledge_revisions r
         JOIN knowledge_nodes n ON n.id=r.node_id AND n.revision=r.revision
         CROSS JOIN json_each(r.diff_json, '$.changedClaimIds') c
         CROSS JOIN knowledge_dependencies d ON d.node_id=r.node_id AND d.claim_id=c.value
         WHERE r.node_id=? AND r.revision=? AND d.target_kind='source'`,
      )
      .all(node.id, node.revision)
      .map((row) => row.id);
  } catch {
    // An unavailable receipt must not turn a committed write into a retry.
    return [];
  }
}

const use = z.object({ review: z.literal("use"), targets: ids.optional() });
export function needsRecordedAction(args: unknown) {
  const review = use.safeParse(args);
  return review.success && !review.data.targets?.length;
}

export function missingSourceAction(): ToolResult {
  return {
    kind: "error",
    code: "source_use_required",
    message:
      "This review says to use the source, but no recorded action in this run names it. Check what changes for the owner. Save a grounded outcome or propose a durable page first when warranted, or name existing records needing review in targets. Otherwise choose unchanged for redundant evidence, wait for missing context or unrelated for noise. Do not create an artifact just to settle the source.",
  };
}

export interface SourceReadProof {
  revision: string;
  explicit: boolean;
  sequence: number;
  used: boolean;
}
export interface SourceOffer {
  fingerprint: string;
  revision: string;
  joint: boolean;
  generation: number;
  sequence: number;
  stable: boolean;
  settled?: true;
}

export function sourceActionReceipt(
  result: ToolResult,
  accepted: ReadonlyMap<string, SourceReadProof>,
  {
    generation,
    before,
    offered,
    readVersions,
    refreshPrivacy,
    currentRead,
    limit,
  }: {
    generation: number;
    before: number;
    offered: ReadonlyMap<string, SourceOffer>;
    readVersions: ReadonlyMap<string, SourceReadProof>;
    refreshPrivacy: () => number;
    currentRead: (id: string) => string | undefined;
    limit?: number;
  },
): ToolResult {
  if (result.kind !== "structured" || !accepted.size || result.resultType === "record.not_saved")
    return result;
  // The write has already returned. Optional reminders must never
  // convert a committed write into a failure, grant a read or settle
  // coverage. Check only a small subset of the actual accepted ids.
  try {
    if (refreshPrivacy() !== generation) return result;
    for (const read of accepted.values()) read.used = true;
    if (!result.data || typeof result.data !== "object" || Array.isArray(result.data))
      return result;
    const pendingDiscovery: Array<{ id: string; jointDecisionPending?: true }> = [];
    let checked = 0;
    for (const [doc, read] of accepted) {
      if (checked++ === 6) break;
      const id = "source:" + doc;
      const item = offered.get(id);
      if (
        !item ||
        item.sequence > before ||
        item.generation !== generation ||
        item.settled ||
        id.length > 256 ||
        readVersions.get(doc) !== read ||
        item.revision !== read.revision ||
        currentRead(doc) !== read.revision
      )
        continue;
      pendingDiscovery.push(item.joint ? { id, jointDecisionPending: true } : { id });
    }
    if (pendingDiscovery.length && refreshPrivacy() === generation) {
      const data = { ...result.data, pendingDiscovery };
      if (limit === undefined || limit === Infinity || JSON.stringify(data).length <= limit)
        return { ...result, data };
    }
  } catch {
    // A closing reader or a changed permissions fence can make the
    // optional check unavailable. Preserve the actual tool receipt.
  }
  return result;
}
