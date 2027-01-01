// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { classify, forGrading, histories, review } from "../../../brain-life/noticing/surprise.mts";
import {
  episodes,
  firstPass,
  measure,
  sample,
  timeline,
} from "../../../brain-life/noticing/conditional.mts";
import { decisionRequest, resolveDecision } from "../../../brain-life/noticing/decide.mts";

test("changing dependence keeps the latest two records and both frequencies unchanged", () => {
  const cases = ["o", "p", "q"].flatMap(sample);
  expect(new Set(cases.map((s) => s.id)).size).toBe(30);
  for (const story of cases) {
    const a = timeline(story, false, false),
      b = timeline(story, true, false);
    expect(a).toHaveLength(9);
    expect(a.slice(0, 2)).toEqual(b.slice(0, 2));
    const headers = (docs) => docs.map(({ body: _body, ...row }) => row);
    expect(headers(a)).toEqual(headers(b));
    expect(headers(a)).toEqual(headers(timeline(story, false, true)));
    expect(a.filter(({ body }, i) => b[i].body !== body)).toHaveLength(4);
    for (const docs of [a, b]) {
      expect(docs.filter(({ body }) => body.includes(story.x))).toHaveLength(4);
      expect(docs.filter(({ body }) => body.includes(story.y))).toHaveLength(5);
      expect(new Set(docs.map((row) => row.body)).size).toBe(9);
      expect(new Set(docs.map((row) => row.hours)).size).toBe(9);
      expect(JSON.stringify(docs)).not.toContain(story.ask);
      expect(JSON.stringify(docs)).not.toContain(story.answer);
    }
  }
});
test("rejects a repeated body, a missing witness or a label in a record", () => {
  const rows = sample("o");
  const revise = (patch) => episodes([{ ...rows[0], ...patch }, ...rows.slice(1)]);
  expect(() => revise({ latest: rows[1].latest })).toThrow();
  expect(() => revise({ a: rows[0].a.slice(1) })).toThrow();
  expect(() => revise({ latest: rows[0].latest + " " + rows[0].x })).toThrow();
  expect(() => revise({ answer: rows[0].latest })).toThrow();
});
test("a wrong pair still interrupts a mixed control, including in shared windows", () => {
  const hits = [true, false];
  const mixed = { hits: [false, false], offers: 1 };
  expect(firstPass(hits, mixed)).toEqual([
    { hit: true, mixed: false, twin: false },
    { hit: false, mixed: false, twin: false },
  ]);
  expect(firstPass(hits, { ...mixed, offers: 0 }).map((r) => r.twin)).toEqual([true, false]);
});
test("charges both histories and every pass with a bounded opening budget", () => {
  const stories = sample("o").slice(0, 3);
  for (const mode of ["plain", "competing", "restart", "partial", "busy"]) {
    const result = measure(stories, mode);
    expect(result.subjects).toBe(3);
    expect(result.passes).toBe(mode === "competing" ? 16 : 24);
    expect(result.peak).toBeLessThanOrEqual(16);
    expect(result.reads).toBeGreaterThan(0);
    expect(result.twins).toBeLessThanOrEqual(result.hits);
    expect(result.hits).toBeLessThanOrEqual(3);
  }
});

test("uncued notebooks change only the current body, never revealing the author's judgment", () => {
  const stories = ["p", "q", "r", "s"].flatMap(histories);
  expect(stories).toHaveLength(88);
  for (let i = 0; i < stories.length; i += 2) {
    const a = stories[i],
      b = stories[i + 1];
    expect(a.records).toHaveLength(9);
    expect(a.records.slice(1)).toEqual(b.records.slice(1));
    expect(a.records[0].title).toBe(b.records[0].title);
    expect(a.records[0].body).not.toBe(b.records[0].body);
    expect(a.pairs).toHaveLength(1);
    expect(b.pairs).toHaveLength(0);
  }
  const sample = review(stories[0], "all");
  expect(sample.labels).toHaveLength(9);
  expect(sample.input).not.toContain(stories[0].reason);
  expect(sample.input).not.toContain(stories[0].id);
  const cite = (id) => ({
    id: "n" + (sample.labels.indexOf(id) + 1),
    quote: sample.scene.records.find((r) => r.id === id).body,
  });
  const [x, y] = sample.scene.pairs[0];
  const insight = { first: cite(x), second: cite(y), consequence: "Compare the two entries." };
  const grade = (patch) => classify(sample, { insight: { ...insight, ...patch } });
  expect(grade({})).toMatchObject({ kind: "offered", hit: true, withoutArrival: false });
  const partial = { ...sample, labels: sample.labels.slice(0, -1) };
  expect(
    classify(partial, {
      insight: { ...insight, first: cite(partial.labels[0]), second: cite(partial.labels.at(-1)) },
    }),
  ).toMatchObject({ kind: "offered", hit: false, withoutArrival: true });
  expect(grade({ second: cite(x) }).kind).toBe("invalid");
  expect(grade({ first: { ...cite(x), quote: cite(y).quote } }).kind).toBe("invalid");
  expect(grade({ second: { ...cite(y), id: "n10" } }).kind).toBe("invalid");
  expect(grade({ second: cite(sample.labels[0]) })).toMatchObject({ kind: "offered", hit: false });
  expect(classify(sample, { insight: null }).kind).toBe("quiet");
});

test("grades shortlists and full reads using only absolute chronological citations", () => {
  const scene = histories("t")[0];
  const [latest, prior] = scene.records.toSorted((a, b) => a.hours - b.hours);
  const consequence = "Check the earlier note.";
  const insight = {
    first: { id: "n1", quote: prior.body },
    second: { id: "n2", quote: latest.body },
    consequence,
  };
  const lead = classify({ scene, labels: [prior.id, latest.id] }, { insight });
  const full = resolveDecision(decisionRequest(latest, scene.records.slice(1)), {
    decision: "different_action",
    advice: { earlier: "e8", consequence },
  });
  const grade = forGrading(scene, lead);
  expect(grade).toEqual(forGrading(scene, full));
  expect(grade).toEqual({
    records: scene.records
      .toSorted((a, b) => b.hours - a.hours)
      .map(({ title, body, hours }, i) => ({
        id: "n" + (i + 1),
        title,
        body,
        hours,
      })),
    first: { id: "n8", quote: prior.body },
    second: { id: "n9", quote: latest.body },
    consequence,
  });
  expect(() => forGrading(scene, { ...lead, keys: [latest.id, prior.id] })).toThrow("Unbound");
});
