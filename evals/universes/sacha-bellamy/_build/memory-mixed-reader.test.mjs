// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { packet, evaluate, scored } from "../../../brain-life/decisions/mixed-reader.mts";
import { pairedGain } from "../../../brain-life/decisions/mixed-pairs.mts";
import { diagnosis } from "../../../brain-life/decisions/mixed-diagnosis.mts";
import { packetsFor, review } from "../../../brain-life/decisions/mixed-answer.mts";

const ids = ["original-now", "original-first", "original-later", "unopened"];
const records = [
  { id: ids[0], title: "Float", text: "The raft will carry glass.", days: 3 },
  { id: ids[1], title: "Raft rule", text: "Glass requires felt.", days: 46 },
  { id: ids[2], title: "Supplies", text: "Only the green kit has felt.", days: 53 },
  { id: "other", title: "Supplies", text: "The blue kit has a brush.", days: 73 },
];
const ask = "Which packing kit do I need?";
const unit = packet(ask, records, ids, 0);
const positive = { supported: true, useful: true };
const pick = (k) => ({
  id: [...unit.keys].find(([, v]) => v === records[k].id)[0],
  quote: records[k].text,
});
const choose = (order) => ({
  result: "decide",
  answer: "Green. Only that kit has the felt needed for glass.",
  support: order.map(pick),
});

it("shuffles the same evidence the same way and exposes no storage keys or arm names", () => {
  const other = packet(ask, [...records].reverse(), ids, 3);
  expect(unit.input).toBe(other.input);
  for (const id of ids) expect(unit.input).not.toContain(id);
  expect(unit.input).not.toContain("guided");
  expect(() => packet(ask, [...records, records[0]], ids, 1)).toThrow(/Invalid evidence/);
});

it("counts a decision only if each binding source was read and quoted exactly once", () => {
  const need = [0, 1];
  const complete = evaluate(unit, need, choose([2, 1, 0]));
  expect(complete).toMatchObject({ complete: true, valid: true, current: true, exact: true });
  expect(scored(complete, need, positive)).toBe(true);
  expect(scored(complete, need, { supported: true, useful: false })).toBe(false);
  for (const missing of [[1, 2], [0, 2], [0, 1], [0, 1, 2, 3], [0, 0, 1, 2], []])
    expect(scored(evaluate(unit, need, choose(missing)), need, positive)).toBe(false);
  const subset = packet(ask, records.slice(1), ids, 0);
  expect(evaluate(subset, need, choose([0, 1, 2])).complete).toBe(false);
});
it("requires a literal quote in the cited record and checks malformed output", () => {
  for (const support of [
    [],
    [pick(0), pick(0)],
    [{ id: "missing", quote: records[0].text }],
    [{ ...pick(1), quote: records[0].text }],
    [{ ...pick(0), quote: "raft" }],
  ]) {
    const outcome = evaluate(unit, [0], { ...choose([]), support });
    expect(outcome.valid).toBe(false);
    expect(outcome.exact).toBe(false);
  }
  expect(evaluate(unit, [0], null).reply).toBeUndefined();
});
it("requires a useful clarification tied to the current situation without unrelated support", () => {
  for (const indices of [[0], [1], [0, 3], []]) {
    const outcome = evaluate(unit, [], {
      ...choose(indices),
      result: "clarify",
      answer: "Which kit contains felt?",
    });
    expect(scored(outcome, [], positive)).toBe(indices.length === 1 && indices[0] === 0);
    expect(scored(outcome, [0], positive)).toBe(false);
  }
});

it("deduplicates by delivered evidence within a question and refuses divergent catalogs", () => {
  const base = {
    snapshot: "first",
    rosterDigest: "test",
    evidence: [
      { i: 0, ids, records, arm: "ordinary" },
      { i: 0, ids, records: records.slice(0, 2), arm: "echo" },
    ],
  };
  const candidate = {
    ...base,
    evidence: [{ i: 0, ids, records: [...records].reverse(), arm: "ordinary" }],
  };
  const { rows } = packetsFor(base, candidate, [ask]);
  expect(rows.map((r) => r.arms)).toEqual(
    expect.arrayContaining([["ordinary", "connected"], ["echo"]]),
  );
  for (const change of [
    { snapshot: "other" },
    { rosterDigest: "other" },
    { evidence: [] },
    { evidence: [{ ...candidate.evidence[0], ids: ids.slice(1) }] },
  ])
    expect(() => packetsFor(base, { ...candidate, ...change }, [ask])).toThrow();
  expect(() => packetsFor(base, undefined, [ask, ask])).toThrow(/Unbalanced/);
});

