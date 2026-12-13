// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export const SUBSCRIPTION_APPROVAL = {
  id: "subscription-approval-example",
  subscriptionId: "subscription-example",
  workflowHandle: "workflow-example",
  integration: { displayName: "OpenClaw", source: "token" },
  status: "pending",
  interpretedCondition: {
    summary: "A new project update requests a decision",
    pushDetail: "existence",
  },
  interpretation: {
    summary: "A new project update requests a decision",
    pushDetail: "existence",
  },
  workflowId: "workflow-example",
  integrationDeviceId: "integration-device-example",
  integrationDevice: {
    id: "integration-device-example",
    name: "Fictional OpenClaw integration",
    kind: "agent",
  },
  workflow: {
    id: "workflow-example",
    name: "Fictional workflow",
    purpose: "Review fictional project updates",
  },
  revisionId: "subscription-revision-example",
  revision: 1,
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_086_400_000,
  resolvedAt: null,
  condition: {
    kind: "natural-language",
    description: "a fictional launch update that requests a decision",
  },
  reaction: {
    kind: "agent-workflow",
    instruction: "Review the update, decide whether follow-up is required, and draft a response if useful.",
  },
  categories: ["private communication"],
  policyRevision: "policy-revision-example",
};
