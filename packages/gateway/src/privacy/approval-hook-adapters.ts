// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { SubscriptionServiceError, type SubscriptionService } from "../subscriptions/service.js";
import { approvalHookReview } from "./approval-hook-review.js";
import { digestCandidate } from "./store.js";
import type { PrivacyApprovalDetail } from "@omnesis/types/privacy";
import type { SubscriptionApprovalDetail } from "@omnesis/types";
import type { PrivacyAdminService } from "./admin-service.js";
import type { SubscriptionApprovalHookSnapshot } from "../subscriptions/store-types.js";
import type { ApprovalHookAdapter, ApprovalHookPending } from "./approval-hook.js";

function answerPending(approval: PrivacyApprovalDetail): ApprovalHookPending {
  const { status, resolvedAt: _resolvedAt, sharedAt: _sharedAt, ...disclosure } = approval;
  return {
    kind: "answer",
    id: approval.id,
    status,
    expiresAt: approval.expiresAt,
    disclosure,
    review: approvalHookReview(
      "Share proposed answer",
      [
        `Requester: ${approval.externalAgent.displayName}`,
        `Workflow: ${approval.workflowName}`,
        `Purpose: ${approval.workflowPurpose}`,
        `Question: ${approval.question}`,
        "Decision: share this exact held answer and its citation payload once, or deny it.",
        `Proposed answer:\n${approval.candidateAnswer ?? "The held answer snapshot is unavailable; sharing will be refused."}`,
      ].join("\n\n"),
      disclosure,
    ),
  };
}

type FiringEstimate = NonNullable<SubscriptionApprovalDetail["firingEstimate"]>;

function formatRate(perDay: number): string {
  return new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(perDay);
}

/**
 * Why a watch's firing estimate keeps it from being approved automatically.
 * Unreadable revisions are the reason unless the estimate alone is over a
 * known limit: an estimate without its limit says only that one of the two
 * was over, and the ceiling, never below the estimate, covers both.
 */
function ownerReason(estimate: FiringEstimate): string {
  const limit =
    estimate.autoApprovedPerDay === undefined
      ? "the automatic approval limit"
      : `the automatic approval limit of ${formatRate(estimate.autoApprovedPerDay)} a day`;
  if (estimate.perDay === null) return "how often it would fire is unknown.";
  const unreadable = estimate.unavailableRevisions ?? 0;
  const overByRate =
    estimate.autoApprovedPerDay !== undefined && estimate.perDay > estimate.autoApprovedPerDay;
  if (overByRate || unreadable === 0) return `it would fire more often than ${limit}.`;
  const one = unreadable === 1;
  const revisions = one ? "1 older document revision" : `${unreadable} older document revisions`;
  return estimate.ceilingPerDay === undefined
    ? `how often it would fire is unknown, because ${revisions} could not be read and this watch's shape does not bound what ${one ? "it" : "they"} would add.`
    : `${revisions} could not be read; had ${one ? "it" : "they all"} matched, it could fire about ${formatRate(estimate.ceilingPerDay)} a day, more than ${limit}.`;
}

/**
 * The expected activity the app shows beside a watch request, and why it
 * needs the owner's attention when it does, in the app's own words.
 */
export function firingEstimateReview(estimate: FiringEstimate): string {
  const lines: string[] = [];
  if (estimate.perDay === null)
    lines.push("There is not enough history yet to say how often it would fire.");
  else if (estimate.perDay < 0.05) lines.push("Rarely: it would not have fired in recent history.");
  else if (estimate.basis === "nominations")
    lines.push(
      `Up to about ${formatRate(estimate.perDay)} a day, judging by recent history. It fires only on a real match, so likely fewer.`,
    );
  else lines.push(`About ${formatRate(estimate.perDay)} a day, judging by recent history.`);
  const unreadable = estimate.unavailableRevisions ?? 0;
  if (unreadable > 0)
    lines.push("Some older documents could not be read, so this is a rough guess.");
  if (estimate.shortWindowDays !== undefined) lines.push("Based on less than a day of history.");
  if (estimate.requiresOwnerApproval) lines.push(`Needs your approval: ${ownerReason(estimate)}`);
  return `Expected activity: ${lines.join(" ")}`;
}