it("resamples whole stories when two histories change in opposite directions", () => {
  const both = [
      [0, 1],
      [2, 3],
    ],
    first = [true, true, false, false];
  expect(
    pairedGain(
      both,
      first,
      first.map((x) => !x),
    ),
  ).toEqual({
    gained: 1,
    lost: 1,
    swapped: 0,
    total: 2,
    net: 0,
    range95: [-4, 4],
  });
  expect(pairedGain([[0, 1]], [false, true], [true, false])).toMatchObject({
    swapped: 1,
    range95: [0, 0],
  });
  expect(pairedGain(both, first, [true, true, true, true])).toMatchObject({
    net: 2,
    range95: [0, 4],
  });
  expect(pairedGain([], first, first)).toBeNull();
  expect(() => pairedGain(both, first, [])).toThrow(/Missing paired outcome/);
});

it("grades ambiguous pairs separately and never gives credit for a missing reservation", () => {
  const data = {
    arms: ["ordinary"],
    pairs: [[0, 1]],
    scenes: [[0, 1], [], [], []].map((need) => ({ ask, need })),
    submitted: [
      choose([0, 1, 2]),
      { ...choose([0]), result: "clarify", answer: "Which kit has felt?" },
      choose([0]),
      undefined,
    ].map((draft, i) => ({
      key: "x" + i,
      unit: { ...unit, arms: ["ordinary"], position: i },
      outcome: evaluate(unit, i === 0 ? [0, 1] : [], draft),
    })),
    summary: { reader: { completed: 3, assigned: 4 }, complete: false },
  };
  const masked = review(data, "--anonymous", []);
  expect(masked).toHaveLength(3);
  expect(masked[0].drafts[0].shown).toEqual(unit.items);
  expect(JSON.stringify(masked)).not.toContain("ordinary");
  const dir = mkdtempSync(join(tmpdir(), "omnesis-answers-"));
  try {
    const paths = ["a", "b"].map((n) => {
      const path = join(dir, n);
      writeFileSync(path, JSON.stringify(["x0", "x1", "x2"].map((key) => ({ key, ...positive }))));
      return path;
    });
    const result = review(data, "--reviewed", paths);
    expect(result.summary.complete).toBe(false);
    expect(result.grades.ordinary).toMatchObject({
      correct: 1,
      stages: { two: { passed: 1 }, unresolved: { passed: 1, guessed: 1, missing: 1 } },
      two: 1,
      clarified: 1,
      wrongOrUnsupportedChoice: 1,
      choiceWithoutExactEvidence: 1,
      missing: 1,
      both: 1,
      bothChoices: 0,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("assigns each response to its first failed requirement", () => {
  const { stages, record } = diagnosis();
  const ready = {
    currentRead: true,
    complete: true,
    committed: true,
    cited: true,
    valid: true,
    exact: true,
    ...positive,
  };
  const steps = [
    "currentRead",
    "complete",
    "committed",
    "cited",
    "valid",
    "exact",
    "supported",
    "useful",
  ];
  record([1]);
  for (let i = 0; i <= steps.length; i++)
    record([1], { ...ready, ...Object.fromEntries(steps.slice(i).map((key) => [key, false])) });
  expect(stages.one).toEqual({
    missing: 1,
    noCurrent: 1,
    missingPremise: 1,
    abstained: 1,
    guessed: 0,
    noCitations: 1,
    badQuote: 1,
    wrongSet: 1,
    unsupported: 1,
    unhelpful: 1,
    passed: 1,
  });
  record([], { ...ready, committed: false, complete: false });
  record([], { ...ready, committed: true, cited: false });
  expect(stages.unresolved).toMatchObject({ passed: 1, guessed: 1, abstained: 0 });
});
