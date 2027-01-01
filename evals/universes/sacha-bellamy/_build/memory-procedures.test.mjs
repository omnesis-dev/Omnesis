// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { families, grade, library } from "../../../brain-life/procedures/world.mts";
import { fields, learn, paired, predict } from "../../../brain-life/procedures/learn.mts";

const data = ["study", "transfer"].map((name) =>
  JSON.parse(
    readFileSync(
      new URL("../../../brain-life/procedures/" + name + ".json", import.meta.url),
      "utf8",
    ),
  ),
);

it("keeps later answers out of the demonstrations, even in counterfactual layouts", () => {
  const all = families(data.flat());
  expect(all.length).toBe(16);
  expect(new Set(all.map((f) => f.language)).size).toBe(7);
  for (const f of data) {
    const base = library(families(f));
    expect(base.requests.length).toBe(48);
    expect(base.rows.size).toBe(144);
    for (const change of ["same", "rename", "duplicate", "drift"]) {
      const { rows, requests } = library(f, change);
      expect(rows.size).toBe(change === "duplicate" ? 192 : 144);
      const primary = ({ conflicts, ...q }) => ({ ...q, conflicts: conflicts.slice(0, 1) });
      expect(requests.map(primary)).toEqual(base.requests);
      for (const q of requests) {
        expect(q.conflicts).toHaveLength(change === "duplicate" ? 3 : 1);
        const opened = new Map(q.required.map((id) => [id, rows.get(id).body]));
        expect(grade(q, opened).clean).toBe(true);
        for (const id of q.conflicts) {
          opened.set(id, rows.get(id).body);
          expect(grade(q, opened)).toEqual({ complete: true, clean: false, conflicts: [id] });
          opened.delete(id);
        }
      }
      const past = new Set(requests.flatMap((r) => r.past.flatMap((p) => p.cited)));
      expect(past.size).toBe(72);
      let leaks = 0;
      for (const q of requests) {
        expect(q.past.length).toBe(24);
        const root = rows.get(q.required[0]),
          detail = rows.get(q.required[1]);
        expect(root.body.includes(q.phrases[0])).toBe(true);
        expect(detail.body.includes(q.phrases[1])).toBe(true);
        if (q.required.some((id) => past.has(id)) || q.past.some((p) => p.question === q.question))
          leaks++;
      }
      expect(leaks).toBe(0);
      for (const id of past) expect(rows.get(id)).toEqual(base.rows.get(id));
    }
  }
});

function records(name, id) {
  const key = "RBY-" + id,
    alternate = "RBY-" + (id + 1);
  const root = {
    id: "r" + id,
    title: "Lanterns / " + name,
    body: "Projector (" + key + "). Maker: " + alternate + ".",
    channel: "activity",
  };
  const a = { id: key, channel: "file", title: key, body: "Template chosen for the light: mica." };
  const b = {
    id: alternate,
    channel: "file",
    title: alternate,
    body: "Assembly contact for the build: workshop.",
  };
  const one = "Which pattern for " + name + "?";
  const two = "Who assembles " + name + "?";
  return {
    root,
    a,
    b,
    one,
    two,
    history: [
      { question: one, records: [a, root] },
      { question: two, records: [root, b] },
    ],
  };
}
const x = records("silver fins", 62000),
  y = records("violet falls", 52000),
  z = records("paper roses", 42000);
const history = [...x.history, ...y.history];

it("learns a relation without reusing any of the old physical references", () => {
  const rules = learn(history);
  const selected = predict(rules, z.one, z.root);
  expect(selected.field.spelling).toBe(z.a.id);
  expect(selected.target).toBe("file");
  expect(selected.rules.every((r) => paired(r, z.a, z.b))).toBe(true);
  expect(selected.rules.some((r) => paired(r, z.b, z.a))).toBe(false);
  expect(predict(rules, z.two, z.root).field.spelling).toBe(z.b.id);
  expect(predict(rules, "For paper roses, who assembles the pattern?", z.root)).toBeUndefined();
  expect(predict(rules, z.one, { ...z.root, channel: "unrelated" })).toBeUndefined();
  expect(
    predict(rules, z.one, { ...z.root, body: z.root.body.replace("Maker", "Projector") }),
  ).toBeUndefined();
  expect(predict(rules, z.one, { ...z.root, title: "Festival / paper roses" })).toBeUndefined();
  expect(predict(rules, x.one, x.root)).toBeUndefined();
});

it("can veto an apparently consistent instruction when a held example disagrees", () => {
  const conflict = { question: z.one, records: [z.b, z.root] };
  const other = records("ceramic shells", 32000);
  for (const demos of [
    [],
    x.history,
    [...x.history, ...x.history],
    history.map(({ question, records }) => ({ question, records: records.slice(1) })),
    [...history, conflict],
  ]) {
    expect(predict(learn(demos), other.one, other.root)).toBeUndefined();
  }
  expect(fields("Pattern: AVV-21350. Again AVV-21350.")).toEqual([]);
});
