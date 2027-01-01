// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { exercise, admit as boundaries } from "../../../brain-life/referents/boundaries.mts";
import { candidates as choices, select as pick } from "../../../brain-life/referents/retrieval.mts";
import { dated, scoreDated } from "../../../brain-life/referents/dated.mts";
import { bank, measure } from "../../../brain-life/referents/trial.mts";
import { decode, proposal } from "../../../brain-life/referents/designations.mts";
import { project, admit } from "../../../brain-life/referents/predictions.mts";

const history = {
  id: "demo",
  lang: "en",
  question: "Where should I bring our chalk wagon?",
  pages: [
    { title: "Games", facts: ["Our chalk wagon is registered as Pondstar."] },
    { title: "Painting", facts: ["The plinth still needs a second coat."] },
  ],
  updates: ["Pondstar now meets at jetty eight.", "The map is green.", "A new pump arrived."],
  pair: [0, 0, 0],
  answer: "jetty eight",
};

it("counts complete answer keys and explicit negatives without printing histories", () => {
  for (const [name, total, yes] of [
    ["examples", 18, 12],
    ["stress", 12, 0],
    ["independent", 60, 40],
    ["new", 64, 40],
  ]) {
    const rows = bank(
      JSON.parse(
        readFileSync(
          new URL("../../../brain-life/referents/" + name + ".json", import.meta.url),
          "utf8",
        ),
      ),
    );
    expect([rows.length, rows.filter((s) => s.pair).length]).toEqual([total, yes]);
  }
  expect(() => bank([history, history])).toThrow("Duplicate history");
  expect(() => bank([{ ...history, pair: [0, 0, 1] }])).toThrow("missing quotation");
  expect(() => bank([{ ...history, pair: null }])).toThrow("with a value");
});

it("requires two exact named spans in the assigned line, and withholds future evidence", () => {
  const p = proposal(history.pages);
  expect(p.input).not.toContain(history.answer);
  expect(p.input).not.toContain(history.question);
  const first = {
    line: "n1",
    reason: "booking",
    relation: "assigned",
    subject: "chalk wagon",
    handle: "Pondstar",
  };
  const other = { line: "n2", reason: "unrelated", relation: "other", subject: "", handle: "" };
  const entries = [first, other];
  expect(decode(p, { entries })).toEqual({
    invalid: 0,
    entries: [{ ref: "wiki:chapter0#claim:s0", subject: first.subject, handle: first.handle }],
  });
  for (const invalid of [
    [other, first],
    [first],
    [first, first],
    [{ ...first, subject: "plinth" }, other],
    [{ ...first, subject: "Pond" }, other],
  ]) {
    expect(decode(p, { entries: invalid })).toEqual({ invalid: 1, entries: [] });
  }
});

it("a prediction needs an exact join on both sides and can never see the question or key", () => {
  const p = project(history);
  expect(p.input).not.toContain(history.question);
  expect(p.input).not.toContain('"pair"');
  const none = { antecedent: "", join: "", predictedQuestion: "", check: "skip" };
  const first = {
    update: "u1",
    check: "booking",
    antecedent: "n1",
    join: "Pondstar",
    predictedQuestion: "Where to take the chalk wagon?",
  };
  const read = (patch) =>
    admit(p, {
      rows: [
        { ...first, ...patch },
        { ...none, update: "u2" },
        { ...none, update: "u3" },
      ],
    });
  expect(read({})).toEqual({
    invalid: 0,
    entries: [
      {
        ref: "wiki:chapter0#claim:s0",
        handle: first.join,
        subject: first.predictedQuestion,
        notice: history.updates[0],
      },
    ],
  });
  for (const patch of [
    { antecedent: "n2" },
    { join: "jetty eight" },
    { update: "u2" },
    { join: "chalk wagon" },
    { predictedQuestion: "Pondstar" },
  ]) {
    expect(read(patch)).toEqual({ invalid: 1, entries: [] });
  }
});

it("exercises the ordinary reader and source withdrawal without shipping the experimental selectors", async () => {
  const sample = bank([history]);
  expect(await measure(sample, "ordinary")).toMatchObject({
    histories: 1,
    expected: 1,
    invalid: 0,
  });
  expect(await measure(sample, "withdrawn")).toMatchObject({
    histories: 1,
    expected: 0,
    invalid: 0,
    complete: 0,
    quiet: 1,
  });
  await expect(measure(sample, "ordinary", false, [[]])).rejects.toThrow("isolated checkout");
});

