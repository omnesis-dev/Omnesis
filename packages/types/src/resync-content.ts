// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A resync limited to one kind of content: only the pictures of a source, or
 * only its PDFs. A source that can read them on their own runs a **content
 * pass** beside its ordinary syncs; for any other the scope is served by an
 * in-place resync of the whole source.
 */

export const RESYNC_CONTENTS = ["pictures", "pdfs"] as const;
export type ResyncContent = (typeof RESYNC_CONTENTS)[number];

export function isResyncContent(value: unknown): value is ResyncContent {
  return (RESYNC_CONTENTS as readonly unknown[]).includes(value);
}

/**
 * What a reader should know before starting a content pass: it re-reads the
 * whole source, the place it reads from may no longer hold old files, it can
 * miss pictures placed inside the text of a message, or it finds only the
 * files kept on the computer and not those its app keeps in the cloud alone.
 */
export const RESYNC_CONTENT_NOTES = [
  "whole-source",
  "may-miss-expired",
  "may-miss-inline",
  "may-miss-cloud-only",
] as const;
export type ResyncContentNote = (typeof RESYNC_CONTENT_NOTES)[number];

/** One content a source's resync can be limited to. */
export interface ResyncContentSupport {
  content: ResyncContent;
  /** The source reads this content alone; otherwise the scope re-reads the whole source. */
  narrow: boolean;
  note?: ResyncContentNote;
  /** The source keeps this content only once the owner turns it on in its settings. */
  optIn?: true;
}

/**
 * Where a content pass stands. `offered` was never asked for: the source
 * holds items from before the content was kept. `waiting` was asked for and no
 * page has arrived; `running` has read some.
 */
export const CONTENT_PASS_STATES = ["offered", "waiting", "running", "done", "failed"] as const;
export type ContentPassState = (typeof CONTENT_PASS_STATES)[number];

/** A content pass as clients see it. */
export interface ContentPassStatus {
  content: ResyncContent;
  state: ContentPassState;
  /** When it was asked for (ISO 8601); absent while only offered. */
  requestedAt?: string;
  /** Files of this content the pass has looked at. */
  seen: number;
  /** Of them, the ones it stored something for. */
  added: number;
  /** Of them, the ones it could not read. */
  failed: number;
  /** Of the failed ones, how many no later pass can read either; absent when none is known to be. */
  gone?: number;
  /** Of a `failed` pass, why it stopped before the end; absent when the collector did not say. */
  reason?: string;
  /** Set while a re-read of the whole source carries the pass out, which cannot be stopped. */
  whole?: true;
}

/** A pass a collector has to run, as the source's sync state carries it. */
export interface PendingContentPass {
  content: ResyncContent;
  requestedAt: string;
  /** Where the pass got to; null when it starts from the beginning. */
  cursor: Record<string, unknown> | null;
}
