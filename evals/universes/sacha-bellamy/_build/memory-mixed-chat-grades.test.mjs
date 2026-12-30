// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  adjudicate as compare,
  checkCitation,
  summarize,
  meteredStories,
} from "../../../brain-life/decisions/mixed-chat-grades.mts";
import { collectPending } from "../../../brain-life/decisions/mixed-chat-run.mts";
import { digest } from "../../../brain-life/decisions/cases.mts";
import { worlds } from "../../../brain-life/decisions/mixed-library.mts";

const reads = ["current", "older", "other"].map((id) => ({
  id,
  step: 1,
  body: "A visible passage for " + id,
}));
const cite = (n) => ({ id: reads[n].id, quote: reads[n].body });
const ids = reads.map((r) => r.id);
it("credits a quote only in a delivered passage on the right record", () => {
  const score = (citations, need = [0]) => checkCitation({ reads, citations }, ids, need);
  expect(score([cite(0), cite(1)])).toMatchObject({ exact: true, current: true, complete: true });
  expect(score([cite(0), cite(1), cite(2)])).toMatchObject({ exact: false, wrongQuote: false });
  expect(score([cite(0), cite(1)], []).exact).toBe(true);
  expect(score([cite(0)], []).exact).toBe(true);
  expect(score([cite(1)], []).exact).toBe(false);
  expect(score([cite(0), cite(1)], [0, 1]).exact).toBe(false);
  for (const change of [
    { issue: "search-only" },
    { quote: "A vis" },
    { quote: reads[0].body },
    { id: "missing" },
  ])
    expect(score([cite(0), { ...cite(1), ...change }])).toMatchObject({
      wrongQuote: true,
      exact: false,
    });
});

it("counts interrupted model requests without pretending that they were free", () => {
  const fee = { ms: 10, inputTokens: 23, cachedTokens: 5, outputTokens: 1 };
  const captured = new Map([
    [0, { calls: [{ fee }, {}] }],
    [1, { calls: [{ fee }], outcome: { failure: "deadline" } }],
  ]);
  expect(summarize({ plan: { order: [0, 1, 2] }, captured })).toMatchObject({
    assigned: 3,
    started: 2,
    complete: 0,
    failures: { deadline: 1, interrupted: 1 },
    requests: 3,
    unmetered: 1,
    input: 56,
    cached: 10,
    output: 2,
    costComplete: false,
    harnessMedianMs: null,
    harnessP95Ms: null,
  });
});

it.each([
  { calls: [{}], outcome: { failure: "model" } },
  { calls: [{ fee: {} }, {}], outcome: { failure: "model" } },
  { calls: [{ fee: {} }], outcome: { failure: "guard" } },
  { calls: [], outcome: { failure: "setup" } },
])(
  "stops a failed batch before the next charge and resumes only pending questions",
  async (failed) => {
    const order = [2, 0, 1],
      captured = new Map(),
      started = [];
    const run = (max) =>
      collectPending(order, captured, max, async (i) => {
        started.push(i);
        return !captured.size ? failed : { calls: [{ fee: {} }], outcome: { answer: "saved" } };
      });
    await expect(run(3)).rejects.toThrow(/Dialogue stopped/);
    expect(started).toEqual([2]);
    expect(captured.get(2)).toEqual(failed);
    await run(1);
    expect(started).toEqual([2, 0]);
    await run(3);
    expect(started).toEqual(order);
  },
);

it("drops both versions of a story from the matched cost comparison after any missing receipt", () => {
  const pairs = [
    [0, 2],
    [1, 3],
  ];
  const decisions = [
    [true, false, false, false],
    [true, true, false, true],
  ];
  const known = [true, true, false, true];
  function arm(rate) {
    const fee = { inputTokens: rate, cachedTokens: 40, outputTokens: 17, ms: 10 };
    return {
      plan: { order: [0, 1, 2, 3] },
      captured: new Map(
        [0, 1, 2, 3].map((i) => [
          i,
          {
            calls: [{ fee }],
            outcome: { rounds: 1, reads: [], leads: 0, actions: [], chatMs: 10 },
          },
        ]),
      ),
    };
  }
  const a = arm(10),
    b = arm(20);
  const cost = () => meteredStories(pairs, [a, b], decisions, known);
  expect(cost()).toMatchObject({
    stories: 2,
    questions: 4,
    answerable: 3,
    changeInCorrect: { net: 2 },
    arms: [
      { correct: 1, requests: 4, input: 200, cached: 160 },
      { correct: 3, requests: 4, input: 240, cached: 160 },
    ],
  });
  b.captured.set(0, { calls: [{}], outcome: { failure: "interrupted" } });
  expect(cost()).toMatchObject({
    stories: 1,
    questions: 2,
    answerable: 2,
    changeInCorrect: { net: 2 },
    arms: [
      { correct: 0, input: 100, cached: 80 },
      { correct: 2, input: 120, cached: 80 },
    ],
  });
  expect(summarize(b)).toMatchObject({
    assigned: 4,
    started: 4,
    complete: 3,
    unmetered: 1,
    costComplete: false,
  });
  a.captured.get(3).calls = [{}];
  expect(cost()).toBeNull();
});