function subscriptionPending(
  approval: SubscriptionApprovalDetail,
  snapshot: SubscriptionApprovalHookSnapshot,
): ApprovalHookPending {
  const { status, resolvedAt: _resolvedAt, firingEstimate, ...detail } = approval;
  const disclosure = {
    ...detail,
    ...(firingEstimate
      ? {
          firingEstimate: {
            perDay: firingEstimate.perDay,
            basis: firingEstimate.basis,
            ...(firingEstimate.unavailableRevisions
              ? { unavailableRevisions: firingEstimate.unavailableRevisions }
              : {}),
            ...(firingEstimate.ceilingPerDay !== undefined
              ? { ceilingPerDay: firingEstimate.ceilingPerDay }
              : {}),
            ...(firingEstimate.autoApprovedPerDay !== undefined
              ? { autoApprovedPerDay: firingEstimate.autoApprovedPerDay }
              : {}),
            requiresOwnerApproval: firingEstimate.requiresOwnerApproval,
          },
        }
      : {}),
    // Include the grant material as well as the explanation displayed by the app.
    snapshot,
    grant: {
      pushDetail: "existence",
      subscriptionExpiresAt: snapshot.subscriptionExpiresAt,
      maxLifetimeMs: snapshot.grantMaxLifetimeMs,
    },
    disclosureCategories: JSON.parse(snapshot.disclosureCategoriesJson) as unknown,
    privacyReview: snapshot.privacyReviewJson
      ? (JSON.parse(snapshot.privacyReviewJson) as unknown)
      : null,
  };
  return {
    kind: "subscription",
    id: approval.id,
    status,
    expiresAt: approval.expiresAt,
    disclosure,
    review: approvalHookReview(
      "Allow proposed watch",
      [
        `Requester: ${approval.integration.displayName}`,
        `Workflow: ${approval.workflow.name}`,
        `Purpose: ${approval.workflow.purpose}`,
        "Decision: allow the watch's existence-only signals for the categories below, bounded by its lifetime and the grant duration shown below, or deny it.",
        ...(firingEstimate ? [firingEstimateReview(firingEstimate)] : []),
        "Review the full condition, reaction, instructions, proposed destination, and grant limits below. A Claude task the agent proposed is confirmed separately, as its own approval; each future Answer retains its own privacy checks.",
      ].join("\n\n"),
      disclosure,
    ),
  };
}

/**
 * Adapt every privacy approval the owner decides in the app to its existing
 * decision path, including watch requests whose firing estimate needs the
 * owner: their review carries the same warning the app shows.
 */
export function createApprovalHookAdapters(deps: {
  privacyAdminService: PrivacyAdminService;
  subscriptionService?: SubscriptionService;
  isWatchesEnabled?: () => boolean;
}): ApprovalHookAdapter[] {
  const privacy = deps.privacyAdminService;
  const adapters: ApprovalHookAdapter[] = [
    {
      kind: "answer",
      async list() {
        const result: ApprovalHookPending[] = [];
        let cursor: string | undefined;
        do {
          const page = privacy.listApprovalPage("pending", 200, cursor);
          for (const item of page.approvals) {
            const detail = privacy.getApproval(item.id);
            if (detail?.status === "pending") result.push(answerPending(detail));
            if (result.length > 0 && result.length % 32 === 0) await yieldToEventLoop();
          }
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        return result;
      },
      get(id) {
        const detail = privacy.getApproval(id);
        return detail ? answerPending(detail) : null;
      },
      resolve(id, decision, pending, authority) {
        const disclosure = pending.disclosure as Omit<
          PrivacyApprovalDetail,
          "status" | "resolvedAt" | "sharedAt"
        >;
        return privacy.resolveApproval(
          id,
          decision,
          {
            requestId: `${authority === "hook" ? "approval_hook" : "approval_chat"}_${randomUUID()}`,
            authority,
            deviceId: null,
            tokenId: null,
          },
          disclosure.candidateAnswer === null
            ? undefined
            : digestCandidate(disclosure.candidateAnswer, disclosure.candidateCitations),
        );
      },
    },
  ];
  const subscriptions = deps.subscriptionService;
  if (subscriptions)
    adapters.push({
      kind: "subscription",
      async list() {
        if (deps.isWatchesEnabled?.() === false) return [];
        const result: ApprovalHookPending[] = [];
        let cursor: string | undefined;
        do {
          const page = subscriptions.listApprovalPage("pending", 200, cursor);
          for (const item of page.approvals) {
            const { approval, snapshot } = subscriptions.getApprovalHookState(item.id);
            if (approval.status === "pending") result.push(subscriptionPending(approval, snapshot));
            if (result.length > 0 && result.length % 32 === 0) await yieldToEventLoop();
          }
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        return result;
      },
      get(id) {
        if (deps.isWatchesEnabled?.() === false) return null;
        try {
          const { approval, snapshot } = subscriptions.getApprovalHookState(id);
          return subscriptionPending(approval, snapshot);
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "not_found") return null;
          throw error;
        }
      },
      async resolve(id, decision, pending, authority) {
        if (deps.isWatchesEnabled?.() === false)
          throw new SubscriptionServiceError("terminal", "Watches are disabled.");
        return subscriptions.resolveApprovalFromHook(
          id,
          decision,
          (pending.disclosure as { snapshot: SubscriptionApprovalHookSnapshot }).snapshot,
          authority,
        );
      },
    });
  return adapters;
}
