// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { packet, roster, add, totals } from "../../../brain-life/noticing/selection.mts";
import { credit, scenes } from "../../../brain-life/noticing/trial.mts";

const scene = {
  id: "table",
  language: "en",
  reason: "One table and its collection slip.",
  records: ["a", "b", "c", "d"].map((id, i) => ({
    id,
    via: "manual",
    hours: 1 + i * 60,
    title: "Reserved table " + id,
    body: "Confirmation for table " + id + ".",
  })),
  pairs: [["a", "d"]],
};

test("pair labels are distinct, available, and inside the planning horizon", () => {
  expect(scenes([scene])).toEqual([scene]);
  expect(() => scenes([scene, scene])).toThrow(/Duplicate scene/);
  for (const pairs of [
    [["a", "missing"]],
    [
      ["a", "b"],
      ["c", "b"],
    ],
    [["a", "a"]],
  ]) {
    expect(() => scenes([{ ...scene, pairs }])).toThrow(/Invalid expected pair/);
  }
  const previous = scene.records.map((r) => ({ ...r, hours: Math.floor(r.hours / 2) + 168 }));
  expect(() => scenes([{ ...scene, records: previous }])).toThrow(/Invalid expected pair/);
  const duplicate = scene.records.map((r) => ({ ...r, hours: 1 }));
  expect(() => scenes([{ ...scene, records: duplicate }])).toThrow(/Duplicate id or timestamp/);
});
test("a pair earns credit once, but every extra suggestion counts against precision", () => {
  const score = { expected: 0, offered: 0, useful: 0, complete: 0, exact: 0, top: 0, quiet: 0 };
  credit(score, scene.pairs, [
    ["d", "a"],
    ["a", "d"],
    ["a", "b"],
  ]);
  expect(score).toEqual({
    expected: 1,
    offered: 3,
    useful: 1,
    complete: 1,
    exact: 0,
    top: 1,
    quiet: 0,
  });
  credit(score, [], []);
  credit(score, [], [["a", "d"]]);
  credit(
    score,
    [
      ["b", "c"],
      ["a", "d"],
    ],
    [["d", "a"]],
  );
  expect(score).toEqual({
    expected: 3,
    offered: 5,
    useful: 2,
    complete: 1,
    exact: 1,
    top: 2,
    quiet: 1,
  });
});
test("the short reading list keeps earlier context and requires exact supporting passages", () => {
  const p = packet(scene, "witness");
  expect(p.exposed).toBe(1);
  const doc = (k) => [...p.index].find(([, id]) => id === k)[0];
  const pair = {
    first: doc("a"),
    second: doc("d"),
    reason: "schedule",
    firstQuote: "Confirmation for table a",
    secondQuote: "Confirmation for table d",
  };
  const count = (...read) => {
    const score = totals();
    add(score, p, { read }, "witness");
    return score;
  };
  expect(count(pair)).toMatchObject({ reader: { offered: 1, useful: 1, exact: 1 } });
  expect(count({ ...pair, firstQuote: "Confirmation for table d" })).toMatchObject({
    unsupported: 1,
    reader: { offered: 1, useful: 0, expected: 1 },
  });
  for (const q of [count(pair, pair), count({ ...pair, first: "missing" })]) {
    expect(q).toMatchObject({ invalid: 1, reader: { useful: 0, expected: 1 } });
    expect(q.reader.offered).toBeGreaterThan(0);
  }
});
test("only explicit silence counts on a quiet day, including interrupted trials", () => {
  const p = packet({ ...scene, pairs: [] }, "openings");
  const score = totals();
  add(score, p, undefined);
  add(score, p, { read: [] });
  expect(score).toMatchObject({
    histories: 2,
    controls: 2,
    failed: 1,
    reader: { quiet: 1, exact: 1 },
  });
});
test("the two fictional comparisons have separate histories and counts", () => {
  for (const [name, n, pairs, controls] of [
    ["pilot", 12, 10, 4],
    ["independent", 72, 62, 24],
    ["practice", 31, 23, 11],
    ["replication", 80, 64, 32],
  ]) {
    const histories = roster(name);
    expect([
      histories.length,
      histories.flatMap((s) => s.pairs).length,
      histories.filter((s) => !s.pairs.length).length,
    ]).toEqual([n, pairs, controls]);
  }
});
