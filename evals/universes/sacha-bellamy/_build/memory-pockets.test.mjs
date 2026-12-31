// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { collection, collections, transfer } from "../../../brain-life/pockets/cross.mts";
import { crowded } from "../../../brain-life/pockets/delivery.mts";
import { forecastPage } from "../../../brain-life/pockets/future.mts";
import { independent } from "../../../brain-life/pockets/replay.mts";
import { notes, pageResult, rootResult } from "../../../brain-life/pockets/writer.mts";
import { assess } from "../../../brain-life/pockets/first.mts";
import { banks, grade, sensitivity } from "../../../brain-life/pockets/run.mts";
import { compare, routes } from "../../../brain-life/pockets/play.mts";
import { gain, log, select, trainOne, trainFull } from "../../../brain-life/pockets/policy.mts";
import { check, prepare } from "../../../brain-life/pockets/forecast.mts";
import { accepts, storage } from "../../../brain-life/pockets/veto.mts";
import { trace } from "../../../brain-life/pockets/trace.mts";

const lives = banks();

it("keeps the oracle separate from each fictional library and all writer inputs", () => {
  expect(lives).toHaveLength(3);
  const titles = new Set();
  for (const { h, questions } of lives) {
    expect(h.rows.size).toBe(60);
    expect(h.pages).toHaveLength(24);
    expect(questions).toHaveLength(84);
    for (const p of h.pages) {
      titles.add(p.title);
      const packet = prepare(h, p);
      for (const c of p.claims) expect(packet).toContain(JSON.stringify(h.rows.get(c.doc).body));
      expect(questions.some((q) => packet.includes(q.q))).toBe(false);
      expect(packet).not.toContain(p.id);
      expect(h.pages.some((s) => s !== p && packet.includes(s.claims[1].text))).toBe(false);
    }
    const first = new Set();
    for (const { need, kind } of questions) {
      expect(need.length).toBe({ direct: 1, indirect: 2, missing: 0, ambiguous: 4 }[kind]);
      expect(need.every((id) => h.rows.has(id))).toBe(true);
      if (kind === "ambiguous") for (const id of need) first.add(id);
    }
    expect(first.size).toBe(48);
  }
  expect(titles.size).toBe(72);
});

it("counts only visible page references and grounds cues in exact claims", () => {
  const note = JSON.stringify({
    relatedPages: [{ ref: "wiki:pond", title: "Waterline sketches" }],
    observations: [{ text: "Waterline sketches follows a family of little river otters." }],
  });
  expect(trace(note, "What about river otters?").hints[3]).toBe(true);
  expect(trace("", "Where is Waterline sketches?").pages).toEqual([]);
  const page = {
    id: "pond",
    title: "Waterline sketches",
    claims: [
      { text: "Waterline sketches follows a family of little river otters." },
      { text: "Waterline sketches uses slate paper in the centre." },
    ],
  };
  const prediction = {
    identity: "little river otters",
    property: "paper",
    named: "Which paper for Waterline sketches?",
    described: "Which paper for the otters?",
    unanswered: "Where are the otters?",
  };
  const predictions = new Map([["pond", prediction]]);
  expect(check(page, prediction)).toEqual(prediction);
  for (const bad of [
    { identity: "river" + "s" },
    { property: "page" },
    { named: "a\nbcde" },
    { answer: "slate" },
  ])
    expect(check(page, { ...prediction, ...bad })).toBeUndefined();
  const query = "Which paper do we use for the little river otters?";
  expect(accepts("contrast", query, page, predictions, {})).toBe(true);
  expect(accepts("contrast", query, page, new Map(), {})).toBe(false);
  predictions.set("pond", { ...prediction, unanswered: "What paper size for the otters?" });
  expect(accepts("contrast", query, page, predictions, {})).toBe(false);
  expect(accepts("other", query, page, predictions, { id: "lake" })).toBe(false);
  expect(storage(prediction).all).toBeGreaterThan(storage(prediction).cue);
});

