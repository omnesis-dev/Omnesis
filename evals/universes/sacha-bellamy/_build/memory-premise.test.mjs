// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { premise, experiment } from "../../../brain-life/stages/premise.mts";
import { requestFor, proofPairs } from "../../../brain-life/stages/proof.mts";
import { reframe } from "../../../brain-life/stages/source-order.mts";

const read = (s) => JSON.parse(s.split("\n").at(-1));

it("keeps the whole passage, marks only the original witnesses and preserves baseline and joint prompts exactly", () => {
  for (const [bank, n] of [
    ["familiar", 102],
    ["new", 240],
  ]) {
    const rows = experiment(bank);
    expect(rows).toHaveLength(n);
    expect(new Set(rows.map((r) => r.order)).size).toBe(n);
    expect(new Set(rows.map(({ arm, unit }) => [arm, unit.key, unit.side].join("-"))).size).toBe(n);
    for (const { unit, arm } of rows) {
      const { joint, request, input } = unit;
      if (bank === "familiar") expect(joint).toBe(false);
      if (arm === "current") {
        expect(bank).toBe("new");
        expect(input).toBe(request.prompt);
      } else if (joint) {
        expect(input).toBe(reframe(request.prompt, "both"));
      } else {
        const original = read(request.prompt);
        const result = read(input);
        const source = result.evidence.sources[0];
        expect(input).toContain("single self-contained fact");
        const text = source.passage.replace(/⟦(s[0-9]+)⟧(.*?)⟦\/\1⟧/gsu, (_, id, span) => {
          expect(request.segments.get(id)).toBe(span);
          return span;
        });
        for (const [id, span] of request.segments)
          expect(source.passage.split("⟦" + id + "⟧" + span + "⟦/" + id + "⟧")).toHaveLength(2);
        expect(text).toBe(original.evidence.sources[0].text);
        expect(result).toEqual({
          ...original,
          evidence: { ...original.evidence, sources: [{ ...source, passage: source.passage }] },
        });
        expect(source).toEqual({
          authority: "selected_quote",
          title: null,
          truncated: false,
          passage: expect.any(String),
        });
      }
    }
  }
});

it("keeps structured handles if the original or proposed text already contains markers", () => {
  const row = proofPairs().find((p) => p.yes.length === 1);
  for (const update of [
    { claim: "⟦s1⟧" },
    { context: "⟧" },
    { yes: [{ ...row.yes[0], before: "⟦s0⟧ from the handbook ⟦/s0⟧" }] },
    { yes: [{ ...row.yes[0], quote: "long ⟦/s0⟧ quotation" }] },
  ]) {
    const { prompt } = requestFor({ ...row, ...update }, "yes");
    expect(premise(prompt)).toBe(reframe(prompt, "both"));
  }
});

it("marks individual segments of a long selection without absorbing line breaks or surrounding assertions", () => {
  const row = proofPairs().find((p) => p.yes.length === 1);
  const quote = "An invented entry 🧶.\n".repeat(199).trim();
  const { prompt, segments } = requestFor(
    { ...row, yes: [{ before: "Opening. ", quote, after: " Closing." }] },
    "yes",
  );
  expect(segments.size).toBeGreaterThan(1);
  const { passage } = read(premise(prompt)).evidence.sources[0];
  expect(passage.replace(/⟦\/?s[0-9]+⟧/gu, "")).toBe("Opening. " + quote + " Closing.");
  for (const [id, span] of segments)
    expect(passage).toContain("⟦" + id + "⟧" + span + "⟦/" + id + "⟧");
});
