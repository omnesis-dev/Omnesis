// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSchemaSetup } from "../data/schema.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import {
  beginAnswerTask,
  completeAnswerTask,
  digestCandidate,
  getPrivacyApproval,
} from "../privacy/store.js";
import { createSubscription } from "../subscriptions/store-mutations.js";
import { getSubscriptionApproval } from "../subscriptions/store-queries.js";
import { writerHandlers } from "./writer-handlers.js";
import type { PrivacyReviewRecord } from "@omnesis/types/privacy";

const review: PrivacyReviewRecord = {
  recipeVersion: "test",
  provider: "test",
  model: "test",
  confidence: 1,
  policyRevision: "policy-example",
  findings: [],
  rationale: "Fictional proposal needs approval.",
};

describe("hook decision expiry at writer execution", () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(":memory:");
    runSchemaSetup(db);
    vi.spyOn(Date, "now").mockReturnValue(6_000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  it.each(["app", "hook"] as const)(
    "cannot release an answer whose %s decision waited past its expiry",
    (authority) => {
      const begun = beginAnswerTask(db, {
        ownerId: "token:fictional-agent",
        clientRequestId: "example-request",
        question: "A fictional question?",
        ids: {
          workflowId: "workflow-example",
          conversationId: "conversation-example",
          taskId: "task-example",
        },
        now: 100,
        workflowExpiresAt: 10_000,
      });
      completeAnswerTask(db, {
        taskId: begun.taskId,
        ownerId: "token:fictional-agent",
        review,
        now: 200,
        outcome: {
          kind: "approval",
          approvalId: "approval-example",
          candidateAnswer: "Fictional held answer.",
          candidateDigest: digestCandidate("Fictional held answer."),
          candidateCitations: [],
          releaseStatus: "released",
          reductions: [],
          expiresAt: 5_000,
        },
      });
      const result = writerHandlers["privacy.approvalResolve"](db, {
        approvalId: "approval-example",
        action: "approve",
        releaseId: "release-example",
        now: 300,
        requestContext: {
          requestId: "hook-example",
          ...(authority === "hook" ? { authority: "hook" as const } : {}),
          tokenId: null,
          deviceId: null,
        },
      });
      expect(result?.status).toBe("denied");
      expect(getPrivacyApproval(db, "approval-example", 6_000)?.status).toBe("expired");
      expect(
        db.prepare("SELECT COUNT(*) AS n FROM answer_tasks WHERE release_id IS NOT NULL").get(),
      ).toEqual({ n: 0 });
    },
  );

  it.each(["app", "hook"] as const)(
    "cannot mint a Watch grant whose %s decision waited past its expiry",
    (authority) => {
      const deviceId = createDevice(db, { name: "Fictional integration", kind: "cli" }).id;
      expect(
        createSubscription(db, {
          id: "sub-example",
          approvalId: "sapp-example",
          workflowId: "workflow-example",
          owner: { kind: "device", deviceId },
          ownerId: `device:${deviceId}`,
          clientRequestId: "example-request",
          requestFingerprint: "example-fingerprint",
          condition: {
            kind: "natural-language",
            description: "When a fictional inventory changes",
          },
          reaction: { kind: "agent-workflow", instruction: "Review the fictional inventory." },
          interpretation: { summary: "Fictional inventory changed", pushDetail: "existence" },
          compiledPlan: {
            version: 5,
            predicate: {
              kind: "watch-v2",
              watchId: "watch-example",
              watchName: "fictional-inventory",
              evidence: "documents",
              authoredBy: "integration",
            },
          },
          compilerVersion: "test",
          privacyCategories: ["documents"],
          policyRevision: "policy-example",
          createdAt: 100,
          expiresAt: 10_000,
          approvalExpiresAt: 5_000,
          workflowName: "Fictional inventory",
          workflowPurpose: "Review a fictional inventory.",
          createWorkflow: true,
          workflowExpiresAt: 10_000,
        }).outcome,
      ).toBe("created");
      const result = writerHandlers["subscriptions.resolveApproval"](db, {
        approvalId: "sapp-example",
        decision: "approve",
        resolvedBy:
          authority === "hook"
            ? { kind: "hook" }
            : { kind: "device", tokenId: null, deviceId: null },
        policyRevision: "policy-example",
        grantId: "grant-example",
        grantExpiresAt: 10_000,
        resolvedAt: 300,
      });
      expect(result.outcome).toBe("expired");
      expect(getSubscriptionApproval(db, "sapp-example", 6_000)?.status).toBe("expired");
      expect(db.prepare("SELECT COUNT(*) AS n FROM subscription_grants").get()).toEqual({ n: 0 });
    },
  );
});
