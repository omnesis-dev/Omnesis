// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
// @ts-expect-error — Portal modules are JavaScript.
import { levelDecisionPath, changedLevelDecisions, sourceBoundarySummary } from "./level-flow-state.js";
// @ts-expect-error — Portal modules are JavaScript.
import { levelDecisions, levelSourceInventory } from "./level-flow-state.js";
// @ts-expect-error — Portal modules are JavaScript.
import { newGrantRule, setFutureSourcesAllowed } from "../../components/grant-builder-state.js";
const answer = {
  ...newGrantRule("answer", "invented-policy"),
  sources: { mode: "allowlist", sourceIds: ["fictional:one"] },
};
const direct = { ...newGrantRule("direct"), sources: { ...answer.sources } };
const sources = [{ id: "fictional:one", displayName: "Invented account" }];
test("create path includes only relevant decisions, keeping the name and final save at review", () => {
  expect(levelDecisionPath({ notes: newGrantRule("notes") })).toEqual(["permissions", "review"]);
  expect(levelDecisionPath({ answer })).toEqual([
    "permissions",
    "answer-data",
    "future",
    "release",
    "review",
  ]);
  expect(levelDecisionPath({ direct })).toEqual(["permissions", "direct-data", "future", "review"]);
  expect(levelDecisionPath({ answer, direct }, true)).toEqual([
    "permissions",
    "answer-data",
    "direct-choice",
    "direct-data",
    "future",
    "release",
    "review",
  ]);
});
test("a release-only edit yields a paired release delta without repeating unchanged source decisions", () => {
  const before = { answer, direct },
    after = { answer: { ...answer, release: { mode: "unreviewed" } }, direct };
  expect(changedLevelDecisions(before, after, sources)).toEqual(["release"]);
  expect(before.answer.release).toEqual({ mode: "reviewed", policyFamilyId: "invented-policy" });
});
test("future account changes remain separate from the same current account selection", () => {
  const before = { answer },
    after = { answer: { ...answer, sources: { mode: "all", sourceIds: [] } } };
  expect(changedLevelDecisions(before, after, sources)).toEqual(["future"]);
});
test("retained and advanced restrictions are never described as all-content access", () => {
  const filtered = {
    ...answer,
    scopePolicies: [
      {
        sourceId: "fictional:one",
        audience: { accessLevel: "new", capability: "answer" },
        rules: [{ action: "share", match: [{ capability: "membership", field: "extra.labelIds", id: "invented" }] }],
        otherwise: "hide",
      },
    ],
  };
  expect(sourceBoundarySummary(filtered, sources[0])).toBe("Share matching content · 1 item");
  expect(
    sourceBoundarySummary(
      {
        ...filtered,
        scopePolicies: [
          {
            ...filtered.scopePolicies[0],
            rules: [...filtered.scopePolicies[0]!.rules, { action: "hide", match: [] }],
          },
        ],
      },
      sources[0],
    ),
  ).toBe("Saved filter");
});

test("newly granted Answer exposes inherited automatic future access in the change review", () => {
  const automatic = { ...direct, sources: { mode: "all", sourceIds: [] } };
  const inherited = { ...answer, sources: { ...automatic.sources } };
  expect(
    changedLevelDecisions({ direct: automatic }, { answer: inherited, direct: automatic }, sources),
  ).toContain("future");
});
test("the same number of selected matches with different identities is a data change", () => {
  const policy = (id: string) => ({
    sourceId: "fictional:one",
    audience: { accessLevel: "new", capability: "answer" },
    rules: [{ action: "share", match: [{ capability: "membership", field: "extra.labelIds", id }] }],
    otherwise: "hide",
  });
  expect(
    changedLevelDecisions(
      { answer: { ...answer, scopePolicies: [policy("earlier")] } },
      { answer: { ...answer, scopePolicies: [policy("later")] } },
      sources,
    ),
  ).toEqual(["answer-data"]);
});

test("renamed participant snapshots and reordered selections do not appear as changed access decisions", () => {
  const ref = {
    capability: "person",
    label: "Old snapshot",
    identifiers: [
      { type: "email", value: "one@example.org" },
      { type: "email", value: "two@example.org" },
    ],
  };
  const policy = {
    sourceId: sources[0]!.id,
    audience: { accessLevel: "invented-level", capability: "answer" },
    rules: [{ action: "share", match: [ref, { capability: "membership", field: "extra.labelIds", id: "invented-label" }] }],
    otherwise: "hide",
  };
  const before = { answer: { ...answer, scopePolicies: [policy] } };
  const after = {
    answer: {
      ...before.answer,
      scopePolicies: [
        {
          ...policy,
          rules: [
            {
              ...policy.rules[0]!,
              match: [
                { capability: "membership", field: "extra.labelIds", id: "invented-label" },
                { ...ref, label: "New snapshot", identifiers: [...ref.identifiers].reverse() },
              ],
            },
          ],
        },
      ],
    },
  };
  expect(changedLevelDecisions(before, after, sources)).toEqual([]);
});

