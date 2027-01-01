// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { boundKnowledgeReview } from "./planner.js";
import { readKnowledgeOwner } from "./owner-adapters.js";
import { wikiEditorialSignals } from "./wiki-review-signals.js";
import type Database from "better-sqlite3";
import type { KnowledgeNode } from "./types.js";
import type { ResolvedBrainSettings } from "../config.js";

export function knowledgeReviewSignals(db: Database.Database, node: KnowledgeNode, now: number) {
  const owner =
    node.kind === "loop" ? readKnowledgeOwner(db, "loop", node.ownerId ?? node.id) : null;
  const fields = owner?.canonicalFields ?? node.canonicalFields;
  const deadline = fields.deadline;
  const deadlineText =
    typeof deadline === "string"
      ? deadline
      : deadline && typeof deadline === "object" && "date" in deadline
        ? deadline.date
        : null;
  const parsed = typeof deadlineText === "string" ? Date.parse(deadlineText) : NaN;
  const deadlineAt =
    node.kind === "loop" && fields.state === "open" && Number.isFinite(parsed) ? parsed : null;
  const importance =
    typeof fields.importance === "number" ? fields.importance : (node.metadata.importance ?? 0);
  const claims = db
    .prepare<[string], { total: number; uncertain: number }>(
      "SELECT COUNT(*) AS total,COALESCE(SUM(verification!='verified' OR epistemic_status!='asserted'),0) AS uncertain FROM knowledge_claims WHERE node_id=?",
    )
    .get(node.id)!;
  // Evidence verification may cover an incremental edit, not the wiki's full scope.
  const last =
    node.kind === "wiki"
      ? (node.metadata.lastReviewedAt ?? node.createdAt)
      : Math.max(
          node.metadata.lastVerifiedAt ?? node.createdAt,
          node.metadata.lastReviewedAt ?? node.createdAt,
        );
  const checkpointAt = [node.metadata.checkpointAt, deadlineAt].filter(
    (value): value is number =>
      typeof value === "number" && value > (node.metadata.lastReviewedAt ?? 0),
  );
  // Scheduling receipts have no bearing on the value of the next review.
  const { quietReviews: _quietReviews, ...metadata } = node.metadata;
  return {
    id: node.id,
    kind: node.kind,
    now,
    validity: node.validity,
    metadata,
    importance,
    deadlineAt,
    canonicalState: typeof fields.state === "string" ? fields.state : null,
    claims,
    editorial: wikiEditorialSignals(db, node),
    lastMeaningfulReviewAt: last,
    checkpointAt: checkpointAt.length ? Math.min(...checkpointAt) : null,
    ageSinceReviewMs: Math.max(0, now - last),
  };
}

function reviewBound(
  signals: ReturnType<typeof knowledgeReviewSignals>,
  cfg: ResolvedBrainSettings["knowledge"],
  proposedAt: number | null,
) {
  const now = signals.now;
  return boundKnowledgeReview({
    now,
    lastVerifiedAt: signals.lastMeaningfulReviewAt,
    createdAt: signals.lastMeaningfulReviewAt,
    proposedAt,
    checkpointAt:
      signals.checkpointAt !== null &&
      signals.checkpointAt - cfg.checkpointLeadMs > (signals.metadata.lastReviewedAt ?? 0)
        ? signals.checkpointAt
        : null,
    maxIntervalMs: cfg.maxReviewIntervalMs,
    checkpointLeadMs: cfg.checkpointLeadMs,
  });
}

export function mandatoryKnowledgeReview(
  signals: ReturnType<typeof knowledgeReviewSignals>,
  cfg: ResolvedBrainSettings["knowledge"],
) {
  const due = reviewBound(signals, cfg, null) <= signals.now;
  if (!due && signals.validity !== "stale") return null;
  return {
    decision: "now" as const,
    nextReviewAt: signals.now,
    reason: due ? "fairness_or_checkpoint" : "stale_support",
  };
}

/** A bounded score protocol: very low => dormant, low => defer, uncertainty => now. */
export function decideKnowledgeReview(
  signals: ReturnType<typeof knowledgeReviewSignals>,
  score: number | null,
  cfg: ResolvedBrainSettings["knowledge"],
  thresholds: Pick<ResolvedBrainSettings["thresholds"], "reviewNow" | "reviewDormant">,
): { decision: "now" | "defer" | "dormant"; nextReviewAt: number; reason: string } {
  const now = signals.now;
  const mandatory = mandatoryKnowledgeReview(signals, cfg);
  if (mandatory) return mandatory;
  if (score === null || !Number.isFinite(score) || score >= thresholds.reviewNow)
    return {
      decision: "now",
      nextReviewAt: now,
      reason:
        score === null || !Number.isFinite(score) ? "decision_unavailable" : "decision_review",
    };
  if (score < thresholds.reviewDormant)
    return {
      decision: "dormant",
      nextReviewAt: reviewBound(signals, cfg, null),
      reason: "decision_dormant_with_backstop",
    };
  const importance = Math.max(0, Math.min(1, signals.importance));
  const volatility = Math.max(0, Math.min(1, signals.metadata.volatility ?? 0));
  const delay = importance >= 0.7 || volatility >= 0.7 ? cfg.soonDelayMs : cfg.routineDelayMs;
  return {
    decision: "defer",
    nextReviewAt: reviewBound(signals, cfg, now + Math.max(60_000, delay)),
    reason: "decision_bounded_deferral",
  };
}
