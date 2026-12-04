// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { GmailMembershipCursor } from "./gmail-membership-inventory.js";
import type { HistoryCoverage, SyncCursor } from "@omnesis/source-sdk";

export interface GmailPageCursor extends SyncCursor {
  historyId?: string;
  pageToken?: string;
  totalMessages?: number;
  phase: "bootstrap" | "incremental";
  /** History anchor captured before the listing starts. */
  bootstrapHistoryId?: string;
  /** When the bootstrap walk started (ISO), taken with `bootstrapHistoryId`.
   *  Becomes `lastSyncAt` when the walk ends, because the walk vouches for the
   *  mailbox up to its start and no later. Absent on a walk that started
   *  before this field existed. */
  bootstrapStartedAt?: string;
  /** Cumulative docs ingested across bootstrap pages. Compared with totalMessages
   *  to detect "we have enough, transition to incremental even if pagination keeps
   *  serving more". Reset to undefined post-transition. */
  processedDocs?: number;
  /** nextPageToken from a multi-page history.list response. Persists between
   *  syncs so we can resume pagination without losing pages 2+. Cleared once
   *  the final page lands and historyId advances. */
  historyPageToken?: string;
  /** Conservative start time of a history pagination, advanced only after its last page. */
  historyStartedAt?: string;
  /** Set only on a *recovery* bootstrap — the one we fall back to when an
   *  incremental historyId 404s. Narrows `messages.list` to `after:<date>` so
   *  we backfill just the missed window instead of re-walking the whole
   *  mailbox. Carried across bootstrap pages, cleared on the transition to
   *  incremental. */
  recoverAfter?: string;
  /** The instant up to which the corpus is known to hold the mailbox (ISO):
   *  the start of the walk that ended the bootstrap, then the time of each
   *  incremental sync that drained the history. The watermark a 404 recovery
   *  backfills from (minus a safety overlap). Absent when nothing has
   *  established one → recovery uses a bounded fallback look-back instead. */
  lastSyncAt?: string;
  /**
   * What the completed walk reached, settled when bootstrap ends.
   *
   * Coverage describes the corpus, and only the walk that built it knows how
   * far back it got. Incremental pages have no way to re-derive that — they
   * see one history delta — so the answer is carried here and restated rather
   * than recomputed. Absent on cursors written before this field existed,
   * which reads as a source that has not said.
   */
  coverage?: HistoryCoverage;
  /**
   * Set on a recovery bootstrap whose floor was anchored on a watermark, so
   * the walk it starts knows the gap it is backfilling was already covered
   * below that point and the result keeps the coverage it had.
   */
  recoveryVouched?: boolean;
  /**
   * When the oldest message this bootstrap walk has listed reached the
   * mailbox (its `internalDate`, ISO). Where a walk resumes when Gmail
   * refuses the saved `pageToken`. Cleared when the walk ends.
   */
  oldestListedAt?: string;
  /**
   * The `before:` bound of the listing the current `pageToken` belongs to,
   * set once a walk has resumed after Gmail refused a saved `pageToken`.
   * Cleared when the walk ends.
   */
  listBefore?: string;
}

/** Fixed-size checkpoints: history and a missing-window listing beside the historical walk. */
export interface GmailBootstrapLiveState {
  history: GmailPageCursor;
  recovery?: GmailPageCursor;
  next: "history" | "recovery" | "backfill";
  backfillComplete?: boolean;
}

export interface GmailSyncCursor extends GmailPageCursor {
  /** Bounded metadata-only enumeration, independent of content backfill. */
  membership?: GmailMembershipCursor;
  membershipCheckedAt?: string;
  /** Retained sealed gateway summary; a changed scope forces an immediate fresh inventory. */
  membershipCompletedId?: string;
  membershipRetryAt?: number;
  membershipRetrySetAt?: number;
  membershipFailures?: number;
  /** Draft id to current message id, capped by GMAIL_MAX_DRAFTS; carried globally on every page. */
  drafts?: Record<string, string>;
  /** Admission dates and expected stable-anchor hashes for current draft versions; never bodies. */
  draftDates?: Record<
    string,
    { messageId: string; sourceCreatedAt?: string; contentHash?: string }
  >;
  /** Distinct raw revisions already retired after their stable-anchor body was confirmed. */
  draftsRetired?: Record<string, string>;
  /** Stable document identities; unlike message revisions, these survive draft edits/resync. */
  draftExternalIds?: Record<string, string>;
  /** Optional on installed cursors; initialized from the walk's pinned history. */
  bootstrapLive?: GmailBootstrapLiveState;
}

/** The wording for a claim, phrased about the corpus rather than the moment. */
export function gmailCoverageDetail(coverage: HistoryCoverage): string | undefined {
  if (coverage === "unknown") {
    return "Gmail's change history expired before this account could be resynced, so mail from the gap that has since been deleted cannot be re-listed.";
  }
  if (coverage === "partial") {
    return "Only mail after the configured cutoff was fetched.";
  }
  return undefined;
}
