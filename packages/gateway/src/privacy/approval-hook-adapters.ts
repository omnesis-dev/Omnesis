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
        "Review the full condition, reaction, instructions, proposed destination, and grant limits below. A proposed delivery task keeps its separate confirmation; each future Answer retains its own privacy checks.",
      ].join("\n\n"),
      disclosure,
    ),
  };
}

/** Adapt every user-decidable privacy approval to its existing decision path. */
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
      resolve(id, decision, pending) {
        const disclosure = pending.disclosure as Omit<
          PrivacyApprovalDetail,
          "status" | "resolvedAt" | "sharedAt"
        >;
        return privacy.resolveApproval(
          id,
          decision,
          {
            requestId: `approval_hook_${randomUUID()}`,
            authority: "hook",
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
            if (approval.status === "pending" && !approval.firingEstimate?.requiresOwnerApproval)
              result.push(subscriptionPending(approval, snapshot));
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
          return approval.firingEstimate?.requiresOwnerApproval
            ? null
            : subscriptionPending(approval, snapshot);
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "not_found") return null;
          throw error;
        }
      },
      async resolve(id, decision, pending) {
        if (deps.isWatchesEnabled?.() === false)
          throw new SubscriptionServiceError("terminal", "Watches are disabled.");
        return subscriptions.resolveApprovalFromHook(
          id,
          decision,
          (pending.disclosure as { snapshot: SubscriptionApprovalHookSnapshot }).snapshot,
        );
      },
    });
  return adapters;
}
