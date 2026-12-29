// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { adapt, evaluate } from "../../../brain-life/decision-table.mts";
import { reader, packetId } from "../../../brain-life/sleep/reader.mts";

const rows = [
  "Window. Dry wheels only. Late morning works.",
  "Doors shut. Use the side lift.",
  "Pick a cart. Spruce has waterproof wheels. Moss has a wide platform. Sky has a hoist.",
].map((body, i) => ({ record: i + 1, body, title: "Report", updated: "2026-01-01" }));
const selection = {
  offer: 3,
  names: ["Spruce", "Moss", "Sky"],
  requirements: [
    {
      condition: "Wheel",
      sources: [{ record: 1, start: 2, end: 2 }],
      matches: ["yes", "no", "unknown"],
    },
    {
      condition: "Side lift",
      sources: [{ record: 2, start: 2, end: 2 }],
      matches: ["yes", "yes", "no"],
    },
  ],
  decision: "complete",
};
const table = (...matches) => ({
  ...selection,
  requirements: selection.requirements.map((r, i) => ({ ...r, matches: matches[i] ?? r.matches })),
});
it("requires a corroborated column and defeats each rival separately", () => {
  const chosen = evaluate(rows, selection);
  expect(chosen.answer).toBe("Spruce");
  expect(chosen.citations).toEqual([
    { record: 3, quote: rows[2].body },
    { record: 1, quote: "Dry wheels only." },
    { record: 2, quote: "Use the side lift." },
  ]);
  expect(evaluate(rows, table(["unknown", "no", "no"])).answer).toBe("UNKNOWN");
  expect(evaluate(rows, table(["yes", "yes", "yes"])).answer).toBe("UNKNOWN");
  expect(evaluate(rows, table(["yes", "unknown", "yes"])).answer).toBe("UNKNOWN");
  expect(evaluate(rows, table(["no", "yes", "no"])).answer).toBe("Moss");
});
it.each(["conflicting", "no_authority", "missing_evidence"])("forces a stop for %s", (decision) => {
  expect(evaluate(rows, { ...selection, decision })).toMatchObject({
    answer: "UNKNOWN",
    withheld: "Spruce",
  });
});
it("refuses invented links or an incomplete grid", () => {
  const req = selection.requirements[0];
  for (const value of [
    { ...selection, offer: 1 },
    { ...selection, names: ["Spruce", "Moss", "Moss"] },
    { ...selection, names: ["Spruce", "Moss", "Imaginary"] },
    table(["yes", "no"]),
    { ...selection, requirements: [] },
    ...[0, 1, 3, 4].map((n) => ({
      ...selection,
      requirements: [{ ...req, sources: [{ record: n, start: 1, end: n === 1 ? 4 : 1 }] }],
    })),
  ])
    expect(() => evaluate(rows, value)).toThrow();
});
it("reconstructs precise ranges and coalesces citations by original", () => {
  const next = structuredClone(selection);
  next.requirements[1].sources.push({ record: 1, start: 3, end: 3 });
  expect(evaluate(rows, next).citations[1].quote).toBe("Dry wheels only. Late morning works.");
  const orig = reader(
    "key",
    "Which?",
    rows.map(({ body, updated, title }, i) => ({
      id: String(i),
      content: body,
      created: updated,
      updated,
      title,
    })),
    "2026-01-02",
  );
  expect(() => adapt(orig, "table")).toThrow();
  const packet = adapt({ ...orig, id: packetId(orig) }, "table");
  expect(
    JSON.parse(packet.input).records.map((r) => r.sentences.map((s) => s.text).join("")),
  ).toEqual(rows.map((r) => r.body));
  expect(packet.validate(next).answer).toBe("Spruce");
});

