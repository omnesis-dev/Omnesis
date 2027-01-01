// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { earlierByWords, rank } from "../../../brain-life/noticing/signal.mts";
import { decisionRequest, resolveDecision } from "../../../brain-life/noticing/decide.mts";
import { histories } from "../../../brain-life/noticing/surprise.mts";

const row = (hours, title, body) => ({
  hours,
  id: "private" + hours,
  via: "source-kept-out",
  title,
  body,
});
const now = row(1, "Night return", "The basket is too wide.");
const right = row(9, "Weaving", "A wide basket holds the patterned pieces.");
const other = row(5, "Night return", "We tried the wide-angle lens.");
const last = row(8, "Voices", "A second chorus stopped.");
const docs = [now, other, right, last];
it("scores overlap once per distinct term and can rank without an encoder", () => {
  const ranked = earlierByWords(docs);
  expect(ranked).toHaveLength(3);
  expect(earlierByWords(docs.toReversed())).toEqual(ranked);
  expect(
    earlierByWords(docs.map((r) => ({ ...r, id: r.id + "x", body: r.body + " " + r.body }))).map(
      (r) => r.hours,
    ),
  ).toEqual(ranked.map((r) => r.hours));
  const v = new Map();
  for (const doc of docs) {
    const vec = doc === right || doc === now ? [1, 0] : [0, 1];
    v.set(doc.title + "\n" + doc.body, vec);
    v.set(doc.body, vec);
  }
  const order = rank(docs, v);
  expect(order("words")).toEqual(ranked);
  expect(order("recent")[0]).toBe(other);
  for (const method of ["whole", "parts", "margin", "focus"]) expect(order(method)[0]).toBe(right);
  expect(order("blend")).toHaveLength(3);
  expect(() => rank(docs, new Map())).toThrow("Missing embedding");
});
it("attaches exactly two complete originals in chronological order and never guesses the latest", () => {
  const unit = decisionRequest(now, [other, right]);
  expect(unit.input).not.toContain(right.id);
  expect(unit.input).not.toContain(now.via);
  const answer = {
    decision: "different_action",
    advice: { earlier: "e1", consequence: "Use another basket." },
  };
  expect(resolveDecision(unit, answer)).toMatchObject({
    kind: "offered",
    finding: {
      first: { id: right.id, quote: right.body },
      second: { id: now.id, quote: now.body },
    },
  });
  for (const patch of [
    { decision: "already_covered" },
    { advice: null },
    { advice: { ...answer.advice, earlier: other.id } },
    { advice: { ...answer.advice, earlier: "e3" } },
    { advice: { ...answer.advice, consequence: " " } },
  ])
    expect(resolveDecision(unit, { ...answer, ...patch }).kind).toBe("invalid");
  expect(resolveDecision(unit, { decision: "already_covered", advice: null }).kind).toBe("quiet");
  expect(() => decisionRequest(now, [other, now])).toThrow();
  expect(() => decisionRequest(now, [right, right])).toThrow();
});
it("never displays a counterfactual body, an author explanation or an original key", () => {
  for (const bank of ["r", "s", "t", "u"]) {
    const cases = histories(bank);
    expect(cases).toHaveLength(24);
    for (const [i, s] of cases.entries()) {
      const latest = s.records[0];
      const alt = cases[i ^ 1].records[0];
      const input = decisionRequest(latest, earlierByWords(s.records).slice(0, 2)).input;
      expect(input).toContain(JSON.stringify(latest.body));
      expect(input).not.toContain(JSON.stringify(alt.body));
      expect(input).not.toContain(s.reason);
      expect(input).not.toContain(s.id);
    }
  }
});
