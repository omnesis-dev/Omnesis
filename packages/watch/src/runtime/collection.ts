// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { MAX_COLLECTION_MEMBERS, type CollectionNode } from "../dsl/schema.js";
import { instantMs } from "../time/instant.js";
import { evaluateMap, evaluatePredicate, type EvaluationScope } from "./evaluate.js";
import { hashKey, type CollectionEvidence, type NodeCell } from "./state.js";

/**
 * A group occupies one ordinary cell. Its members, including withdrawals, are
 * slots in the same row. Bound both dimensions, and the evidence inherited
 * from upstream collections, so one arm never has unbounded work to do.
 */
export const MAX_COLLECTION_GROUPS = 128;
const MAX_EVIDENCE_PER_GROUP = 1024;

type Update =
  | { kind: "quarantined" | "ignored" | "full"; detail: string }
  | {
      kind: "updated";
      slots: NodeCell["slots"];
      aggregate: Record<string, number>;
      level: boolean;
      fired: boolean;
      contributors: CollectionEvidence[];
    };

/** Only references survive, including those carried by a join or earlier collection. */
function evidenceOf(
  provenance: ReadonlyMap<string, NodeCell["provenance"][string]>,
): CollectionEvidence[] {
  const evidence: CollectionEvidence[] = [];
  for (const entry of provenance.values()) {
    if (entry.documentId !== undefined) {
      evidence.push({ documentId: entry.documentId, ...(entry.item && { item: entry.item }) });
    }
    if (entry.contributors) evidence.push(...entry.contributors);
  }
  return evidence;
}

/**
 * One replacement, with no side effects until the caller commits the new cell.
 * A withdrawal leaves a timestamp in its slot: otherwise an older acceptance
 * arriving on the next sync could bring the member back.
 */
export function updateCollection(
  node: CollectionNode,
  existing: NodeCell | null,
  signal: {
    seq: number;
    atMs: number;
    payload: Record<string, unknown>;
    provenance: ReadonlyMap<string, NodeCell["provenance"][string]>;
  },
  scope: EvaluationScope,
): Update {
  const { member, active, value, revision } = evaluateMap(
    {
      member: node.member,
      ...(node.active !== undefined && { active: node.active }),
      ...(node.value !== undefined && { value: node.value }),
      ...(node.updated_at !== undefined && { revision: node.updated_at }),
    },
    { ...scope, edge: signal.payload },
  );
  if (!(typeof member === "string" && member.trim()) && !Number.isSafeInteger(member)) {
    return { kind: "quarantined", detail: "missing or invalid collection member" };
  }
  const at = node.updated_at === undefined ? signal.atMs : instantMs(revision);
  if (at === null) return { kind: "quarantined", detail: "invalid collection revision timestamp" };

  const id = hashKey({ member });
  const prior = existing?.slots[id];
  if (
    prior &&
    typeof prior.payload.at === "number" &&
    (at < prior.payload.at || (at === prior.payload.at && signal.seq <= prior.seq))
  ) {
    return { kind: "ignored", detail: "stale or duplicate collection update" };
  }

  const present = node.active === undefined ? true : active;
  if (typeof present !== "boolean") {
    return { kind: "quarantined", detail: "missing or invalid collection membership flag" };
  }
  // The journal can carry DECIMAL columns as decimal text. Do not coerce
  // missing values or empty strings into a zero contribution.
  const amount =
    !present || node.value === undefined
      ? 0
      : typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value)
        ? Number(value)
        : value;
  if (
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    Math.abs(amount) > Number.MAX_SAFE_INTEGER
  ) {
    return { kind: "quarantined", detail: "missing or invalid collection value" };
  }
  const slots = { ...existing?.slots };
  if (!prior && Object.keys(slots).length >= MAX_COLLECTION_MEMBERS) {
    return { kind: "full", detail: "collection member limit reached" };
  }
  slots[id] = {
    seq: signal.seq,
    payload: { at, present, amount },
    ...(present && { evidence: evidenceOf(signal.provenance) }),
  };

  // Recompute in event order, oldest evidence first. Replacements cannot accumulate
  // rounding drift, and a withdrawal must remove the member's evidence as well.
  const contributors: CollectionEvidence[] = [];
  let count = 0;
  let total = 0;
  for (const slot of Object.values(slots).sort((a, b) => a.seq - b.seq)) {
    if (!slot.payload.present) continue;
    count++;
    total += Number(slot.payload.amount);
    // An unsafe intermediate sum can silently round back into the safe range.
    if (!Number.isFinite(total) || Math.abs(total) > Number.MAX_SAFE_INTEGER)
      return { kind: "quarantined", detail: "collection total overflow" };
    if (slot.evidence) {
      if (contributors.length + slot.evidence.length > MAX_EVIDENCE_PER_GROUP) {
        return { kind: "full", detail: "collection evidence limit reached" };
      }
      contributors.push(...slot.evidence);
    }
  }
  const aggregate = { count, ...(node.value !== undefined && { total }) };
  const level = evaluatePredicate(node.fire_when, aggregate);
  return {
    kind: "updated",
    slots,
    aggregate,
    level,
    fired: level && !existing?.level,
    contributors,
  };
}
