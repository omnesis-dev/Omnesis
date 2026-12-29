// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { PrivacyFinding, PrivacyReviewerFallbackCause } from "@omnesis/types/privacy";

/**
 * Why an answer is held when the reviewer's findings are not the whole reason,
 * in fixed words, or null when the policy asked for the approval. It names no
 * part of the held answer, so any approval surface may show it.
 */
export function technicalHoldReason(
  cause: PrivacyReviewerFallbackCause | null | undefined,
): string | null {
  switch (cause) {
    case "low_confidence":
      return "The privacy check was not confident enough to decide by itself.";
    case "not_configured":
      return "The privacy check has no model assigned, so this answer was not checked.";
    case "request_failed":
    case "invalid_output":
    case "context_window_exceeded":
    case "output_truncated":
      return "The privacy check could not finish, so this answer was not fully checked.";
    default:
      return null;
  }
}

/** The findings that ask for something; one marked `allow` is not a reason to hold. */
export function heldFindings(findings: readonly PrivacyFinding[]): PrivacyFinding[] {
  return findings.filter((finding) => finding.disposition !== "allow");
}
