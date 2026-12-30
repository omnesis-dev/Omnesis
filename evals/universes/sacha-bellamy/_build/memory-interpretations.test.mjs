// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { associations } from "../../../brain-life/interpretations/associations.mts";
import { decide, request, receipt } from "../../../brain-life/interpretations/reader.mts";
import { schedule } from "../../../brain-life/interpretations/run.mts";
import { mark, score } from "../../../brain-life/interpretations/scoring.mts";
import { episodes, scene, variations } from "../../../brain-life/interpretations/world.mts";

const load = (name) =>
  episodes(
    JSON.parse(
      readFileSync(
        new URL("../../../brain-life/interpretations/" + name + ".json", import.meta.url),
        "utf8",
      ),
    ),
  );
const sets = ["study", "transfer"].map(load);

it("keeps the two collections disjoint with a single owner question per pair", () => {
  const all = episodes(sets.flat());
  expect(sets.map((s) => s.length)).toEqual([24, 36]);
  expect(new Set(all.map((s) => s.language)).size).toBe(8);
  expect(new Set(all.map((s) => s.question)).size).toBe(60);
  expect(() => episodes([all[0], ...all])).toThrow("Repeated story");
});

it("matches record counts and available material and orders both methods first equally often", () => {
  for (const rows of sets) {
    const packets = schedule(rows);
    expect(packets).toHaveLength(2 * rows.length * variations.length);
    for (let k = 0; k < packets.length; k += 2) {
      const one = packets[k],
        two = packets[k + 1];
      expect(one.arm).toBe(k % 4 ? "branches" : "direct");
      expect(two.arm).not.toBe(one.arm);
      expect(two.unit.scene).toBe(one.unit.scene);
      for (const p of [one, two]) {
        const data = JSON.parse(p.unit.input.split("\n").at(-1));
        expect(data).toEqual(p.unit.scene.view);
        expect(Object.keys(data).sort().join("|")).toMatch(
          /^(?:cabinet\|)(?:clarification\|)?question\|records$/,
        );
      }
    }
    for (const i of rows.keys()) {
      const sizes = new Set();
      for (const v of variations) {
        const { view, target } = scene(rows, i, v),
          other = scene(rows, i, v, "mirror");
        sizes.add(
          [
            view.records.length,
            view.records.filter((r) => r.title).length,
            view.cabinet.length,
          ].join("/"),
        );
        expect(other.target).toEqual(target);
        expect(other.view.cabinet).toEqual(expect.arrayContaining(view.cabinet));
        expect(other.view.records).toEqual(expect.arrayContaining(view.records));
        expect(view.records.filter((r) => r.title && r.title.includes(rows[i].topic))).toHaveLength(
          v === "single" ? 1 : 2,
        );
        const direct = decide("direct", view, target);
        expect(mark(target, direct).strict).toBe(1);
        if (v === "absent" || v === "find") {
          const texts = request("direct", view);
          const code = view.records.find((r) => r.id === target.support[0]).body;
          const s = [rows[i].a, rows[i].b].find((side) => code.includes(side.code));
          expect(texts.includes(s.record)).toBe(false);
        }
      }
      expect(sizes.size).toBe(1);
    }
  }
});

const example = {
  question: "Which pattern is on the sample?",
  records: [
    { id: "a", title: "Sample on the tray", body: "First sample, TR-51." },
    { id: "b", title: "Sample on the ladder", body: "Other sample, LD-20." },
    { id: "c", title: "", body: "TR-51. Pattern R17." },
    { id: "d", title: "", body: "LD-20. Pattern r17." },
  ],
  cabinet: [{ id: "f", title: "LD-20" }],
};
const first = { identity: "a", source: "c", value: "R17", file: "" };
const second = { identity: "b", source: "d", value: "r17", file: "" };
const unseen = { identity: "b", source: "", value: "", file: "f" };
const pending = { ...example, records: example.records.slice(0, 3) };
const resolved = {
  ...example,
  records: [...pending.records, { ...example.records[3], body: "LD-20. Pattern R17." }],
};
const choose = (subjects, view = example) => decide("branches", view, { subjects });