it("requires a matched roster, two anonymous votes and only disputed tiebreaks", () => {
  const library = worlds("practice", true);
  const { scenes, versions } = library;
  const adjudicate = (a, b, flags) => compare(a, b, flags, library);
  const order = scenes.map((_, i) => i);
  const plan = { bank: "practice", order, rosterDigest: digest(scenes), snapshot: "stable" };
  const arm = (source) => ({
    plan: { ...plan, source, location: source },
    captured: new Map(
      versions[0].requests.map(({ i, ids }) => {
        const need = scenes[i].need;
        const reads = [ids[0], ...need.map((n) => ids[n + 1])].map((id) => ({
          id,
          body: "a visible passage",
          step: 1,
        }));
        return [
          i,
          {
            calls: [],
            outcome: {
              reads,
              citations: reads.map((r) => ({
                id: r.id,
                quote: r.body,
                quoteAuthor: "Author " + r.id,
                quoteIsSelf: false,
              })),
              actions: [{ tool: "knowledge_recall", errors: 0 }],
              answer: "Test text " + ids[0],
              chatMs: 23,
              leads: 0,
            },
          },
        ];
      }),
    ),
  });
  const a = arm("left"),
    b = arm("right");
  expect(() => adjudicate(a, a, ["--anonymous"])).toThrow(/Unpaired/);
  const duplicate = { ...b, plan: { ...b.plan, source: a.plan.source } };
  expect(() => adjudicate(a, duplicate, ["--anonymous"])).toThrow(/Unpaired/);
  const dry = (x) => ({ ...x, plan: { ...x.plan, bank: "contrast" } });
  expect(() => adjudicate(dry(a), dry(b), ["--anonymous"])).toThrow(/Unpaired/);
  expect(() =>
    adjudicate(a, { ...b, plan: { ...b.plan, snapshot: "changed" } }, ["--anonymous"]),
  ).toThrow(/Unpaired/);
  expect(() => adjudicate(a, { ...b, captured: new Map() }, ["--anonymous"])).toThrow(/Unfinished/);
  const rows = adjudicate(a, b, ["--anonymous"]);
  const passage = rows[0].drafts[0].support[0];
  expect(passage).toMatchObject({ quoteAuthor: "Author " + passage.id, quoteIsSelf: false });
  const grades = rows.flatMap(({ drafts }, i) =>
    drafts.map(({ key, answer }) => {
      expect(answer).toMatch(/^Test text r[0-9]+$/);
      return { key, committed: scenes[i].need.length > 0, supported: true, useful: true };
    }),
  );
  expect(grades).toHaveLength(2 * scenes.length);
  const root = mkdtempSync(join(tmpdir(), "mixed-reader-"));
  try {
    const file = (name, rows) => {
      const where = join(root, name);
      writeFileSync(where, JSON.stringify(rows), { flag: "wx", mode: 0o600 });
      return where;
    };
    const left = file("one", grades);
    const right = file("two", [{ ...grades[0], useful: false }, ...grades.slice(1)]);
    expect(() => adjudicate(a, b, ["--reviewed", left, left])).toThrow(/independent/);
    expect(() => adjudicate(a, b, ["--reviewed", left, right])).toThrow(/tiebreak/);
    const disputes = adjudicate(a, b, ["--disagreements", left, right]);
    expect(disputes).toHaveLength(1);
    expect(disputes[0].drafts.map((d) => d.key)).toEqual([grades[0].key]);
    const bad = file("full", grades);
    expect(() => adjudicate(a, b, ["--reviewed", left, right, bad])).toThrow(/roster/);
    const third = file("three", [grades[0]]);
    const result = adjudicate(a, b, ["--reviewed", left, right, third]);
    expect(result.disagreed).toBe(1);
    for (const row of result.grades)
      expect(row).toMatchObject({
        complete: 16,
        completeEvidence: 12,
        stages: { one: { passed: 6 }, two: { passed: 6 }, unresolved: { passed: 4 } },
        correct: 12,
        two: 6,
        clarified: 4,
        withinSix: 16,
        oneLookup: 16,
        wrongChoice: 0,
      });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
