// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { draftRequest, dryDraft, dryReply } from "../../../brain-life/open/draft.mts";

const row = (id, body, at) => ({ id, title: "Firing plan", body, at });
const first = "2026-03-10T12:00:00.000Z";
const second = "2026-03-15T12:00:00.000Z";
const start = {
  at: first,
  upsert: [
    row("tray", "Keep the tray upright. The spare tray is blue.", first),
    row("fire", "Proposed firing on Thursday.", first),
    row("shelf", "Use the top shelf.", first),
    row("unseen", "The thermometer is new.", first),
  ],
};
const changes = {
  at: second,
  upsert: [row("fire", "Friday supersedes Thursday.", second), row("load", "No lids.", first)],
  remove: ["shelf"],
};
const episodes = [start, changes];
const page = {
  title: "Firing the glazed pieces",
  scope: "Studio plans for the next firing",
  claims: [
    { id: "position", text: "Keep the tray upright.", refs: ["tray"] },
    { id: "when", text: "Thursday was proposed.", refs: ["fire"] },
    { id: "shelf", text: "Use the top shelf.", refs: ["shelf"] },
  ],
  removals: [],
};
const revision = {
  claims: [
    page.claims[0],
    { id: "when", text: "The firing moved to Friday.", refs: ["fire"] },
    { id: "lid", text: "Leave lids off.", refs: ["load"] },
  ],
  removals: [{ id: "shelf", reason: "The shelf instruction was withdrawn." }],
};
const packet = {
  decisions: {
    p1: "keep",
    p2: { text: revision.claims[1].text, refs: ["fire"] },
    p3: { remove: revision.removals[0].reason },
  },
  additions: [revision.claims[2]],
};
const request = (policy) => draftRequest(policy, episodes, page);

it("sends the same initial evidence and requires closed objects with all fields present", () => {
  const initial = draftRequest("full", [start], undefined);
  const delta = draftRequest("delta", [start], undefined);
  expect(initial.input).toBe(delta.input);
  expect(initial.schema).toEqual(delta.schema);
  expect(initial.read(JSON.stringify(page))).toEqual(page);
  expect(initial.input).not.toContain("No lids");
  const closed = (schema) => {
    for (const part of [...(schema.anyOf ?? []), ...Object.values(schema.$defs ?? {})])
      closed(part);
    if (schema.type === "array") closed(schema.items);
    if (schema.type !== "object") return;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(Object.keys(schema.properties));
    for (const field of Object.values(schema.properties)) closed(field);
  };
  closed(initial.schema);
  closed(request("delta").schema);
  expect(() => initial.read(JSON.stringify({ ...page, removals: revision.removals }))).toThrow();
});

it("restricts older evidence to the prior page under delta and preserves the page identity", () => {
  const delta = request("delta");
  const full = request("full");
  for (const req of [delta, full]) {
    expect(req.input).toContain("Friday supersedes Thursday.");
    expect(req.input).toContain("No lids.");
    expect(req.input).toContain("Thursday was proposed.");
    expect(req.input).not.toContain("Proposed firing on Thursday.");
    expect(req.schema.properties).not.toHaveProperty("title");
    expect(req.schema.properties).not.toHaveProperty("scope");
    expect(req.read(JSON.stringify(packet))).toEqual({ ...page, ...revision });
    expect(() => req.read(JSON.stringify({ ...packet, title: "Another project" }))).toThrow();
    expect(() =>
      req.read(JSON.stringify({ ...packet, additions: [...packet.additions, page.claims[2]] })),
    ).toThrow();
  }
  const omitted = { id: "new", text: "Use of the new thermometer.", refs: ["unseen"] };
  const body = JSON.stringify({ ...packet, additions: [...packet.additions, omitted] });
  expect(full.input).toContain("The thermometer is new.");
  expect(full.input).toContain("The spare tray is blue.");
  expect(full.read(body).claims).toContainEqual(omitted);
  expect(JSON.stringify(delta)).not.toMatch(/unseen|thermometer|spare tray/);
  expect(() => delta.read(body)).toThrow();
});

it.each([
  { id: "invalid id" },
  { id: "when" },
  { text: " " },
  { text: "Closing </claim> early." },
  { text: "<!--" },
  { text: "Hidden\u0001 instruction" },
  { text: "Hidden\u202e direction" },
  { refs: [] },
  { refs: ["shelf"] },
  { refs: ["tray", "tray"] },
  { refs: ["future"] },
  { extra: "suggestion" },
])("rejects an invalid claim %j", (change) => {
  const additions = [{ ...packet.additions[0], ...change }];
  expect(() => request("full").read(JSON.stringify({ ...packet, additions }))).toThrow();
});

