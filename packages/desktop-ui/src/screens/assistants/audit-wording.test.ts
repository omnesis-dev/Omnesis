// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  decisionText,
  findingLabels,
  modelText,
  stepText,
  stepTitle,
  stopText,
  watchCheckText,
} from "./audit-wording.js";
import type { AuditEvent, Exchange } from "./audit.js";

const step = (kind: string): AuditEvent => ({
  id: "e1",
  taskId: "t1",
  kind,
  createdAt: 1,
  display: { title: "Outbound response", text: "The canonical response.", reductions: [] },
});

it("tells known steps in the owner's words, and others as they were recorded", () => {
  expect(stepTitle(step("egress"))).toBe("Omnesis replied to the assistant");
  expect(stepText(step("egress"))).toBeUndefined();
  expect(stepText(step("approval_requested"))).toBe(
    "The answer stays in your library until you decide.",
  );
  expect(stepTitle(step("released"))).toBe("Outbound response");
  expect(stepText(step("released"))).toBe("The canonical response.");
});

it("names the service that ran, and why it stopped only when it did not finish", () => {
  expect(modelText({ provider: "http", model: "garden-1" })).toBe("Your own server · garden-1");
  expect(modelText({ model: "garden-1" })).toBe("garden-1");
  expect(modelText(undefined)).toBeUndefined();
  expect(stopText("end_turn")).toBeUndefined();
  expect(stopText("error")).toBe("Stopped by an error");
});

it.each([
  ["request_failed", "Omnesis could not verify this automatically."],
  ["output_truncated", "Omnesis could not verify this automatically."],
  ["low_confidence", "The privacy check was not sure enough to decide"],
  ["policy_requires_review", "The privacy check asked for your approval"],
])("a refused unattended request gives the real reason: %s", (fallbackCause, sentence) => {
  const refused = {
    outcome: "not_shared",
    denialReason: "approval_not_available",
    externalAgent: { displayName: "Atlas" },
    review: { fallbackCause, findings: [], rationale: "" },
  } as unknown as Exchange;
  expect(decisionText(refused)).toContain(sentence);
});

it("shows what an unsure check found, and says it was not sure", () => {
  const review = {
    fallbackCause: "low_confidence",
    findings: [{ category: "schedule", subject: "user", detailLevel: "summary" }],
    rationale: "It is unclear whether the date is private.",
  } as unknown as NonNullable<Exchange["review"]>;
  expect(findingLabels(review)).toEqual(["Schedule"]);
  expect(watchCheckText(review, "pending", null)).toContain("not sure enough to decide");
});
