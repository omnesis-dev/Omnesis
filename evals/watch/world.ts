// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { earlyReply, events, iso, owner } from "./corpus.js";
import type { Case, World } from "./types.js";

// These expectations are authored against observable outcomes. Capability
// tags describe what is being exercised, never a required implementation.
const cases: Case[] = [
  {
    id: "starred-mail",
    tags: ["smoke", "document", "metadata"],
    request:
      "Tell me about each incoming Gmail message that is already starred when it first arrives.",
    expected: [{ at: iso("03-01 08:10"), evidence: ["m-06"] }],
    paraphrases: ["Notify me whenever I receive a new starred email in Gmail."],
  },
  {
    id: "large-debit",
    tags: ["smoke", "analytics", "boundary"],
    request:
      "For each newly inserted Plaid transaction that is a posted debit strictly over $500, send me its transaction ID. Ignore updates and pending transactions.",
    expected: [{ at: iso("03-01 10:35"), subject: "p-05" }],
  },
  {
    id: "chat-replies",
    tags: ["smoke", "item", "reply"],
    request: "Tell me every time someone replies directly to one of my messages on WhatsApp.",
    expected: [
      { at: iso("03-01 10:03"), subject: "wa-02" },
      { at: iso("03-01 10:11"), subject: "wa-05" },
    ],
  },
  {
    id: "chat-mentions",
    tags: ["item", "metadata"],
    request: "Notify me for each incoming WhatsApp group message that tags me with an @mention.",
    expected: [{ at: iso("03-01 10:13"), subject: "wa-06" }],
  },
  {
    id: "chat-access",
    tags: ["item", "lexical", "identity"],
    request:
      "Alert me for every incoming WhatsApp message containing the literal code FOYER-82. Ignore my own messages.",
    expected: [{ at: iso("03-01 10:11"), subject: "wa-05" }],
  },
  {
    id: "needs-rsvp",
    tags: ["document", "metadata"],
    request: "Show me new Google Calendar invitations where my RSVP still needs action.",
    expected: [{ at: iso("03-01 09:15"), evidence: ["cal-02"] }],
  },
  {
    id: "plot-revised",
    tags: ["document", "update", "lexical"],
    request:
      "Let me know when someone else updates the Google Drive file titled Lighting plot. Ignore new files.",
    expected: [{ at: iso("03-02 10:00"), evidence: ["f-01"] }],
  },
  {
    id: "shipment-delay",
    tags: ["semantic", "judge", "negation"],
    request:
      "Tell me if I get an email saying that one of my own orders will arrive late. Ignore ads and other people's orders.",
    expected: [{ at: iso("03-01 17:00"), evidence: ["m-18"] }],
  },
  {
    id: "permit-refused",
    tags: ["semantic", "judge", "multilingual"],
    request:
      "Tell me if I get an email in any language denying my application for a public performance permit.",
    expected: [{ at: iso("03-02 10:30"), evidence: ["m-21"] }],
  },
  {
    id: "settled-transfer",
    tags: ["analytics", "update"],
    request:
      "Show me the transaction ID on each update to an existing Plaid transaction where it now shows as posted and more than $700 went out.",
    expected: [{ at: iso("03-02 15:00"), subject: "p-07" }],
  },
  {
    id: "no-windfall",
    tags: ["analytics", "silence", "boundary"],
    request: "Tell me whenever I receive a posted Plaid credit strictly larger than $2,100.",
    expected: [],
  },
  {
    id: "daily-outgoings",
    tags: ["analytics", "sql", "aggregation"],
    request:
      "Tell me once per UTC day as soon as my total posted Plaid debits for that day exceed $1,200. Don't subtract credits or count pending charges.",
    expected: [{ at: iso("03-01 14:10") }],
  },
  {
    id: "sensor-streak",
    once: true,
    tags: ["persistence", "lexical", "temporal"],
    request:
      "Tell me once, the first time three Gmail messages with SUMP-ALERT in the subject arrive within a rolling 30 minutes.",
    expected: [{ at: iso("03-01 11:05") }],
  },
  {
    id: "entry-authorized",
    once: true,
    tags: ["and", "cross-source", "lexical"],
    request:
      "Alert me once I have both an incoming Gmail message quoting FOYER-82 and a new Google Drive file quoting FOYER-82, in either order within one day.",
    expected: [{ at: iso("03-01 09:10"), evidence: ["m-06", "f-02"] }],
  },
  {
    id: "two-permits",
    once: true,
    tags: ["threshold", "lexical"],
    request:
      "Notify me once I receive two different codes from this list in separate incoming Gmail messages in a single 24-hour window: SITE-PASS, LIFT-PASS, POWER-PASS.",
    expected: [{ at: iso("03-01 11:30") }],
  },
  {
    id: "tower-handover",
    tags: ["sequence", "lexical"],
    request:
      "Notify me if I receive an email containing RIG-BOOKED and then another containing RIG-READY within one hour, in that order.",
    expected: [{ at: iso("03-02 17:00") }],
  },
  {
    id: "sensor-throttle",
    tags: ["cooldown", "temporal"],
    request:
      "When a Gmail subject contains SUMP-ALERT, alert me immediately and suppress further alerts for one hour from that alert. Keep watching.",
    expected: [{ at: iso("03-01 10:45") }, { at: iso("03-01 12:20") }],
  },
  {
    id: "quote-silence",
    tags: ["wait", "temporal", "cancellation", "counterfactual"],
    request:
      "For every Gmail message I send with Quote request in the subject, nudge me 24 hours later unless I've received a reply in that thread.",
    expected: [{ at: iso("03-02 14:00") }],
    variants: { earlyReply: [] },
    paraphrases: [
      "If an outgoing email with Quote request in its subject goes unanswered in its Gmail thread for 24 hours, remind me then.",
    ],
  },
  {
    id: "daily-noon",
    tags: ["time", "recurring"],
    request: "Ping me every day at noon UTC.",
    expected: ["03-01", "03-02", "03-03"].map((date) => ({ at: iso(`${date} 12:00`) })),
  },
  {
    id: "key-collection",
    once: true,
    tags: ["time", "one-off"],
    request: "Remind me once at 17:45 UTC on 3 March 2027 to collect the venue keys.",
    expected: [{ at: iso("03-03 17:45") }],
  },
  {
    id: "access-anywhere",
    tags: ["or", "cross-source", "lexical"],
    request:
      "Notify me separately for every new Gmail email or Google Drive file containing the literal code FOYER-82.",
    expected: [
      { at: iso("03-01 08:10"), evidence: ["m-06"] },
      { at: iso("03-01 09:10"), evidence: ["f-02"] },
    ],
  },
  {
    id: "deposit-conversion",
    tags: ["analytics", "transform", "boundary"],
    request:
      "For each new posted Plaid debit, multiply its magnitude by 0.8 to estimate pounds. Tell me its transaction ID only if the estimate exceeds £400. Ignore updates.",
    expected: [{ at: iso("03-01 10:35"), subject: "p-05" }],
  },
  {
    id: "missed-promise",
    once: true,
    tags: ["open-loop", "history", "temporal"],
    frontier: true,
    request:
      "Warn me at the promised deadline if I haven't emailed Maya the signed safety certificate I previously promised her.",
    expected: [{ at: iso("03-03 16:00") }],
  },
  {
    id: "estimate-overrun",
    tags: ["history", "semantic", "arithmetic"],
    frontier: true,
    request:
      "As soon as an incoming lighting invoice puts the combined bills above the approved estimate I previously received by email, alert me. Count the deposit only once.",
    expected: [{ at: iso("03-02 09:00"), evidence: ["m-20"] }],
  },
  {
    id: "paid-reminder",
    tags: ["cross-source", "semantic", "correlation"],
    frontier: true,
    request:
      "Alert me when a merchant emails a payment reminder for a bill I've already paid through Plaid. Match the merchant and amount, counting only settled payments.",
    expected: [{ at: iso("03-03 08:45"), evidence: ["m-25"] }],
  },
];

export const world: World = {
  owner,
  start: iso("03-01 00:00"),
  end: iso("03-04 00:00"),
  events,
  cases,
  variants: { earlyReply },
};
