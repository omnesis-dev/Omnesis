// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

/**
 * Where an Answer rule's connections may ask the owner for an approval inside
 * the agent's own app, beside the Omnesis app, the portal and the approval
 * hook, which can always decide.
 */
export interface AgentAppApprovals {
  /** An MCP Apps card in the chat. It follows a decision made elsewhere. */
  cards: boolean;
  /**
   * A question a client without cards asks through MCP elicitation, usually
   * in a terminal. The agent waits until it is answered there: the protocol
   * has no way to withdraw one once the owner decided somewhere else.
   */
  terminal: boolean;
  /**
   * What either shows: the answer with buttons to decide, or only a link to
   * the Omnesis approval page. `answer` when neither is on.
   */
  show: "answer" | "link";
}

/** What an Answer rule has when nobody chose otherwise, and what every other rule carries. */
export const DEFAULT_AGENT_APP_APPROVALS: Readonly<AgentAppApprovals> = Object.freeze({
  cards: true,
  terminal: false,
  show: "answer",
});

export const agentAppApprovalsSchema = z.strictObject({
  cards: z.boolean(),
  terminal: z.boolean(),
  show: z.enum(["answer", "link"]),
});

/** Each choice as the capability tables store it. */
const STORED = {
  none: { cards: false, terminal: false, show: "answer" },
  "cards:answer": { cards: true, terminal: false, show: "answer" },
  "cards:link": { cards: true, terminal: false, show: "link" },
  "terminal:answer": { cards: false, terminal: true, show: "answer" },
  "terminal:link": { cards: false, terminal: true, show: "link" },
  "cards+terminal:answer": { cards: true, terminal: true, show: "answer" },
  "cards+terminal:link": { cards: true, terminal: true, show: "link" },
} as const satisfies Record<string, AgentAppApprovals>;

export type StoredAgentAppApprovals = keyof typeof STORED;
export const STORED_AGENT_APP_APPROVALS = Object.keys(STORED) as StoredAgentAppApprovals[];
export const DEFAULT_STORED_AGENT_APP_APPROVALS: StoredAgentAppApprovals = "cards:answer";

export function encodeAgentAppApprovals(value: AgentAppApprovals): StoredAgentAppApprovals {
  if (value.cards && value.terminal) return `cards+terminal:${value.show}`;
  if (value.cards) return `cards:${value.show}`;
  if (value.terminal) return `terminal:${value.show}`;
  return "none";
}

/** The choice a stored value names; null for anything this build does not write. */
export function decodeAgentAppApprovals(stored: string | undefined): AgentAppApprovals | null {
  return stored !== undefined && Object.hasOwn(STORED, stored)
    ? { ...STORED[stored as StoredAgentAppApprovals] }
    : null;
}

/** A rule's choice; absent, or any rule but Answer, is the default. */
export function ruleAgentAppApprovals(rule: {
  capability: string;
  agentAppApprovals?: AgentAppApprovals;
}): AgentAppApprovals {
  const chosen = rule.capability === "answer" ? rule.agentAppApprovals : undefined;
  return STORED[encodeAgentAppApprovals(chosen ?? DEFAULT_AGENT_APP_APPROVALS)];
}

/** What every one of `choices` allows: the strictest of each part. */
export function commonAgentAppApprovals(choices: readonly AgentAppApprovals[]): AgentAppApprovals {
  return STORED[
    encodeAgentAppApprovals({
      cards: choices.every((choice) => choice.cards),
      terminal: choices.every((choice) => choice.terminal),
      show: choices.some((choice) => choice.show === "link") ? "link" : "answer",
    })
  ];
}