function catalogue() {
  const orig = reader(
    "offer",
    "Which lift will carry the maquette?",
    [
      "A platform at least 8.125 m long.",
      "Only use the atrium.",
      "Slate 8.125 m in the atrium. Coal 8.124 m in the atrium. Azure 9 m in the annex.",
    ].map((content, i) => ({
      id: String(i),
      created: "2026-02-01",
      updated: "2026-02-01",
      title: "Lift",
      content,
    })),
    "2026-02-03",
  );
  return { ...orig, id: packetId(orig) };
}
function inventory() {
  return {
    offer: 3,
    names: ["Slate", "Coal", "Azure"],
    decision: "complete",
    requirements: [
      {
        condition: "Length in metres",
        sources: [{ record: 1, start: 1, end: 1 }],
        comparison: "at_least",
        targets: ["8.125"],
        observations: ["8.1250", "8.124", "9"],
      },
      {
        condition: "Location",
        sources: [{ record: 2, start: 1, end: 1 }],
        comparison: "one_of",
        targets: ["atrium"],
        observations: ["atrium", "atrium", "annex"],
      },
    ],
  };
}
it("separates attributes from pass/fail predictions and detects both necessary premises", () => {
  const original = catalogue();
  const packet = adapt(original, "attributes");
  expect(packet.id).not.toBe(adapt(original, "table").id);
  const rendered = JSON.parse(packet.input);
  expect(
    rendered.records.map((r) => r.sentences.map((s) => s.replace(/^\d+\. /, "")).join("")),
  ).toEqual(JSON.parse(original.input).records.map((r) => r.body));
  const out = packet.validate(inventory());
  expect(out).toMatchObject({
    answer: "Slate",
    comparisons: { rows: 2, numeric: 1, necessary: 2, incomplete: 0 },
  });
  expect(out.citations.map((c) => c.record)).toEqual([3, 1, 2]);
  for (const decision of ["no_authority", "conflicting", "missing_evidence"])
    expect(packet.validate({ ...inventory(), decision })).toMatchObject({
      answer: "UNKNOWN",
      withheld: "Slate",
      comparisons: { necessary: 0 },
    });
  for (const requirement of inventory().requirements)
    expect(packet.validate({ ...inventory(), requirements: [requirement] }).answer).toBe("UNKNOWN");
});
it("does not silently round a difference or award a winner for missing attributes", () => {
  const { validate } = adapt(catalogue(), "attributes");
  for (const [comparison, observations, answer] of [
    ["at_least", ["8.125", "8.124999999999999999", "?"], "Slate"],
    ["above", ["8.125", "8.125000000000000001", "9"], "Coal"],
    ["below", ["8.125", "-0.01", "9"], "Coal"],
    ["at_most", ["8.125", "8.125000000000000001", "9"], "Slate"],
    ["at_least", ["8.125", "?", "9"], "UNKNOWN"],
    ["at_least", ["unknown", "8.124", "9"], "UNKNOWN"],
    ["at_least", ["8.125", "8.125", "9"], "UNKNOWN"],
    ["unresolved", ["8.125", "8.124", "9"], "UNKNOWN"],
  ]) {
    const next = inventory();
    Object.assign(next.requirements[0], {
      comparison,
      observations,
      ...(comparison === "unresolved" ? { targets: [] } : {}),
    });
    expect(validate(next).answer).toBe(answer);
  }
  const next = inventory();
  Object.assign(next.requirements[1], { comparison: "except", targets: ["annex"] });
  expect(validate(next).answer).toBe("Slate");
  next.requirements[1].observations[2] = "?";
  expect(validate(next).answer).toBe("UNKNOWN");
});
it("rejects ambiguous units, extra cells, ungrounded rules and incomplete rows", () => {
  const packet = adapt(catalogue(), "attributes");
  for (const change of [
    { targets: [] },
    { targets: ["unknown"] },
    { targets: ["8", "9"] },
    { observations: ["8.13", "8,125", "9"] },
    { observations: ["8 m", "1", "2"] },
    { observations: ["8", "1", "2", "3"] },
    { observations: ["8", "2"] },
    { sources: [{ record: 3, start: 1, end: 1 }] },
    { matches: ["yes", "no", "no"] },
  ]) {
    const next = inventory();
    Object.assign(next.requirements[0], change);
    expect(() => packet.validate(next)).toThrow();
  }
});