it("distinguishes an earlier fact in the overview from a full cited original", async () => {
  const { id, lang, question, pages } = history;
  const row = { id, lang, question, pages, expected: [0, 0], answer: "Pondstar" };
  const data = dated([row]);
  for (const bad of [
    { ...row, expected: [0, 4] },
    { ...row, expected: null },
    { ...row, answer: "Reservoir" },
  ])
    expect(() => dated([bad])).toThrow();
  expect(await scoreDated(data, "ordinary")).toMatchObject({
    questions: 1,
    expected: 1,
    hits: 0,
    invalid: 0,
    visible: 1,
  });
  for (const mode of ["withdrawn", "counted"])
    expect(await scoreDated(data, mode)).toMatchObject({
      expected: 0,
      hits: 0,
      invalid: 0,
      visible: 0,
      opened: 0,
    });
});

it("validates earlier-recall rosters and their quiet controls", () => {
  for (const [file, n, yes] of [
    ["practice", 28, 10],
    ["independent", 64, 40],
  ]) {
    const rows = dated(
      JSON.parse(
        readFileSync(
          new URL("../../../brain-life/referents/dated-" + file + ".json", import.meta.url),
          "utf8",
        ),
      ),
    );
    expect([rows.length, rows.filter((s) => s.expected).length]).toEqual([n, yes]);
  }
});

it("uses only earlier facts to propose questions, then checks copied spans and distinct alternatives", () => {
  const packet = exercise(history.pages);
  expect(packet.input).not.toContain(history.question);
  expect(packet.input).not.toContain(history.updates[0]);
  const ok = {
    line: "n1",
    quote: "Pondstar",
    answers: "What name did we register the chalk wagon under?",
    missing: "When can we collect the chalk wagon?",
  };
  const empty = { line: "n2", quote: "", answers: "", missing: "" };
  const list = (row) => boundaries(packet, { entries: [row, empty] });
  expect(list(ok)).toEqual([
    {
      ref: "wiki:chapter0#claim:s0",
      text: history.pages[0].facts[0],
      answers: ok.answers,
      missing: ok.missing,
    },
  ]);
  for (const bad of [
    { line: "n2" },
    { quote: "Pondstone" },
    { answers: "Who can see PondStar?" },
    { missing: ok.answers.toUpperCase() },
  ]) {
    expect(list({ ...ok, ...bad })).toEqual([]);
  }
  expect(boundaries(packet, { entries: [ok] })).toEqual([]);
});

it("drops stale predictions and keeps a close alternative from supplying an answer", () => {
  const fact = { subject: "wiki:chapter0#claim:s0", kind: "fact", text: history.pages[0].facts[0] };
  const row = {
    text: fact.text,
    terms: new Set(["chalk", "wagon"]),
    body: 0.82,
    positive: 0.95,
    negative: 0.72,
  };
  const precomputed = new Map([[fact.subject, row]]);
  const from = (r) => choices([r], precomputed, history.question);
  expect(from({ ...fact, text: "This label was retired." })).toEqual([]);
  expect(from({ ...fact, subject: "wiki:chapter0#claim:s1" })).toEqual([]);
  expect(from({ ...fact, kind: "update" })).toEqual([]);
  const [cue] = from(fact);
  expect(pick([cue], "contrast")?.row).toBe(fact);
  expect(pick([{ ...cue, negative: 0.96 }], "contrast")).toBeUndefined();
  expect(pick([{ ...cue, positive: undefined }], "contrast")).toBeUndefined();
  expect(pick([cue, { ...cue }], "forecast")).toBeUndefined();
  const same = { ...cue, positive: 0.93, negative: 0.9 };
  expect(pick([same], "near")).toBeDefined();
  expect(pick([same], "contrast")).toBeUndefined();
  expect(pick([same], "agreement")).toBeDefined();
  expect(pick([same, { ...cue, positive: 0.6 }], "agreement")).toBeUndefined();
  expect(pick([same], "confidentBody")).toBeDefined();
  expect(pick([same, { ...same, body: 0.8 }], "confidentBody")).toBeUndefined();
});
