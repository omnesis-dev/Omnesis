// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { catalog, validate } from "../../../brain-life/route-growth/catalog.mjs";
import { grade, paths, compare, summary } from "../../../brain-life/route-growth/judge.mjs";
import { combinations, study } from "../../../brain-life/route-growth/study.mjs";
import { library } from "../../../brain-life/route-growth/publish.mjs";
import { checkPage, observe } from "../../../brain-life/route-growth/owner.mjs";
import { comparison, stress } from "../../../brain-life/route-growth/trial.mjs";

const score = (kind, targets, offered) =>
  grade(kind, targets, {
    offered,
    named: [1],
    standing: [1, 9],
    noteBytes: offered.length ? 800 : 0,
    readMs: 1,
    sql: 12,
    namedSql: 9,
  });
const point = (index, offered, ids = [1, 2], kind = "join", wave = 2) => ({
  owner: index % 4,
  index,
  wave,
  partial: false,
  kind,
  stable: true,
  long: false,
  ready: true,
  rating: score(kind, ids, offered),
});
it("checks every ordered pair of distinct single-page targets and keeps names separate", () => {
  const item = (kind, id) => ["v", kind, "Ask for " + id, [id], [id], [id]];
  const mix = combinations([item("anchor", 1), item("single", 1), item("single", 2)]);
  expect(mix).toEqual([
    { named: true, question: "Ask for 1\nAsk for 2", ids: [1, 2] },
    { named: false, question: "Ask for 1\nAsk for 2", ids: [1, 2] },
    { named: false, question: "Ask for 2\nAsk for 1", ids: [2, 1] },
  ]);
  expect(() => combinations([item("single", 1), ["v", "single", "Invalid", [], [], []]])).toThrow(
    "Invalid single",
  );
  expect(() => stress([], [])).toThrow("Empty combined");
  const prior = [point(0, [1, 2]), point(1, [1, 4])];
  expect(stress(prior, prior).passes).toBe(true);
  expect(stress(prior, [point(0, [1]), point(1, [1, 2])]).passes).toBe(false);
  expect(stress(prior, [prior[0], point(1, [4])]).passes).toBe(false);
  expect(stress(prior, [prior[0], point(1, [])]).passes).toBe(false);
  expect(stress(prior, [prior[0], point(1, [1, 2])]).passes).toBe(true);
});

