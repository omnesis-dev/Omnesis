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
