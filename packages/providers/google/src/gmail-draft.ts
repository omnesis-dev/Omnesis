// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Caleb Sima

/**
 * The namespace used by collectors that already wrote a draft-id cursor.
 * Keep those identities, including their permanent deletions. Released/bare
 * cursors instead anchor to the original raw message id, which older gateways
 * already know; neither identity may change when the draft is edited.
 */
export function gmailDraftExternalId(draftId: string): string {
  return `gmail-draft:${draftId}`;
}