it("keeps genuine two-page evidence separate from distracting extras and repeated hints", () => {
  expect(score("join", [1, 2], [1, 2])).toMatchObject({
    hit: 2,
    useful: true,
    hidden: 1,
    recovered: 1,
    addedHits: 1,
    namedHits: 1,
  });
  expect(score("join", [1, 2], [1])).toMatchObject({ hit: 1, useful: false, harm: false });
  expect(score("single", [1], [3, 1])).toMatchObject({
    hit: 1,
    wrongFirst: true,
    wrongOnly: false,
    harm: true,
    newWrong: 1,
    useful: false,
  });
  expect(score("partial", [1], [9])).toMatchObject({ wrongOnly: true, newWrong: 0 });
});
it("a genuinely missing qualifier permits a related subject but yields no positive credit", () => {
  expect(score("related", [2], [2])).toMatchObject({
    hit: 0,
    required: 0,
    useful: false,
    harm: false,
    fulfilled: true,
  });
  expect(score("related", [2], [2, 3])).toMatchObject({
    unsolicited: true,
    extra: 1,
    wrongOnly: false,
  });
  expect(score("absent", [], [2])).toMatchObject({ unsolicited: true, wrongOnly: true });
  expect(score("absent", [], [])).toMatchObject({ fulfilled: true, useful: false });
});
it("two plausible rival subjects reward balance, tolerate silence and flag one-sided selection", () => {
  expect(score("ambiguous", [1, 2], [1, 2]).useful).toBe(true);
  expect(score("ambiguous", [1, 2], [])).toMatchObject({ harm: false, useful: false });
  expect(score("ambiguous", [1, 2], [1])).toMatchObject({ harm: true, incomplete: true, extra: 0 });
  expect(score("ambiguous", [1], [1]).useful).toBe(true);
  const partial = point(5, [2], [1, 2], "ambiguous");
  expect(summary([partial])).toMatchObject({
    precision: 1,
    strictPrecision: 0,
    useful: 0,
    harm: 1,
  });
  expect(summary([point(0, [9, 1], [1], "single")])).toMatchObject({ mrr: 0.5, wrongFirst: 1 });
});
it("counts sustained success once and distinguishes temporary losses from never finding a target", () => {
  const r = paths([
    point(0, [1, 2], undefined, undefined, 0),
    point(0, [], undefined, undefined, 1),
    point(0, [1, 2]),
    point(1, []),
  ]);
  expect(r).toMatchObject({ repeated: 1, stableCorrectStart: 1, displaced: 1, alwaysClean: 0 });
  const a = [point(1, [1, 2], undefined, undefined, 0), point(1, [1, 2])];
  const b = [point(1, [], undefined, undefined, 0), point(1, [1, 2])];
  expect(paths(b, a)).toMatchObject({ stableCorrectStart: 1, displaced: 1 });
  expect(compare(a, b).checks.growth).toBe(false);
});
it("holds the unnamed population fixed, penalizes waste and requires independent gains", () => {
  const a = [0, 1, 2, 3].map((i) => point(i, [1])),
    b = [0, 1, 2, 3].map((i) => point(i, [1, 2]));
  a[0].rating.named = 0;
  b[1].rating.noteBytes = 14000;
  b[2].rating.readMs = 51;
  const r = compare(a, b);
  expect(r.treatment.unnamed.n).toBe(1);
  expect(r.treatment.unnamedJoin.useful).toBe(1);
  expect(r.checks).toMatchObject({ cost: false, speed: false, accuracy: true });
  const single = (r) => ({ ...r, owner: 0 });
  expect(compare(a.map(single), b.map(single)).checks.breadth).toBe(false);
});
it("cannot win by going silent, adding irrelevant pages or resolving a tie arbitrarily", () => {
  const base = [0, 1, 2, 3].map((i) => point(i, [1], [1], "single"));
  const silent = base.map((_, i) => point(i, [], [1], "single"));
  const distract = base.map((_, i) => point(i, [1, 2], [1], "single"));
  const balanced = base.map((_, i) => point(i, [1, 2], [1, 2], "ambiguous"));
  const oneSided = balanced.map((_, i) => point(i, [1], [1, 2], "ambiguous"));
  expect(compare(base, silent).pair.silentSolo).toBe(4);
  expect(compare(base, silent).checks.reach).toBe(false);
  expect(compare(base, distract).checks.accuracy).toBe(false);
  expect(compare(balanced, oneSided).all.newNarrow).toBe(4);
  expect(compare(balanced, oneSided).checks.protection).toBe(false);
});
it("requires exact current support, even when a title appears to be correct", () => {
  const ref = "wiki:spring",
    title = "Open day",
    claim = "Meet outside the gates.";
  const text = JSON.stringify({
    statement: JSON.stringify({ claim, context: { pageTitle: title } }),
  });
  const evidence = { ref: ref + "#claim:entry0", text };
  const input = (props) =>
    checkPage(
      {
        content: claim,
        knowledgeContext: {
          nodeId: "spring",
          validity: "current",
          answerPolicy: { mode: "verified_support" },
          verifiedSupport: [evidence],
          ...props,
        },
      },
      ref,
      title,
      [claim],
    );
  expect(() => input({})).not.toThrow();
  expect(() => input({ answerPolicy: { mode: "source_checks" } })).toThrow();
  expect(() =>
    input({ verifiedSupport: [{ ...evidence, text: text.replace("gates", "shops") }] }),
  ).toThrow();
  expect(() =>
    input({ verifiedSupport: [{ ...evidence, text: text.replace("Open day", "Class trip") }] }),
  ).toThrow();
  expect(() =>
    input({ verifiedSupport: [{ ...evidence, ref: "wiki:other#claim:entry0" }] }),
  ).toThrow();
});
it("accepts broad clean gains while detecting a contaminated prior single even if totals improve", () => {
  const a = [0, 1, 2, 3].map((i) => point(i, [1])),
    b = [0, 1, 2, 3].map((i) => point(i, [1, 2]));
  expect(compare(a, b)).toMatchObject({
    passes: true,
    pair: { gained: 4 },
    leaveOneOut: [3, 3, 3, 3],
  });
  const adverse = compare(
    [...a, point(4, [1], [1], "anchor")],
    [...b, point(4, [1, 2], [1], "anchor")],
  );
  expect(adverse.pair).toMatchObject({ lostSolo: 1, pollutedSolo: 1, silentSolo: 0 });
  expect(adverse.checks.protection).toBe(false);
  const narrow = compare(
    [...a, point(4, [], [], "absent", 0)],
    [...b, point(4, [3], [], "absent", 0)],
  );
  expect(narrow.all.newUnsolicited).toBe(1);
  expect(narrow.passes).toBe(false);
  expect(() => compare(a, b.slice(1))).toThrow();
  expect(() => compare(a, b.slice().reverse())).toThrow();
});
it("rejects future labels, missing waves and duplicate slots before a request", () => {
  const { rows, asks } = catalog("demo").owners[0];
  expect(() =>
    validate(rows, [...asks, ["u", "single", "An early request", [28], null, [28]]]),
  ).toThrow();
  expect(() =>
    validate(
      rows.filter((r) => r[1] !== 1),
      asks,
    ),
  ).toThrow();
  expect(() => validate([...rows, rows[0]], asks)).toThrow();
});
it("counts explicit context opt-outs without an optional read or a counterfactual lookup", async () => {
  const lib = library();
  try {
    const rows = catalog("demo").owners[0].rows.filter((p) => p[1] === 0);
    lib.write(0, rows);
    lib.advance();
    lib.settle();
    const title = rows[0][3];
    const [on, off, back] = await observe(lib, [title, "Memory off. Translate " + title, title]);
    expect(on.offered).toContain(rows[0][2]);
    expect(off).toEqual({
      offered: [],
      named: [],
      standing: [],
      noteBytes: 0,
      sql: 0,
      namedSql: 0,
      readMs: 0,
    });
    expect(back.offered).toEqual(on.offered);
    expect(back.sql).toBeGreaterThan(0);
  } finally {
    lib.close();
  }
});

it("guards real page publication, first owner dispatch and parity of traced and untraced reads", async () => {
  const a = await study("demo");
  const both = comparison(a, a);
  expect(a.size.map((s) => s.pages)).toEqual([8, 14, 36]);
  expect(a.size.at(-1).pending).toBeGreaterThan(0);
  expect(both.control.final.n).toBe(26);
  expect(both.control.final.hidden).toBeGreaterThan(0);
  expect(both.control.long.n).toBeGreaterThan(0);
  expect(both.control.partial.n).toBe(26);
  expect(both.control.final.sql).toBeGreaterThan(0);
  expect(both.pair).toMatchObject({ lost: 0, gained: 0, newHarm: 0 });
  expect(both.passes).toBe(false);
  expect(() => comparison(a, { ...a, layout: "different" })).toThrow();
  for (const split of ["sealed", "tide", "outer", "inlet", "lake", "groves"]) {
    const incomplete = { ...a, split };
    expect(() => comparison(incomplete, incomplete)).toThrow("Unexpected transfer population");
    await expect(study(split)).rejects.toThrow("Expected a frozen manual pair");
  }
}, 15000);
