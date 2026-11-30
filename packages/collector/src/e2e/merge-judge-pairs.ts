// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Invented merge-candidate pairs for the merge judge's end-to-end suite: the
 * kinds of record a fuzzy name matcher pairs up on a real install — one person
 * seen across sources, a role mailbox, a meeting room, a platform's sender, an
 * address with no display name, two colleagues who share a first name — each
 * with the answers a scripted decision server gives about it and the outcome
 * the judge must reach under the default thresholds.
 *
 * Every name, address and organisation here is invented.
 */

export interface PairPerson {
  /** Display name, or null for a record known only by its address. */
  name: string | null;
  email: string;
  /** Further name aliases on the same record (a shared mailbox carries several). */
  otherNames?: readonly string[];
  /** The owner's own record. */
  self?: boolean;
}

export interface MergeJudgePair {
  key: string;
  what: string;
  a: PairPerson;
  b: PairPerson;
  matchedTokens: readonly string[];
  /** The scripted reply: [same-person score 0–4, both-individuals 0–1], or an outage. */
  answer: readonly [number, number] | "outage";
  /** What enforce must leave behind. */
  outcome: "merged" | "dismissed" | "pending";
  /** The ledger lane enforce must record; null when the pair is never asked about. */
  lane: "merge" | "distinct" | "unsure" | "merge-held" | "unavailable" | null;
}

export const MERGE_JUDGE_PAIRS: readonly MergeJudgePair[] = [
  {
    key: "work-and-personal",
    what: "one person's work address and personal address",
    a: { name: "Dana Whitfield", email: "dana.whitfield@northwind-labs.example" },
    b: { name: "Dana Whitfield", email: "dana.w@mailbox-one.example" },
    matchedTokens: ["dana", "whitfield"],
    answer: [3.8, 0.96],
    outcome: "merged",
    lane: "merge",
  },
  {
    key: "nameless-address",
    what: "a personal address with no display name and the same person's named address",
    a: { name: null, email: "rowan.pike@mailbox-one.example" },
    b: { name: "Rowan Pike", email: "rowan@harborline.example" },
    matchedTokens: ["rowan", "pike"],
    answer: [3.3, 0.84],
    outcome: "merged",
    lane: "merge",
  },
  {
    key: "role-mailbox",
    what: "a support team mailbox and an engineer at the same company",
    a: { name: "Northwind Support", email: "support@northwind-labs.example" },
    b: { name: "Priya Northwood", email: "priya.northwood@northwind-labs.example" },
    matchedTokens: ["northwind"],
    answer: [1.4, 0.05],
    outcome: "dismissed",
    lane: "distinct",
  },
  {
    key: "meeting-room",
    what: "a meeting room's calendar and a person who shares its name",
    a: { name: "Cedar Room 4", email: "cedar-4@rooms.northwind-labs.example" },
    b: { name: "Cedar Hollis", email: "cedar.hollis@mailbox-one.example" },
    matchedTokens: ["cedar"],
    answer: [0.4, 0.02],
    outcome: "dismissed",
    lane: "distinct",
  },
  {
    key: "platform-sender",
    what: "an event platform's sender posting under an organiser's name, and the organiser",
    a: { name: "Theo Marsh via Gatherly", email: "invites@gatherly.example" },
    b: { name: "Theo Marsh", email: "theo.marsh@mailbox-two.example" },
    matchedTokens: ["theo", "marsh"],
    answer: [3.1, 0.07],
    outcome: "dismissed",
    lane: "distinct",
  },
  {
    key: "shared-first-name",
    what: "two colleagues who share a first name and an employer",
    a: { name: "Sam Okafor", email: "sam.okafor@northwind-labs.example" },
    b: { name: "Sam Lindqvist", email: "sam.lindqvist@northwind-labs.example" },
    matchedTokens: ["sam"],
    answer: [0.2, 0.97],
    outcome: "dismissed",
    lane: "distinct",
  },
  {
    key: "unclear",
    what: "an initial and a surname against a full name, with nothing else in common",
    a: { name: "Ivy Chen", email: "ivy.chen@mailbox-two.example" },
    b: { name: "I. Chen", email: "ichen@harborline.example" },
    matchedTokens: ["chen"],
    answer: [2.0, 0.9],
    outcome: "pending",
    lane: "unsure",
  },
  {
    key: "family-mailbox",
    what: "a family's shared mailbox and one of the family",
    a: {
      name: "Maya Bond",
      email: "the-bonds@mailbox-two.example",
      otherNames: ["David Bond", "Nora Bond"],
    },
    b: { name: "Maya Bond", email: "maya.bond@harborline.example" },
    matchedTokens: ["maya", "bond"],
    answer: [3.7, 0.9],
    outcome: "pending",
    lane: "merge-held",
  },
  {
    key: "outage",
    what: "a pair the decision model does not answer",
    a: { name: "Lena Ortiz", email: "lena.ortiz@mailbox-one.example" },
    b: { name: "Lena Ortiz", email: "lortiz@harborline.example" },
    matchedTokens: ["lena", "ortiz"],
    answer: "outage",
    outcome: "pending",
    lane: "unavailable",
  },
  {
    key: "self",
    what: "the owner's own record and a look-alike",
    a: { name: "Jordan Vale", email: "jordan.vale@mailbox-one.example", self: true },
    b: { name: "Jordan Vale", email: "jvale@harborline.example" },
    matchedTokens: ["jordan", "vale"],
    answer: [4, 1],
    outcome: "pending",
    lane: null,
  },
];