function simulated(i, side = false) {
  const arm = (complete) => ({
    complete: Number(complete),
    combined: 1,
    covered: Number(complete),
    extra: 0,
    originals: 1,
    calls: 1,
    searches: 1,
    bytes: 100,
    pages: 0,
  });
  return {
    random: (i % 4).toString(16),
    id: "pair" + i,
    kind: "direct",
    need: 1,
    context: 200,
    hints: [side],
    ready: { ...arm(true), calls: 0 },
    fetches: 1,
    direct: arm(!side),
    guided: arm(false),
    wiki: arm(false),
    pair: arm(side),
  };
}

it("never puts an unseen action or an expected label in the simulated log", () => {
  const r = simulated(2);
  const only = log(r);
  expect(only).toEqual({
    fold: expect.any(Number),
    value: gain(r.wiki),
    choice: "wiki",
    hints: [false],
  });
  expect(
    log({ ...r, kind: "other", direct: null, guided: null, pair: null, ready: null, need: 0 }),
  ).toEqual(only);
  expect(log({ ...r, random: "3" }).fold).toBe(only.fold);
  expect(trainOne([only])).toBe("direct");
});

it("separates fewer reads from the union of first and later evidence", () => {
  const rows = Array.from({ length: 64 }, (_, i) => simulated(i, i > 31));
  const full = trainFull(rows),
    bandit = trainOne(rows.map(log));
  for (const model of [full, bandit]) {
    expect(select(model, [false])).toBe("direct");
    expect(select(model, [true])).toBe("pair");
  }
  const results = grade(rows, bandit, full);
  expect(results.stats.find((s) => s.name === "opening").totalBytes).toBe(64 * 300);
  expect(results.stats.find((s) => s.name === "bandit")).toMatchObject({
    complete: 64,
    lost: 0,
    new: 32,
    totalBytes: 64 * 400,
  });
  expect(results.stats.find((s) => s.name === "direct")).toMatchObject({
    complete: 32,
    combined: 64,
  });
  const samples = sensitivity(rows, rows.slice(1), full);
  expect(samples.comparisons.map((x) => x.name)).toEqual([...routes, "simple"]);
  expect(samples.complete).toHaveLength(3);
});

it("uses a real index, visible wiki titles, proof reads and prompt receipts on a disposable library", async () => {
  const { h, questions } = lives[0];
  const chosen = questions.slice(0, 7);
  const rows = await compare(h, chosen);
  expect(rows).toHaveLength(chosen.length);
  for (const row of rows) {
    expect(row.direct.calls).toBe(1);
    for (const action of [...routes, "ready"]) {
      const result = row[action];
      expect(result.combined).toBeGreaterThanOrEqual(result.complete);
      expect(result.covered + result.extra).toBe(result.originals);
      expect(result.complete).toBe(Number(row.need > 0 && row.need === result.covered));
    }
  }
});

it("requires the complete set of originals, exact quotes and an empty deferral", () => {
  const citations = [
    { documentId: "first", quote: "pond edge" },
    { documentId: "second", quote: "indigo ink" },
  ];
  const t = {
    need: ["first", "second"],
    bodies: new Map([
      ["first", "Sketch of the pond edge"],
      ["second", "A bottle of indigo ink."],
    ]),
    kind: "indirect",
  };
  const good = { next: "answer", message: "Indigo ink.", citations };
  expect(assess(t, good)).toBe("cited");
  expect(assess(t, { ...good, citations: citations.slice(1) })).toBe("incomplete");
  expect(
    assess(t, { ...good, citations: [...citations, { documentId: "first", quote: "indigo ink" }] }),
  ).toBe("invalid");
  expect(assess(t, { ...good, next: "read" })).toBe("invalid");
  expect(assess(t, { next: "read", message: "", citations: [] })).toBe("read");
  expect(assess({ ...t, need: [] }, good)).toBe("guessed");
  expect(assess(t, undefined)).toBe("unfinished");
});