test("an account that is gone is named for its source type, whether or not the overview still lists it", () => {
  const connected = { id: "fictional-mail:reader@example.org", name: "Fictional mail", available: true };
  // The overview lists a gone account a connection still names by its id alone.
  const listed = { id: "fictional-chat:room@example.org", name: "fictional-chat:room@example.org", icon: null, available: false };
  const rule = {
    capability: "answer",
    sources: { mode: "allowlist", sourceIds: [connected.id, listed.id, "fictional-files:reader@example.org"] },
  };
  expect(levelSourceInventory([connected, listed], rule)).toEqual([
    connected,
    { ...listed, displayName: expect.stringMatching(/^fictional chat$/i) },
    { id: "fictional-files:reader@example.org", displayName: expect.stringMatching(/^fictional files$/i), available: false },
  ]);
});

test("a gone account only another connection names is not offered, so allowing new sources keeps it out of the level", () => {
  const mail = { id: "fictional-mail:reader@example.org", name: "Fictional mail", available: true };
  const notes = { id: "fictional-notes:reader@example.org", name: "Fictional notes", available: true };
  // Listed by the overview only because some other connection still names it.
  const gone = { id: "fictional-chat:room@example.org", name: "fictional-chat:room@example.org", icon: null, available: false };
  const rule = { capability: "answer", sources: { mode: "allowlist", sourceIds: [notes.id] } };

  expect(levelSourceInventory([mail, notes, gone], rule)).toEqual([mail, notes]);
  // "Allow new sources automatically": every account offered and not chosen is kept out,
  // and the gone account is not among them — a level naming it is refused on save.
  const ids = levelSourceInventory([mail, notes, gone], rule).map((source: { id: string }) => source.id);
  expect(setFutureSourcesAllowed(rule, true, ids).sources).toEqual({ mode: "denylist", sourceIds: [mail.id] });
});

test("a level's decisions are listed in one order, with the ones either side of a change calls for", () => {
  expect(levelDecisions([{ notes: newGrantRule("notes") }])).toEqual(["permissions"]);
  expect(levelDecisions([{ direct }])).toEqual(["permissions", "direct-data", "future"]);
  // A review of Answer being switched off still lists what Answer had.
  expect(levelDecisions([{ direct }, { answer, direct }])).toEqual([
    "permissions",
    "answer-data",
    "direct-data",
    "future",
    "release",
    "approvals",
  ]);
});

test("how approvals are offered in the agent's app is an Answer decision taken at the review", () => {
  expect(levelDecisions([{ answer }])).toContain("approvals");
  expect(levelDecisions([{ direct }])).not.toContain("approvals");
  expect(levelDecisionPath({ answer })).not.toContain("approvals");
  expect(changedLevelDecisions({ answer }, { answer: { ...answer, agentAppApprovals: { cards: true, terminal: false, show: "link" } } }, sources)).toEqual([
    "approvals",
  ]);
  // With both ways off there is nothing for "What to show" to change.
  const off = (show: string) => ({ answer: { ...answer, agentAppApprovals: { cards: false, terminal: false, show } } });
  expect(changedLevelDecisions(off("answer"), off("link"), sources)).toEqual([]);
  // A rule that never chose sends nothing and reads as the default.
  expect(changedLevelDecisions({ answer }, { answer: { ...answer, agentAppApprovals: { cards: true, terminal: false, show: "answer" } } }, sources)).toEqual([]);
});

test("watches are a decision of their own after the release, while offered or kept", () => {
  const watching = { ...answer, watches: "ask" };
  expect(levelDecisions([{ answer }])).not.toContain("watches");
  expect(levelDecisions([{ answer }], { offerWatches: true })).toEqual([
    "permissions",
    "answer-data",
    "future",
    "release",
    "watches",
    "approvals",
  ]);
  // Kept watches stay a decision with the feature off, so they can be turned off.
  expect(levelDecisions([{ answer: watching }])).toContain("watches");
  // Watches belong to Answer: a level without it has no such decision.
  expect(levelDecisions([{ direct }], { offerWatches: true })).not.toContain("watches");
  expect(levelDecisionPath({ answer }, false, { offerWatches: true }).slice(-3)).toEqual([
    "release",
    "watches",
    "review",
  ]);
  expect(changedLevelDecisions({ answer }, { answer: watching }, sources)).toEqual(["watches"]);
});