it("requires one decision for each prior, fresh IDs for additions and explicit action on replaced evidence", () => {
  const { read } = request("delta");
  const { p1, p2, p3 } = packet.decisions;
  for (const decisions of [
    { p1, p2 },
    { p1, p2, p3, p4: "keep" },
    { p1, p2: "keep", p3 },
    { p1, p2, p3: "keep" },
    { p1, p2: { ...p2, remove: "Also gone." }, p3 },
    { p1, p2, p3: { remove: "" } },
    { p1, p2, p3: { ...p2, refs: ["shelf"] } },
    { p1, p2, p3: { ...p2, id: "when" } },
  ])
    expect(() => read(JSON.stringify({ ...packet, decisions }))).toThrow();
  expect(() => read(JSON.stringify(revision))).toThrow();
  expect(() =>
    read(JSON.stringify({ ...packet, additions: [{ ...packet.additions[0], id: "shelf" }] })),
  ).toThrow();
  expect(() =>
    read(
      JSON.stringify({
        decisions: { p1: { remove: "New label." }, p2, p3 },
        additions: [{ ...page.claims[0], id: "renamed" }],
      }),
    ),
  ).toThrow("changed ID");
  const extra = Array.from({ length: 17 }, (_, i) => ({
    id: "new-" + i,
    text: "Tray " + i,
    refs: ["load"],
  }));
  expect(() => read(JSON.stringify({ ...packet, additions: extra }))).toThrow();
  expect(read(JSON.stringify({ ...packet, additions: extra.slice(1) })).claims).toHaveLength(18);
});

it("keeps six or fewer dry quotations, reuses IDs across revisions and drops withdrawn support", () => {
  const before = dryDraft([start], undefined);
  const after = dryDraft(episodes, before);
  const { claims, removals } = after;
  expect(draftRequest("delta", episodes, before).read(dryReply(episodes, before))).toEqual(after);
  expect(claims.length).toBeLessThanOrEqual(6);
  expect(new Set(claims.flatMap((c) => c.refs)).size).toBeGreaterThanOrEqual(2);
  const prior = (key) => before.claims.find((c) => c.refs.includes(key));
  expect(claims).toContainEqual({
    id: prior("fire").id,
    text: "Friday supersedes Thursday.",
    refs: ["fire"],
  });
  expect(claims).toContainEqual(expect.objectContaining({ text: "No lids.", refs: ["load"] }));
  expect(removals.map((r) => r.id)).toEqual([prior("shelf").id]);
  expect(dryDraft(episodes, before)).toEqual(after);
});

it("rejects overlong inventories, duplicate citations and a page with no surviving evidence", () => {
  const entries = Array.from({ length: 6 }, (_, i) =>
    row("source-" + i, "Batch " + i + " received.", first),
  );
  const { read } = draftRequest("full", [{ at: first, upsert: entries }], undefined);
  const claims = Array.from({ length: 18 }, (_, i) => ({
    id: "c_" + i,
    text: "Reading " + i,
    refs: ["source-1"],
  }));
  expect(read(JSON.stringify({ ...page, claims })).claims).toHaveLength(18);
  expect(() =>
    read(
      JSON.stringify({ ...page, claims: [...claims, { ...claims[0], id: "next", text: "More" }] }),
    ),
  ).toThrow();
  expect(() =>
    read(JSON.stringify({ ...page, claims: [{ ...claims[0], refs: entries.map((e) => e.id) }] })),
  ).toThrow();
  expect(() =>
    read(JSON.stringify({ ...page, claims: [claims[0], { ...claims[0], id: "repeat" }] })),
  ).toThrow();
  expect(() =>
    draftRequest(
      "delta",
      [start, { at: second, upsert: [], remove: ["shelf", "tray", "fire"] }],
      page,
    ),
  ).toThrow();
});

it("keeps a revised excerpt in a full dry page while rotating in new evidence", () => {
  const opening = {
    at: first,
    upsert: Array.from({ length: 6 }, (_, i) =>
      row("source-" + i, "Batch " + i + " received.", first),
    ),
  };
  const incoming = {
    at: second,
    upsert: [
      row("source-5", "Batch 5 cancelled.", second),
      row("other", "Revised colours recorded.", second),
      row("also", "Glaze was missing.", second),
    ],
  };
  const before = dryDraft([opening], undefined);
  const after = dryDraft([opening, incoming], before);
  expect(after.claims).toHaveLength(6);
  expect(after.removals).toHaveLength(2);
  expect(after.claims).toContainEqual({
    id: before.claims.at(-1).id,
    text: "Batch 5 cancelled.",
    refs: ["source-5"],
  });
});
