// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { packet, roster, add, totals } from "../../../brain-life/noticing/selection.mts";
import {
  credit,
  scenes,
  pairedScenes,
  pairedTotals,
  pairedPacks,
} from "../../../brain-life/noticing/trial.mts";

test("a reference alone does not identify a useful comparison", () => {
  const cases = scenes(
    JSON.parse(
      readFileSync(
        new URL("../../../brain-life/noticing/references.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  expect(cases).toHaveLength(56);
  expect(cases.flatMap((e) => e.records)).toHaveLength(373);
  expect(cases.filter((e) => !e.pairs.length)).toHaveLength(28);
  expect(cases.flatMap((e) => e.pairs)).toHaveLength(28);
  for (const { pairs, records } of cases) {
    for (const pair of pairs)
      expect(new Set(records.filter((r) => pair.includes(r.id)).map((r) => r.via)).size).toBe(2);
  }
});

test("every second world changes just one original with all its identifying information held fixed", () => {
  const rows = pairedScenes();
  expect(rows).toHaveLength(64);
  expect(rows.filter((r) => r.pairs.length)).toHaveLength(32);
  for (let i = 0; i < 32; ++i) {
    const a = rows[i],
      b = rows[i + 32];
    expect(a.records).toHaveLength(6);
    expect(b.records).toHaveLength(6);
    expect([...a.pairs, ...b.pairs]).toHaveLength(1);
    const [, id] = [...a.pairs, ...b.pairs][0];
    for (const [j, left] of a.records.entries()) {
      const right = b.records[j];
      if (left.id === id) {
        expect(left.body).not.toBe(right.body);
        expect({ ...left, body: right.body }).toEqual(right);
      } else expect(left).toEqual(right);
    }
  }
});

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

test("a short final pack never sees the alternative history of its own sources", () => {
  const rows = ["a", "b"].flatMap((version) =>
    [1, 2, 3, 4, 5].map((i) => ({
      ...scene,
      id: version + "-" + i,
      records: scene.records.map((r) => ({ ...r, body: version + i })),
    })),
  );
  const packs = pairedPacks(rows, 2);
  expect(packs.map((p) => [...new Set(p.records.map((r) => r.body))])).toEqual([
    ["a1", "a2"],
    ["a3", "a4"],
    ["a5"],
    ["b1", "b2"],
    ["b3", "b4"],
    ["b5"],
  ]);
  expect(packs.map((p) => p.pairs.length)).toEqual([2, 2, 1, 2, 2, 1]);
  expect(pairedTotals([true, true, false, true, false, true])).toEqual({
    pairs: 3,
    bothVersions: 1,
  });
  expect(() => pairedTotals([true, false, true])).toThrow(/opposite/);
  expect(() => pairedPacks([...rows.slice(0, 5), ...rows.slice(5).reverse()], 2)).toThrow(
    /Unmatched/,
  );
});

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
