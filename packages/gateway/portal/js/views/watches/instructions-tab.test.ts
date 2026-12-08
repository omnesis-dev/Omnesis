// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// A watch's Instructions & approvals tab: which agent activity belongs in its
// decision log, and the order and words the log uses. All fixture data is
// invented.

import { describe, expect, test } from "vitest";

// @ts-expect-error — portal is plain JS without sibling declarations.
import { WatchInstructionsVersion } from "./watch-instructions.js";
import {
  watchActivityPageDecisions,
  watchApprovalSentence,
  watchDecisionActivity,
  watchDecisionEntries,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./instructions-tab.js";

const connection = { externalAgent: { displayName: "Atlas", narrativeName: "Atlas" } };

describe("which activity is a decision about this watch", () => {
  test("keeps decisions, the create call and instruction changes, and only this watch's", () => {
    const items = [
      { id: "1", kind: "decision", decision: "instructions_kept", watchId: "w1", connection },
      { id: "2", kind: "call", method: "create_watch", subject: { watchId: "w1" }, connection },
      { id: "3", kind: "call", method: "update_watch", subject: { watchId: "w1", instructionsChange: true }, connection },
      // A pause is not about the instructions.
      { id: "4", kind: "call", method: "update_watch", subject: { watchId: "w1", paused: true }, connection },
      { id: "5", kind: "delivery", watchId: "w1", connection },
      { id: "6", kind: "decision", decision: "instructions_kept", watchId: "w2", connection },
      // A row that names only the record that authorised the watch is still this watch's.
      { id: "7", kind: "decision", decision: "instructions_approved", subscriptionId: "sub-1", connection },
    ];
    expect(watchDecisionActivity(items, "w1", "sub-1").map((item: { id: string }) => item.id)).toEqual(["1", "2", "3", "7"]);
    expect(watchDecisionActivity(items, "w1").map((item: { id: string }) => item.id)).toEqual(["1", "2", "3"]);
  });
});

describe("a page of activity read for this watch", () => {
  const decision = (id: string, extra: object) => ({ id, kind: "decision", decision: "instructions_kept", connection, ...extra });

  test("a page the gateway narrowed to the watch is taken whole", () => {
    // The echo says the gateway applied the filter: a row naming the watch
    // only some other way is still this watch's.
    const payload = { watchId: "w1", items: [decision("1", { watchId: "w1" }), decision("2", {})] };
    expect(watchActivityPageDecisions(payload, "w1").map((item: { id: string }) => item.id)).toEqual(["1", "2"]);
  });

  test("an older gateway's whole timeline is narrowed here", () => {
    const payload = { items: [decision("1", { watchId: "w1" }), decision("2", {}), decision("3", { watchId: "w2" })] };
    expect(watchActivityPageDecisions(payload, "w1").map((item: { id: string }) => item.id)).toEqual(["1"]);
    // An echo for another watch is not this watch's page.
    expect(watchActivityPageDecisions({ ...payload, watchId: "w2" }, "w1").map((item: { id: string }) => item.id)).toEqual(["1"]);
  });
});

describe("the approval, in a sentence", () => {
  test("says who decided", () => {
    expect(watchApprovalSentence({ status: "approved", resolvedBy: "owner" }, "Atlas")).toBe("You approved it");
    expect(watchApprovalSentence({ status: "approved", resolvedBy: "policy" }, "Atlas")).toBe("Your privacy policy approved it");
    expect(watchApprovalSentence({ status: "approved", resolvedBy: "hook" }, "Atlas")).toBe("Your approval service approved it");
    expect(watchApprovalSentence({ status: "pending" }, "Atlas")).toBe("Waiting for you to decide whether Atlas may keep this watch.");
    expect(watchApprovalSentence({ status: "denied" }, "Atlas")).toBe("It was not allowed");
    expect(watchApprovalSentence({ status: "something new" }, "Atlas")).toBeNull();
    expect(watchApprovalSentence(null, "Atlas")).toBeNull();
  });
});

describe("the decision log", () => {
  const watch = { id: "w1", addedAt: "2026-05-01T09:00:00.000Z" };

  test("reads oldest first, however the activity arrived, without the create call the approval already tells", () => {
    const entries = watchDecisionEntries({
      watch,
      agentName: "Atlas",
      approval: { status: "approved", resolvedBy: "owner", createdAt: 1_000, resolvedAt: 2_000 },
      decisions: [
        { id: "d", kind: "decision", decision: "instructions_approved", watchId: "w1", connection, at: 4_000 },
        { id: "u", kind: "call", method: "update_watch", outcome: "ok", subject: { watchId: "w1", instructionsChange: true }, connection, at: 3_000 },
        { id: "c", kind: "call", method: "create_watch", outcome: "ok", subject: { watchId: "w1" }, connection, at: 900 },
      ],
    });
    expect(entries.map((entry: { key: string }) => entry.key)).toEqual([
      "approval:asked", "approval:resolved", "call:u", "decision:d",
    ]);
    expect(entries[0].sentence).toBe("Atlas asked for this watch");
    expect(entries[1].sentence).toBe("You approved it");
  });

  test("a watch the owner added starts with that, and a pending approval is not yet a decision", () => {
    expect(watchDecisionEntries({ watch }).map((entry: { sentence: string }) => entry.sentence)).toEqual(["You added this watch"]);
    expect(
      watchDecisionEntries({ watch, agentName: "Atlas", approval: { status: "pending", createdAt: 1_000 } })
        .map((entry: { key: string }) => entry.key),
    ).toEqual(["approval:asked"]);
  });
});

describe("who acted, in the decision log", () => {
  const watch = { id: "w1", addedAt: "2026-05-01T09:00:00.000Z" };
  const caller = { externalAgent: { clientName: "claude" } };

  test("the agent asks, the owner or Omnesis decides", () => {
    const entries = watchDecisionEntries({
      watch,
      agentName: "Atlas",
      agentCaller: caller,
      approval: { status: "approved", resolvedBy: "policy", createdAt: 1_000, resolvedAt: 2_000 },
      decisions: [
        { id: "u", kind: "call", method: "update_watch", outcome: "ok", subject: { watchId: "w1", instructionsChange: true }, connection, at: 3_000 },
        { id: "d", kind: "decision", decision: "instructions_kept", watchId: "w1", connection, at: 4_000 },
      ],
    });
    expect(entries.map((entry: { actor: { kind: string } }) => entry.actor.kind)).toEqual(["agent", "omnesis", "agent", "owner"]);
    expect(entries[0].actor.caller).toBe(caller);
    expect(entries[2].actor.caller).toBe(connection);
  });

  test("an owner's approval and the owner's own watch are the owner's", () => {
    expect(watchDecisionEntries({ watch, approval: { status: "approved", resolvedBy: "owner", createdAt: 1, resolvedAt: 2 } })[1].actor.kind).toBe("owner");
    expect(watchDecisionEntries({ watch, approval: { status: "expired", createdAt: 1, resolvedAt: 2 } })[1].actor.kind).toBe("omnesis");
    expect(watchDecisionEntries({ watch })[0].actor.kind).toBe("owner");
  });
});

describe("the instructions on the watch's own page", () => {
  test("quote the agent's words without how a woken run starts", () => {
    const version = { instructions: "Summarise the parcel update.", prefer: "same_conversation" };
    const own = JSON.stringify(WatchInstructionsVersion({ version, showPrefer: false }));
    expect(own).toContain("Summarise the parcel update.");
    expect(own).not.toContain("continue the conversation");
    // A change card still shows it: a change may be only that.
    expect(JSON.stringify(WatchInstructionsVersion({ version }))).toContain("continue the conversation");
  });
});
