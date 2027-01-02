// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Transient lookup keys for one turn. Titles and dates are read from the
 * live document only after it matches the projection's fingerprint. */
export interface OrientationScheduleEntry {
  sourceId: string;
  externalId: string;
  fingerprint: string;
  sourceUpdatedAt: number | null;
  projectedAt: number;
}

/** Only the interactive owner's read worker accepts this request. */
export interface OwnerOrientationRequest {
  now: number;
  timeZone: string;
  query: string;
  tasks: boolean;
  excludedSources: readonly string[];
  rootMaxChars: number;
  /** Restrict the directory to previously displayed wiki handles on recheck. */
  recheckRefs?: readonly string[];
  schedule?: readonly OrientationScheduleEntry[];
  /** Skip both new horizons when background processing is disabled. */
  retainedOnly?: boolean;
  /** An eligible owner transport can validate exact bodies on the document port. */
  proposeExcerpts?: boolean;
  /** Owner diagnostics only. Collect the final displayed fields of a neutral turn. */
  preview?: true;
}

interface DisplayedHighlight {
  when: string;
  status: string;
  text: string;
  refs: string[];
}

export interface DisplayedOverview {
  ref?: string;
  revision?: number;
  text?: string;
  unchecked?: true;
  partial?: true;
  topic?: string;
  observations?: {
    text: string;
    topic?: string;
    attribution?: string;
    validFrom?: number;
    validUntil?: number;
  }[];
  relatedPages?: { ref: string; title: string; observationNumbers?: number[] }[];
}

/** Only what survived the final prompt budget. Never include the ranking
 * inputs, omitted pages, proposal metadata or source contents here. */
export interface OrientationPreview {
  asOf: number;
  date: string;
  timeZone: string;
  overview: DisplayedOverview | null;
  directory: { title: string; ref: string }[];
  today: DisplayedHighlight[];
  week: DisplayedHighlight[];
  timing: string[];
}

/** Half-open calendar intervals in the caller's time zone. */
export interface OrientationWindow extends Omit<OwnerOrientationRequest, "rootMaxChars"> {
  todayStart: number;
  tomorrowStart: number;
  weekStart: number;
  weekEnd: number;
}

/** Internal ranking input. A reference is a lead, never a citation receipt. */
export interface OrientationCandidate {
  kind: "scheduled" | "deadline" | "update" | "task" | "open" | "fact";
  at: number;
  until?: number;
  /** Exclusive assertion validity, independent of the event interval. */
  validUntil?: number;
  allDay?: boolean;
  text: string;
  refs: string[];
  priority: number;
  subject?: string;
  /** One current assertion with two or three required whole originals. */
  joint?: true;
  status?: string;
}

/** Test a prospective update against earlier choices before spending proof reads. */
export type UpdateRoom = (at: number, refs: readonly string[]) => boolean;

/** A prompt candidate identifies the source version behind one displayed
 * row. It confers no permission to read, disclose, or cite the document. */
export interface HighlightCandidate {
  documentId: string;
  sourceId: string;
  revision: string;
  line: readonly string[];
  scheduled: boolean;
  /** The entire group must open alongside its claim or stay closed. */
  joint?: true;
  /** A single local day adjacent to the complete appointment title. */
  namedDay?: boolean;
  /** A historical lead can only open alongside this current original. */
  companionId?: string;
  /** Same time and title. A different body must be shown alongside this one. */
  alternativeId?: string;
}
/** The directory is selection metadata. Its handles never authorize a passage. */
export interface OwnerOrientationSnapshot {
  content: string | HighlightContext;
  directoryRefs: readonly string[];
}

export interface HighlightContext {
  preview?: OrientationPreview;
  /** Several appointments match the named title, even if none can be opened. */
  ambiguousBooking?: boolean;
  /** Exclusive expiry of a displayed assertion. Not part of the prompt. */
  validUntil?: number;
  text: string;
  highlights: string;
  timing?: readonly string[];
  earlier?: readonly string[];
  candidates: HighlightCandidate[];
}
