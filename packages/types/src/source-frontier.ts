// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * How current a source is, as the device that reads it reports it.
 *
 * Two dates, because "we looked" and "nothing is missing" are different
 * claims. *Checked through* is when the last read of the service began.
 * *Vouched through* is the instant through which everything the service knew
 * is in Omnesis; a source that searches, or reads what another app chose to
 * keep, cannot make that claim and reports only the first.
 */

/** What a device announces it can report for a source type. */
export interface SourceFrontierSupport {
  /** The source can establish that nothing the service knew is missing. */
  vouches: boolean;
  /**
   * How long the service itself ordinarily takes to have something new to read,
   * when that is longer than the sync interval. A source is called stopped only
   * after missing several of its ordinary delays.
   */
  normalDelayMs?: number;
}

/** One device's report about one source. Every instant is on that device's clock. */
export interface SourceFrontierReport {
  /** When the read behind this report began. Never when it finished. */
  readStartedAt: string;
  /** When the report was sent, which lets the gateway correct a fast clock. */
  sentAt: string;
  /** Everything the service knew by this instant has been delivered. */
  vouchedThrough?: string;
  /** Parts of the source the read could not reach, in the source's own words. */
  gaps?: string[];
  /** How long between reports is ordinary for this source. */
  normalDelayMs?: number;
  /** What the device holds and has not delivered. */
  queued?: { count: number; oldestAt?: string };
}

export const SOURCE_FRONTIER_LIMITS = { gaps: 20, gapLength: 200 } as const;

/** How current a source, or one device's part of it, is. Served beside its sync status. */
export interface SourceCurrencyView {
  /**
   * What the source can say about itself: that nothing is missing (`vouched`),
   * that it looked (`read`), or nothing, because the device that reads it runs
   * a build that does not report it (`clock`).
   */
  standard: "vouched" | "read" | "clock";
  /** When the last completed read of the service began. */
  checkedThrough?: string;
  /** Everything the service knew by then is in Omnesis. */
  vouchedThrough?: string;
  /** What the last read could not reach. */
  gaps?: string[];
  /** What a device holds and has not delivered. */
  queued?: { count: number; oldestAt?: string };
  /** Nothing has been heard for much longer than is ordinary for it. */
  stopped?: true;
  /** A device silent for so long that the owner is asked whether it is still in use. */
  quiet?: true;
  /** The owner chose not to wait for this device until it reports again. */
  setAside?: true;
  /** Watches past their deadline that wait to hear from this source. */
  heldWatches?: { id: string; name: string; dueAt: string }[];
}
