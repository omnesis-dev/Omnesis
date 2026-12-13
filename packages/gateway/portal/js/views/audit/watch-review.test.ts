// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// What a watch review says about how a watch request ended and what the
// privacy check decided. All fixture data is invented.

import { describe, expect, test } from "vitest";

import {
  watchReviewAgentName,
  watchReviewCheckCopy,
  watchReviewOutcome,
  watchReviewPath,
  watchReviewRowSentence,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./watch-review.js";

const review = {
  recipeVersion: "v1",
  provider: "example",
  model: "reviewer-1",
  confidence: 0.9,
  policyRevision: "policy-rev-1",
  policyFamilyId: "family-1",
  policyFamilyName: "Everyday",
  findings: [
    {
      category: "schedule",
      detailLevel: "general",
      subject: "user",
      disposition: "allow",
      description: "Learns when a calendar change happens.",
    },
  ],
  rationale: "Only says that a change happened.",
};

const STATUSES = ["pending", "approved", "denied", "expired"] as const;
const DECIDERS = ["policy", "hook", "owner", "operator", null, undefined] as const;

/** Every outcome label, keyed `status/resolvedBy/reviewed`. */
const EXPECTED: Record<string, { label: string; tone: string }> = {};
for (const decider of DECIDERS) {
  for (const reviewed of [true, false]) {
    const key = (status: string) => `${status}/${String(decider)}/${reviewed}`;
    EXPECTED[key("pending")] = reviewed
      ? { label: "Your privacy policy asks you", tone: "review" }
      : { label: "Waiting for you", tone: "review" };
    EXPECTED[key("approved")] =
      decider === "policy"
        ? { label: "Allowed by your privacy policy", tone: "released" }
        : decider === "owner" || decider === "operator"
          ? { label: "You approved", tone: "released" }
          : { label: "Approved", tone: "released" };
    EXPECTED[key("denied")] =
      decider === "policy"
        ? { label: "Refused by your privacy policy", tone: "kept" }
        : decider === "owner" || decider === "operator"
          ? { label: "You declined", tone: "kept" }
          : { label: "Not allowed", tone: "kept" };
    if (decider === "hook") {
      EXPECTED[key("approved")] = { label: "Approved by your approval service", tone: "released" };
      EXPECTED[key("denied")] = { label: "Declined by your approval service", tone: "kept" };
    }
    EXPECTED[key("expired")] = { label: "Expired without a decision", tone: "unknown" };
  }
}

describe("a watch request's outcome", () => {
  for (const status of STATUSES) {
    for (const decider of DECIDERS) {
      for (const reviewed of [true, false]) {
        test(`${status}, decided by ${String(decider)}, ${reviewed ? "reviewed" : "not reviewed"}`, () => {
          const outcome = watchReviewOutcome({
            status,
            resolvedBy: decider,
            privacyReview: reviewed ? review : null,
          });
          expect({ label: outcome.label, tone: outcome.tone }).toEqual(
            EXPECTED[`${status}/${String(decider)}/${reviewed}`],
          );
          expect(outcome.sentence.length).toBeGreaterThan(0);
        });
      }
    }
  }

  test("reads a listing row's reviewed flag as the detail reads its review", () => {
    expect(watchReviewOutcome({ status: "pending", reviewed: true }).label).toBe(
      watchReviewOutcome({ status: "pending", privacyReview: { findings: [] } }).label,
    );
    expect(watchReviewOutcome({ status: "pending", reviewed: false }).label).toBe(
      watchReviewOutcome({ status: "pending", privacyReview: null }).label,
    );
  });

  test("names who decided in its sentence", () => {
    expect(watchReviewOutcome({ status: "approved", resolvedBy: "policy" }).sentence).toBe(
      "Your privacy policy allowed this watch without asking you.",
    );
    expect(watchReviewOutcome({ status: "denied", resolvedBy: "owner" }).sentence).toBe(
      "You declined this watch. It does not run.",
    );
    expect(watchReviewOutcome({ status: "pending", privacyReview: null }).sentence).toBe(
      "Waiting for you to decide. The watch does not run until you approve it.",
    );
  });

  test("says it cannot read a status this build does not know", () => {
    expect(watchReviewOutcome({ status: "archived", resolvedBy: "policy" })).toMatchObject({
      label: "Status not recognised",
      tone: "unknown",
    });
  });
});

describe("the privacy check card", () => {
  test("is absent when no review ran", () => {
    for (const status of STATUSES) {
      for (const decider of DECIDERS) {
        expect(watchReviewCheckCopy({ status, resolvedBy: decider, privacyReview: null })).toBeNull();
      }
    }
  });

  test("says what the policy decided when the policy decided", () => {
    expect(watchReviewCheckCopy({ status: "approved", resolvedBy: "policy", privacyReview: review })).toBe(
      "Your privacy policy allows this watch.",
    );
    expect(watchReviewCheckCopy({ status: "denied", resolvedBy: "policy", privacyReview: review })).toBe(
      "Your privacy policy does not allow this watch.",
    );
  });

  test("says the policy asked when someone else decided", () => {
    expect(watchReviewCheckCopy({ status: "pending", resolvedBy: null, privacyReview: review })).toBe(
      "Your privacy policy asks you to decide.",
    );
    for (const status of ["approved", "denied", "expired"]) {
      expect(watchReviewCheckCopy({ status, resolvedBy: "owner", privacyReview: review })).toBe(
        "Your privacy policy asked you to decide.",
      );
    }
  });

  test("says the automatic check could not complete when it fell back", () => {
    expect(
      watchReviewCheckCopy({
        status: "pending",
        resolvedBy: null,
        privacyReview: { ...review, fallbackCause: "request_failed" },
      }),
    ).toBe("The automatic privacy check could not complete, so it left the decision to you.");
  });
});

describe("naming and addressing a review", () => {
  test("uses the agent's narrative name, without its registry slug", () => {
    expect(
      watchReviewAgentName({
        integration: { displayName: "Atlas (openclaw)", narrativeName: "Atlas", integrationSlug: "openclaw" },
      }),
    ).toBe("Atlas");
    expect(watchReviewAgentName({ connection: { grantId: "g", name: "Notebook app" } })).toBe("Notebook app");
  });

  test("a list row says what the agent asked for, with a space after its name", () => {
    const integration = { displayName: "Atlas (openclaw)", narrativeName: "Atlas" };
    expect(watchReviewRowSentence({ integration, revision: 1 })).toBe("Atlas asked for a watch");
    expect(watchReviewRowSentence({ integration, revision: 3 })).toBe("Atlas asked to change a watch");
  });

  test("encodes the approval id into the Audit path", () => {
    expect(watchReviewPath("approval/1")).toBe("/portal/audit/watches/reviews/approval%2F1");
  });
});
