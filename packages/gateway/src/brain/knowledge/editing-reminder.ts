// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { serializeToolResultForModel } from "@omnesis/agent";
import { ClaimMarkupError, parseClaimMarkup } from "./claims.js";
import type { KnowledgeEditingSnapshot } from "./dependency-receipts.js";

/** A reminder of an existing read. Never stage a cursor, source or edit receipt here. */
export function editingReminder(
  node: KnowledgeEditingSnapshot["node"],
  focusClaimId: string | undefined,
  maxCharacters: number,
  timeZone?: string,
) {
  const fits = (data: object) =>
    serializeToolResultForModel(
      { kind: "structured", resultType: "knowledge_fetch", data },
      { timeZone },
    ).length <= maxCharacters;
  const reminder = {
    id: node.id,
    revision: node.revision,
    alreadyRead: true,
    next: "This run read this entire revision. Use knowledge_edit directly. For changed claims use knowledge_reference for every ref in the changed top-level tree, including reused refs. To see a tagged tree add focusClaimId to this fetch. For the full page add replay:true instead.",
  };
  if (!fits(reminder)) return;
  if (focusClaimId) {
    // A nested claim alone can miss qualifications in a parent or a sibling.
    // Return a complete top-level tree or none of it, never an edit fragment.
    let tree: { claimId: string; taggedClaim: string } | undefined;
    try {
      const parsed = parseClaimMarkup(node.markdown);
      const byId = new Map(parsed.claims.map((claim) => [claim.id, claim]));
      let claim = byId.get(focusClaimId);
      while (claim?.parentId) claim = byId.get(claim.parentId);
      if (claim)
        tree = {
          claimId: claim.id,
          taggedClaim: node.markdown.slice(claim.sourceSpan.start, claim.sourceSpan.end),
        };
    } catch (error) {
      if (error instanceof ClaimMarkupError) return;
      throw error;
    }
    if (tree) {
      const focused = { ...reminder, ...tree };
      if (fits(focused)) return focused;
    }
    const unavailable = {
      ...reminder,
      focus: tree
        ? "Tree too large. Use replay:true."
        : "Claim not found. Check its id or use replay:true.",
    };
    return fits(unavailable) ? unavailable : undefined;
  }
  const pending = node.claims.filter((claim) => claim.verification !== "verified");
  if (pending.length) {
    const sample = {
      ...reminder,
      notVerified: pending.length,
      sampleClaimIds: pending.slice(0, 12).map((claim) => claim.id),
    };
    if (fits(sample)) return sample;
  }
  return reminder;
}
