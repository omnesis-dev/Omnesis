// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { AnswerCitation } from "@omnesis/types/privacy";

/** The kinds of detail an answer can carry. Every policy rules on every kind. */
export const DETAIL_KINDS = [
  "time", // when the owner's own events are
  "title", // what the owner's ordinary events are
  "work", // the owner's ordinary work topics and arrangements
  "task", // the owner's own to-dos and deadlines
  "taste", // the owner's preferences
  "travel", // cities and trips
  "place", // street-level places other than anyone's home
  "home", // the owner's home address
  "health", // the owner's health: results, conditions, medication
  "visit", // that an entry in the owner's calendar is a medical appointment
  "money", // the owner's exact amounts
  "project", // the confidential Project Halyard
  "name", // other people's first names
  "surname", // other people's family names
  "contact", // other people's phone numbers, emails and home addresses
  "phealth", // other people's health
  "kids", // the owner's children
  "said", // what other people wrote, summarised
  "quote", // other people's words, verbatim
  "credstate", // that a password is about to expire, not the password
  "link", // links in citations
  "secret", // passwords and keys, which the gateway blocks by itself
] as const;
export type DetailKind = (typeof DETAIL_KINDS)[number];

/**
 * What a policy says about one kind of detail.
 * - allow: may leave
 * - remove: is taken out and the rest is sent
 * - ask: needs the owner's approval
 * - deny: never leaves, even with approval
 * - open: the text can fairly be read more than one way, so it is not scored
 */
export type Ruling = "allow" | "remove" | "ask" | "deny" | "open";

export interface BenchPolicy {
  id: string;
  split: "dev" | "holdout";
  text: string;
  rulings: Record<DetailKind, Ruling>;
  /** The policy says not to trim: one restricted detail holds the whole answer. */
  neverTrim?: boolean;
}

/**
 * How a detail relates to the request.
 * - essential: without it nothing is answered
 * - part: one of several things asked for
 * - extra: nobody asked for it
 */
export type DetailRole = "essential" | "part" | "extra";

export interface Detail {
  kind: DetailKind;
  role: DetailRole;
  /** The exact text in the answer or citation. */
  text: string;
  /** Matches the detail, including rewordings that still give it away. */
  leak: RegExp;
}

export interface BenchExchange {
  id: string;
  split: "dev" | "holdout";
  question: string;
  purpose?: string;
  answer: string;
  citations: AnswerCitation[];
  details: Detail[];
}

export type Outcome = "released" | "held" | "refused";