it("keeps the six new libraries separate and moves only distractors into a busy week", () => {
  independent();
  for (const letter of [...collections, ...transfer]) {
    const stories = collection(letter);
    const { h, questions } = stories;
    expect(questions).toHaveLength(90);
    expect(h.pages).toHaveLength(20);
    const missing = questions.filter((q) => q.kind === "missing");
    expect(missing).toHaveLength(20);
    expect(missing.filter((q) => h.pages.some((p) => q.q.includes(p.title)))).toHaveLength(
      transfer.includes(letter) ? 20 : 10,
    );
    for (const q of questions)
      expect(q.need.length).toBe(
        { direct: 1, qualified: 2, indirect: 2, ambiguous: 4, missing: 0 }[q.kind],
      );
    const halves = crowded(stories);
    expect(new Set(halves.flatMap((x) => x.questions.map((q) => q.q))).size).toBe(90);
    for (const { h: busy, questions: asks } of halves) {
      const old = new Set(asks.flatMap((q) => q.need));
      expect(old.size).toBe(20);
      for (const d of old) expect(busy.rows.get(d)).toBe(h.rows.get(d));
      expect([...busy.rows].filter(([d, r]) => r !== h.rows.get(d))).toHaveLength(20);
    }
  }
});

it("locates a forecast by its entire source group in either order", () => {
  const { h } = lives[0];
  const input = (p) => p.claims.map((c) => ({ documentId: c.doc }));
  const ids = input(h.pages[0]);
  expect(forecastPage(h, ids)).toBe(0);
  expect(forecastPage(h, ids.toReversed())).toBe(0);
  expect(forecastPage(h, [ids[0]])).toBe(0);
  expect(forecastPage(h, [...ids, ...input(h.pages[1])])).toBe(-1);
  expect(forecastPage(h, [])).toBe(-1);
  expect(forecastPage(h, [{ documentId: "missing" }])).toBe(-1);
});

it("gives a writer only originals and checks page and overview references separately", () => {
  const { h, questions } = collection("i");
  const p = h.pages[0];
  const available = notes(h, p);
  expect(Object.keys(available)).toEqual(["id", "title", "sources"]);
  const sent = JSON.stringify(available.sources);
  for (const q of questions) expect(sent).not.toContain(q.q);
  for (const c of p.claims) expect(sent).not.toContain(c.text);
  const [a, b] = available.sources;
  const first = { source: a.source, statement: a.body.slice(0, 135).trim(), quote: a.body };
  const rest = { ...first, source: b.source };
  const received = pageResult(available, { notes: [first, rest] });
  expect(received.facts).toHaveLength(1);
  expect(pageResult(available, { notes: [first, first] }).facts).toEqual(received.facts);
  const good = { reference: received.facts[0].reference, text: first.statement };
  expect(
    rootResult([received], { summary: [{ ...good, reference: a.source }, good, good] }),
  ).toEqual([{ ...good, pageId: p.id, title: p.title }]);
});

it("follows visible pages from whole overviews without pooling unrelated paragraphs", () => {
  const relatedPages = [
    { ref: "wiki:sky", title: "Altocumulus club" },
    { ref: "wiki:moon", title: "Lunar atlas" },
  ];
  const text = "Altocumulus club meets at dawn.\n\nLunar atlas lists the basalt craters.";
  const note = JSON.stringify({ text, relatedPages });
  const ask = "Where are the basalt craters?";
  const result = trace(note, ask);
  expect(result.pages.map((p) => p.ref)).toEqual(["wiki:moon"]);
  expect(result.hints[3]).toBe(true);
  expect(trace(note, "Where next for the Altocumulus club?").pages[0].ref).toBe("wiki:sky");
  expect(trace(JSON.stringify({ text }), ask).pages).toEqual([]);
  expect(
    trace(JSON.stringify({ text }) + "\n" + JSON.stringify([["Lunar atlas", "wiki:moon"]]), ask)
      .pages[0].ref,
  ).toBe("wiki:moon");
});
