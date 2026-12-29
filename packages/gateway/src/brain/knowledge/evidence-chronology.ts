// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

const MAX_EPOCH_MS = 8640000000000000;
export const claimInstant = z.number().int().min(-MAX_EPOCH_MS).max(MAX_EPOCH_MS);
export function validClaimBounds(from: number | null, until: number | null) {
  return (
    [from, until].every(
      (value) => value === null || (Number.isSafeInteger(value) && Math.abs(value) <= MAX_EPOCH_MS),
    ) &&
    (from === null || until === null || from < until)
  );
}

export function claimWindow(
  { validFrom, validUntil }: { validFrom: number | null; validUntil: number | null },
  at: number,
) {
  if (
    !Number.isSafeInteger(at) ||
    Math.abs(at) > MAX_EPOCH_MS ||
    !validClaimBounds(validFrom, validUntil)
  )
    return "invalid";
  if (validFrom !== null && at < validFrom) return "future";
  if (validUntil !== null && at >= validUntil) return "expired";
  return validFrom === null && validUntil === null ? "undated" : "active";
}

interface ScopedClaim {
  validFrom: number | null;
  validUntil: number | null;
  parentId?: string | null;
}

/** A child cannot extend an enclosing interval. An undated qualifier still
 * travels with it and cannot establish a date on its own. Missing or cyclic
 * ancestry cannot establish an active interval. */
export function scopedClaimWindow(
  claim: ScopedClaim,
  at: number,
  byId: ReadonlyMap<string, ScopedClaim>,
  limit = byId.size,
) {
  const window = claimWindow(claim, at);
  if (window !== "active" && window !== "undated") return window;
  let current = claim;
  for (let depth = 1; current.parentId; depth++) {
    const parent = byId.get(current.parentId);
    if (!parent || depth >= limit) return "invalid";
    const enclosing = claimWindow(parent, at);
    if (enclosing !== "active" && enclosing !== "undated") return enclosing;
    current = parent;
  }
  return window;
}

// Interactive reads receive an opaque document. Decode only the bounded,
// already authorized pointers. Never resolve a raw revision or a missing ref.
const provenanceSchema = z.looseObject({
  claims: z
    .array(
      z.looseObject({
        id: z.string(),
        parentId: z.string().optional(),
        validFrom: z.number().nullable(),
        validUntil: z.number().nullable(),
        epistemicStatus: z.string(),
        modality: z.string(),
        supportLogic: z.enum(["all", "any"]),
        incomplete: z.boolean().optional(),
      }),
    )
    .max(32),
  items: z
    .array(
      z.looseObject({
        claimId: z.string(),
        documentId: z.string(),
        relation: z.string(),
        stale: z.boolean(),
        sourceCreatedAt: z.string().nullable(),
      }),
    )
    .max(32),
  truncated: z.boolean(),
});
const contextSchema = z.looseObject({ provenance: provenanceSchema });
type Provenance = Pick<z.infer<typeof provenanceSchema>, "claims" | "items" | "truncated">;

/** Claim intervals describe events. Source dates only order the reading list
 * within a claim. Indices refer to provenance.items, avoiding duplicate payloads. */
export function selectKnowledgeChronology(
  provenance: Provenance,
  at: number,
  explicit = false,
  rechecks?: ReadonlyMap<string, string>,
) {
  const byId = new Map(provenance.claims.map((claim) => [claim.id, claim]));
  const ordered = provenance.items
    .map((item, index) => ({ item, index, date: Date.parse(item.sourceCreatedAt ?? "") }))
    .sort(
      (a, b) =>
        (Number.isFinite(a.date) ? a.date : Infinity) -
          (Number.isFinite(b.date) ? b.date : Infinity) || a.index - b.index,
    );
  const blockers = new Map<string, string>();
  const timeline = [...provenance.claims]
    .sort(
      (a, b) =>
        (a.validFrom ?? a.validUntil ?? Infinity) - (b.validFrom ?? b.validUntil ?? Infinity) ||
        a.id.localeCompare(b.id),
    )
    .map((claim) => {
      const window = scopedClaimWindow(claim, at, byId);
      const refs = ordered.filter(({ item }) => item.claimId === claim.id);
      const supports = refs.filter(({ item }) => item.relation === "supports");
      const conflicts = refs.filter(({ item }) => item.relation === "contradicts");
      const blocker =
        conflicts.length || claim.epistemicStatus === "disputed"
          ? "conflict"
          : claim.modality === "question" || claim.epistemicStatus === "unsupported"
            ? "unresolved"
            : claim.incomplete || !supports.length
              ? "support_unavailable"
              : supports.some(({ item }) => item.stale)
                ? "stale_support"
                : rechecks?.get(claim.id);
      if (blocker) blockers.set(claim.id, blocker);
      const reason =
        window === "invalid"
          ? "invalid_interval"
          : window === "expired" || window === "future"
            ? "outside_interval"
            : explicit && window === "undated"
              ? "unknown_interval"
              : blocker;
      return {
        claimId: claim.id,
        window,
        logic: claim.supportLogic,
        supportItems: supports.map(({ index }) => index),
        ...(conflicts.length ? { conflictItems: conflicts.map(({ index }) => index) } : {}),
        ...(reason ? { reason } : {}),
      };
    });
  // A dated child can precede an undated qualifier in the timeline. Inherit
  // evidence problems even when the qualifier itself shows a date warning.
  // Keep each row's own pointers and its more specific reason intact.
  for (const row of timeline) {
    let parent = byId.get(row.claimId)?.parentId;
    for (let depth = 1; parent && !row.reason && depth < byId.size; depth++) {
      const blocker = blockers.get(parent);
      if (blocker) row.reason = blocker;
      parent = byId.get(parent)?.parentId;
    }
  }
  return {
    ...(explicit ? { asOf: at } : {}),
    timeline,
    ...(provenance.truncated ? { truncated: true } : {}),
    ...(!timeline.some((item) => !item.reason)
      ? { unavailable: provenance.truncated ? "incomplete_coverage" : "no_uncontested_support" }
      : {}),
  };
}

/** A historical lens can narrow an interactive read, never elevate it. The
 * normal fetch has registered a citation for the current projection only. */
export function historicalKnowledgeContext(value: unknown, asOf: number) {
  const parsed = contextSchema.safeParse(value);
  if (!parsed.success) return undefined;
  return {
    ...parsed.data,
    answerPolicy: { mode: "source_checks", asOf },
    verifiedSupport: [],
    chronology: selectKnowledgeChronology(parsed.data.provenance, asOf, true),
    guidance:
      "This is the current readable summary viewed at the requested event time, not an archive of what was known then. Use only active intervals (validFrom inclusive, validUntil exclusive). Unknown dates cannot establish historical state. Read supporting documents with fetch_many and resolve conflicts before answering. " +
      chronologyGuidance,
  };
}
export const chronologyGuidance =
  "Enclosing dates and evidence apply. Check parent claims for inherited conflicts. Indices are zero-based positions in provenance.items ordered by source creation within a claim. For all, read the whole support group together. For any, check a sufficient alternative. Read conflictItems too. Missing or stale pointers need fresh source checks. Source timestamps do not date events.";
