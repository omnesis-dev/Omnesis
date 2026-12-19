// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Where an approval was decided, when it was not on one of the owner's own
 * Omnesis apps: the approval hook (`hook`), the owner's answer to an MCP
 * elicitation form in an agent's client (`mcp-form`), the owner's tap on an
 * MCP Apps card there (`mcp-app`), or the Omnesis approval page an agent's
 * client linked to (`approval-link`). Audit entries name it, so the owner can
 * see where each decision was made.
 */
export type ApprovalDecisionAuthority = "hook" | "mcp-form" | "mcp-app" | "approval-link";

/** Decisions made in an agent's client, or on the page it linked to. */
export type InChatApprovalAuthority = Exclude<ApprovalDecisionAuthority, "hook">;

/**
 * An audit title for a decision `verb` ("approved", "denied") made with
 * `authority`: "Approval hook approved", "User denied in the agent's app".
 * `subject` replaces "User" for titles that name what was decided instead.
 */
export function approvalDecisionTitle(
  authority: ApprovalDecisionAuthority | undefined,
  verb: string,
  subject = "User",
): string {
  switch (authority) {
    case "hook":
      return `Approval hook ${verb}`;
    case "mcp-form":
      return `${subject} ${verb} in the agent's app`;
    case "mcp-app":
      return `${subject} ${verb} on the card in the agent's app`;
    case "approval-link":
      return `${subject} ${verb} on the approval page`;
    default:
      return `${subject} ${verb}`;
  }
}

/** Why an agent's Claude task was removed when the owner declined it with `authority`. */
export function declinedTaskReason(authority: ApprovalDecisionAuthority): string {
  switch (authority) {
    case "hook":
      return "declined through the approval hook";
    case "mcp-form":
      return "declined in the agent's app";
    case "mcp-app":
      return "declined on the card in the agent's app";
    case "approval-link":
      return "declined on the approval page";
  }
}
