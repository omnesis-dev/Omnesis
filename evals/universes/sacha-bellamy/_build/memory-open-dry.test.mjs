// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { scripted } from "../../../brain-life/open/dry.mts";

const policy = scripted();
const ctx = { flavour: "synthesis.knowledge" };
const page = "community-workshop";
const offered = { inputFingerprint: "stamp", inputVersions: {}, depth: 0 };
const step = (name, data, args = {}) => ({ name, args, result: { kind: "structured", data } });
const frontier = (items) => step("knowledge_next_frontier", { batchId: "b", done: false, items });
const list = (rows) => step("knowledge_list", rows, { kind: "wiki" });
const sources = ["a", "b", "c"].map((id) => ({
  ...offered,
  id: "source:" + id,
  source: {
    id,
    title: "Materials",
    content: "Bring " + id + ". Additional notes.",
    contentHash: "h",
    sourceRevision: "h:knowledge:1",
  },
}));
const discovery = [
  frontier(sources),
  { name: "fetch_many", args: {}, result: { kind: "document.batch", items: [] } },
];
const clear = [...discovery, list([]), step("knowledge_candidates", { items: [] })];
const published = { id: "publication", status: "published" };

it("creates the dry page once and never offers a second revision-zero save", () => {
  expect(policy(ctx, discovery)).toMatchObject({ name: "knowledge_list" });
  expect(policy(ctx, clear)).toMatchObject({ name: "knowledge_propose_page" });
  const proposal = step("knowledge_propose_page", { id: "publication", status: "proposed" });
  expect(policy(ctx, [...clear, proposal])).toMatchObject({
    name: "knowledge_save",
    args: {
      candidateId: "publication",
      node: {
        id: page,
        expectedRevision: 0,
        inputVersions: { "source:a": "h:knowledge:1" },
        markdown: expect.stringContaining('<claim id="detail0" refs="source:a">Bring a.</claim>'),
      },
    },
  });
  for (const history of [
    [...discovery, list([{ id: page, validity: "stale", revision: 4 }])],
    [...discovery, list([]), step("knowledge_candidates", { items: [published] })],
    [...clear, step("knowledge_propose_page", published)],
  ])
    expect(policy(ctx, history)).toMatchObject({
      name: "knowledge_discovery_complete",
      args: { id: "source:a", inputFingerprint: offered.inputFingerprint },
    });
});

function review(versions) {
  const node = {
    id: page,
    kind: "wiki",
    title: "Community workshop arrangements",
    revision: 4,
    ownerId: null,
    validity: "stale",
    markdown: "Obsolete text.",
    readOnly: {
      claims: sources.map(({ id }, i) => ({ id: "detail" + i, refs: [id] })),
    },
  };
  return [
    frontier([
      {
        ...offered,
        id: page,
        node,
        pendingClaimIds: ["detail0", "detail1"],
        inputVersions: versions,
      },
    ]),
    step("knowledge_fetch", node, { id: page, editing: true }),
  ];
}
const versions = { "source:a": "h2", "source:b": "missing", "source:c": "h" };
const edited = [...review(versions), list([{ id: page }])];
const refs = ["source:a", "source:c"];
const answers = (revision) =>
  step(
    "knowledge_reference",
    {
      items: [
        {
          ok: true,
          value: { ref: refs[0], revision, text: "Bring paper. Bring scissors.", stale: false },
        },
        {
          ok: true,
          value: { ref: refs[1], revision: "h", text: "Keep the string.", stale: false },
        },
      ],
      deferredRefs: [],
    },
    { ref: refs },
  );

it("replaces amended quotations from the current reads and removes only the withdrawn claim", () => {
  expect(policy(ctx, edited)).toMatchObject({ name: "knowledge_reference", args: { ref: refs } });
  const result = policy(ctx, [...edited, answers("h2")]);
  expect(result).toMatchObject({
    name: "knowledge_save",
    args: {
      inputFingerprint: "stamp",
      reviewedClaimIds: ["detail0", "detail1"],
      node: {
        id: page,
        expectedRevision: 4,
        markdown:
          '<claim id="detail0" refs="source:a">Bring paper.</claim>\n\n<claim id="detail2" refs="source:c">Keep the string.</claim>',
        claimRemovals: [{ id: "detail1", reason: expect.any(String) }],
      },
    },
  });
  expect(result.args.node.inputVersions).toEqual({ "source:a": "h2", "source:c": "h" });
});

it("fails closed on a changed or incomplete original instead of renewing obsolete markup", () => {
  expect(() => policy(ctx, [...edited, answers("h3")])).toThrow(/changed during review/);
  const partial = answers("h2");
  partial.result.data.deferredRefs = ["source:c"];
  partial.result.data.items.pop();
  expect(() => policy(ctx, [...edited, partial])).toThrow();
});

it("retires the page only when all its originals were withdrawn", () => {
  const withdrawn = Object.fromEntries(sources.map(({ id }) => [id, "missing"]));
  expect(policy(ctx, review(withdrawn))).toMatchObject({
    name: "knowledge_retire",
    args: { id: page, expectedRevision: 4, reason: expect.any(String) },
  });
});