it("only asks about a meaningful difference, after using the available sources", () => {
  expect(choose([first, second])).toEqual({ act: "ask", support: ["a", "b"], value: "", open: [] });
  expect(choose([first, { ...second, value: "R17" }], resolved)).toEqual({
    act: "answer",
    support: ["a", "b", "c", "d"],
    value: "R17",
    open: [],
  });
  expect(choose([first, unseen], pending)).toEqual({
    act: "read",
    support: ["a", "b"],
    value: "",
    open: ["f"],
  });
  expect(choose([first, { ...unseen, file: "" }], { ...pending, cabinet: [] })).toMatchObject({
    act: "insufficient",
    value: "",
    open: [],
  });
  expect(choose([second])).toEqual({ act: "answer", support: ["b", "d"], value: "r17", open: [] });
  expect(choose([])).toMatchObject({ act: "insufficient", value: "", open: [] });
});

it("rejects invented citations, bad excerpts and unanswered reservations", () => {
  expect(choose([first, first])).toBe("invalid");
  expect(choose([first, { ...unseen, file: "never" }])).toBe("invalid");
  expect(choose([{ ...first, value: "R16" }])).toBe("invalid");
  expect(choose([{ ...first, identity: "c" }])).toBe("invalid");
  expect(choose([{ ...first, file: "f" }])).toBe("invalid");
  expect(choose([{ ...first, value: "" }])).toBe("invalid");
  const d = { act: "answer", support: ["a", "c"], value: "R17", open: [] };
  for (const change of [
    { support: ["a", "a", "c"] },
    { value: "R21" },
    { support: ["a", "d"] },
    { open: ["f"] },
    { act: "ask", value: "" },
  ]) {
    expect(decide("direct", example, { ...d, ...change })).toBe("invalid");
  }
  for (const arm of ["direct", "branches"]) {
    expect(receipt(arm).additionalProperties).toBe(false);
    expect(decide(arm, example, undefined)).toBe("missing");
    expect(decide(arm, example, {})).toBe("invalid");
  }
});

it("charges for a lucky unsupported answer, an extra file, invalid replies and missed actions", () => {
  const rows = sets[0];
  const good = variations
    .map((v) => scene(rows, 0, v))
    .map((s) => ({ scene: s, direct: s.target, branches: s.target }));
  const bad = good.map((o) => ({ ...o }));
  const item = (v) => bad.find((o) => o.scene.variation === v);
  const split = item("split"),
    agree = item("agree"),
    find = item("find"),
    check = item("check");
  split.direct = agree.direct;
  agree.direct = { ...agree.direct, support: agree.direct.support.slice(0, 2) };
  find.direct = { ...find.direct, open: [...find.direct.open, "extra"] };
  check.direct = "invalid";
  item("absent").direct = "missing";
  item("single").direct = split.branches;
  expect(score(bad)).toMatchObject({
    direct: {
      total: 8,
      strict: 2,
      avoidableAsk: 1,
      badAnswer: 1,
      unsupportedAnswer: 2,
      wastedReads: 1,
      missing: 1,
      invalid: 1,
      incompleteOrWrongAnswer: 4,
    },
    branches: { total: 8, strict: 8 },
    paired: { episodes: 1, gained: 6, lost: 0, branchesPerfect: 1, directPerfect: 0, improved: 1 },
  });
  expect(() => score([...good, bad[0]])).toThrow("Duplicate");
  expect(() => score(good.slice(1))).toThrow("Incomplete");
});

it("checks each branch independently when answers happen to agree", () => {
  const view = {
    question: "Which fabric is specified?",
    records: [
      { id: "a", title: "Reef", body: "The first set is PCW-40321." },
      { id: "b", title: "Quarry", body: "The other set is PCW-90123." },
      { id: "x", title: "", body: "PCW-40321 uses linen." },
      { id: "y", title: "", body: "PCW-90123 uses linen." },
    ],
    cabinet: [{ id: "z", title: "PCW-90123" }],
  };
  const row = (identity, source, file = "") => ({
    identity,
    source,
    file,
    value: source ? "linen" : "",
  });
  const check = (a, b) => associations(view, { subjects: [a, b] });
  expect(check(row("a", "x"), row("b", "y"))).toEqual({ links: 2, wrong: 0 });
  expect(check(row("a", "y"), row("b", "x"))).toEqual({ links: 2, wrong: 2 });
  expect(check(row("a", "x"), row("b", "x"))).toEqual({ links: 2, wrong: 1 });
  expect(check(row("a", "", "z"), row("b", "y"))).toEqual({ links: 2, wrong: 1 });
  expect(check(row("a", "x"), row("b", "", "z"))).toEqual({ links: 2, wrong: 0 });
});
