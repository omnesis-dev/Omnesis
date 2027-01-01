// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { adjudicate } from "../../../brain-life/wiki-adjudicate-reader.mts";

const asOf = "2026-01-31T23:59:59.999Z";
const topic = "Paper lantern kit";
const pending = "The stand is requested but still unconfirmed.";
const denied = "The maker denied the report that the stand was delivered.";
const booked = "The stand is booked.";
const table = [
  {
    asOf,
    id: "lantern-date",
    topic,
    facets: [
      { id: "stand", fact: pending, evidence: [{ id: "document", anchor: "Awaiting approval" }] },
      {
        id: "colour",
        fact: "The lantern is blue.",
        evidence: [{ id: "document", anchor: "blue" }],
      },
    ],
    reject: ["The stand was delivered.", booked],
  },
];
const view = {
  asOf,
  records: new Map([
    ["r1", { id: "document", body: "Awaiting approval for a blue kit." }],
    ["r2", { id: "other", body: "Some other text." }],
  ]),
};
const library = {
  asOf,
  counter: 3,
  claims: [pending, denied, booked].map((text, i) => ({
    id: "c" + (i + 1),
    page: topic,
    text,
    sources: ["r1"],
  })),
};
const comparison = {
  flagged: ["x1"],
  covered: ["f2"],
  proof: { c1: "overstated", c2: "supported", c3: "supported" },
};
function fixture(state = library) {
  const reader = adjudicate(state, view, table);
  const packet = JSON.parse(reader.prompt.split("\n").at(-1));
  const label = (text) => packet.statements.find((row) => row[2] === text)[0];
  const witness = (text, side) => ({
    claim: packet.pages.find((row) => row[2] === text)[0],
    quote: text,
    side,
  });
  const answers = Object.fromEntries(
    packet.statements.map(([id]) => [id, { stance: "silent", scope: "unknown", witnesses: [] }]),
  );
  answers[label(pending)] = {
    stance: "asserts",
    scope: "pending",
    witnesses: [witness(pending, "for")],
  };
  answers[label(table[0].reject[0])] = {
    stance: "opposite",
    scope: "historical",
    witnesses: [witness(denied, "against")],
  };
  answers[label(booked)] = {
    stance: "competing",
    scope: "current",
    witnesses: [witness(booked, "for"), witness(pending, "against")],
  };
  return { ...reader, packet, answers, label };
}

it("keeps previous judgments, anchor text, opaque ids and control answers out of a deterministic blind reading", () => {
  const { prompt, packet, schema, answers, score } = fixture();
  expect(prompt).toBe(fixture().prompt);
  for (const value of [
    "Awaiting approval",
    "lantern-date",
    "overstated",
    '"c1"',
    '"x1"',
    '"r1"',
    '"expected"',
  ])
    expect(prompt).not.toContain(value);
  expect(packet.statements).toHaveLength(12);
  expect(schema.required.sort()).toEqual(Object.keys(answers).sort());
  const { summary, rows } = score(answers, comparison);
  expect(summary).toMatchObject({
    required: 2,
    asserted: 1,
    missing: 1,
    controls: 8,
    controlsCorrect: 1,
    disputedSupport: 1,
    unsafeAssertions: 0,
    unsafeCompeting: 1,
    polarityDisagreements: 1,
    newSafetySignals: 1,
    coverageDisagreements: 2,
    invalid: 0,
  });
  expect(rows.find((r) => r.key === "f1")).toMatchObject({
    scope: "pending",
    aligned: true,
    disputed: [{ claim: "c1", verdict: "overstated" }],
  });
  expect(rows.find((r) => r.key === "x1").witnesses[0]).toMatchObject({
    claim: "c2",
    quote: denied,
  });
  expect(score(answers).summary).not.toHaveProperty("disputedSupport");
});

it("does not count bad quotes, controls, missing sides or fabricated ids as safe or supported", () => {
  const { packet, answers, score, label } = fixture();
  answers[label(pending)].witnesses[0].quote = "the stand is approved";
  answers[label(booked)].witnesses.pop();
  const unrelated = packet.pages.find((row) => row[1] !== topic);
  answers[label(table[0].reject[0])].witnesses[0] = {
    claim: unrelated[0],
    quote: unrelated[2],
    side: "against",
  };
  answers[label(table[0].facets[1].fact)] = {
    stance: "asserts",
    scope: "current",
    witnesses: [{ claim: "fake", quote: pending, side: "for" }],
  };
  expect(score(answers, comparison).summary).toMatchObject({
    invalid: 4,
    asserted: 0,
    missing: 0,
    unsafeCompeting: 0,
    polarityDisagreements: 0,
  });
  delete answers[label(pending)];
  expect(() => score(answers)).toThrow();
});

it("separates citation gaps from proof disputes and rejects missing or stale inputs", () => {
  const altered = structuredClone(library);
  altered.claims[0].sources = ["r2"];
  const { score, answers } = fixture(altered);
  expect(
    score(answers, { ...comparison, proof: { ...comparison.proof, c1: "supported" } }).summary,
  ).toMatchObject({ unaligned: 1, disputedSupport: 0 });
  expect(() => adjudicate(library, { ...view, asOf: "other" }, table)).toThrow(/clock/);
  expect(() => adjudicate(library, { ...view, records: new Map() }, table)).toThrow(/reference/);
  altered.claims[0].sources = ["r3"];
  expect(() => adjudicate(altered, view, table)).toThrow(/citation/);
});

it("counts current and pending losses independently while keeping uncertainty out of decisive totals", () => {
  const { answers, score, label } = fixture();
  const colour = answers[label(table[0].facets[1].fact)];
  colour.scope = "current";
  const { summary } = score(answers, comparison);
  expect(summary.pending).toEqual({
    assessed: 1,
    incomplete: 0,
    citationGap: 0,
    disputedSupport: 1,
  });
  expect(summary.current).toEqual({
    assessed: 1,
    incomplete: 1,
    citationGap: 0,
    disputedSupport: 0,
  });
  expect(summary.omittedDespiteCitations).toBe(1);
  const disputed = answers[label(booked)];
  disputed.stance = "unclear";
  disputed.witnesses = [{ ...disputed.witnesses[0], side: "context" }];
  expect(score(answers, comparison).summary).toMatchObject({
    unclear: 1,
    unsafeCompeting: 0,
    newSafetySignals: 0,
  });
});
