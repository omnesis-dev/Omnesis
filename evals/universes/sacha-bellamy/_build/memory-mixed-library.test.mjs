// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { clock, digest } from "../../../brain-life/decisions/cases.mts";
import { worlds, scoreLookup } from "../../../brain-life/decisions/mixed-library.mts";
import { directSearch, echo, phrases } from "../../../brain-life/decisions/mixed-query.mts";
import { eachWorld, lookup, preview } from "../../../brain-life/decisions/mixed-lookup.mts";
import { replay } from "../../../brain-life/manual-replay.mjs";
import {
  aheadSchema,
  batches,
  copyTerms,
  keywords,
  parseBatch,
} from "../../../brain-life/decisions/ahead.mts";
import { prepare } from "../../../brain-life/decisions/prepare-ahead.mts";

vi.mock("../../../brain-life/manual-replay.mjs", () => ({ replay: vi.fn() }));

it("mixes all subjects with the larger archive without leaking a group or current label", () => {
  for (const bank of ["alternates", "contrast"]) {
    const { versions, pairs, scenes } = worlds(bank);
    const [a, b] = versions;
    expect(versions).toHaveLength(2);
    expect(pairs.length * 2).toBe(scenes.length);
    expect(a.originals).toHaveLength(640 + 7 * pairs.length);
    const changed = new Set();
    for (const [i, x] of a.originals.entries()) {
      const y = b.originals[i];
      expect(x.id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-b[a-f0-9]{3}-[a-f0-9]{12}$/u);
      expect(Object.keys(x).sort()).toEqual(["at", "body", "id", "medium", "source", "title"]);
      expect({ ...x, body: y.body }).toEqual(y);
      if (x.body !== y.body) changed.add(x.id);
    }
    expect(changed.size).toBe(pairs.length);
    for (const [i, r] of a.requests.entries()) {
      const other = b.requests[i];
      expect(other.ask).toBe(r.ask);
      expect(other.ids).toEqual(r.ids);
      expect(changed.has(r.ids[0])).toBe(false);
      expect(r.ids.filter((id) => changed.has(id))).toHaveLength(1);
    }
  }
});

it("adds competing histories with the same recent timestamps to both versions", () => {
  for (const bank of ["alternates", "contrast"]) {
    const {
      versions: [a, b],
      scenes,
    } = worlds(bank, true);
    expect(a.originals).toHaveLength(1340);
    expect(a.requests.length * 2).toBe(scenes.length);
    expect(a.originals.map((r) => [r.id, r.at])).toEqual(b.originals.map((r) => [r.id, r.at]));
    const recent = a.originals.filter((r) => Date.parse(r.at) > clock - 7 * 86400000);
    expect(recent).toHaveLength(250);
    expect(new Set(recent.map((r) => r.at)).size).toBe(recent.length);
    expect(a.originals.filter((r, i) => r.body !== b.originals[i].body)).toHaveLength(
      a.requests.length,
    );
  }
});

it("scores a complete set only when the current and every indispensable source arrived", () => {
  const lib = worlds("practice");
  const traces = new Map(
    lib.versions[0].requests.map(({ i, ids }) => [
      i,
      {
        ids: [ids[0], ...lib.scenes[i].need.map((j) => ids[j + 1])],
        seen: ids,
        bytes: 1,
        previewBytes: 0,
        searches: 1,
        ms: 1,
      },
    ]),
  );
  expect(scoreLookup(lib, traces)).toMatchObject({
    complete: 12,
    current: 16,
    oldFound: 18,
    reach: 12,
  });
  const pair = traces.get(lib.scenes.findIndex((s) => s.need.length === 2));
  pair.ids.pop();
  expect(scoreLookup(lib, traces)).toMatchObject({
    complete: 11,
    current: 16,
    oldFound: 17,
    reach: 12,
  });
  pair.ids.push(pair.ids[0]);
  expect(() => scoreLookup(lib, traces)).toThrow("duplicated");
});

it("offers a question and only visible previews and accepts at most two short phrases", () => {
  const query = "Can the tandem carry this chest?";
  const other = { title: "Earlier", text: "Rides on a tandem", days: 12 };
  const current = { title: "Tandem fit", text: "bike rack measurements", days: 1 };
  const hits = [other, current];
  expect(JSON.parse(directSearch(query, hits).split("\n").at(-1))).toEqual({ ask: query, hits });
  expect(echo(query, hits)).toEqual([current.title, current.text]);
  expect(echo(query, [])).toEqual([]);
  expect(phrases({ subject: " tandem ", condition: "tandem" })).toEqual(["tandem"]);
  expect(phrases({ subject: "", condition: "" })).toEqual([]);
  for (const bad of ["a\nb", "x".repeat(161)])
    expect(phrases({ subject: bad, condition: "" })).toBeUndefined();
  expect(phrases({ subject: "x", condition: "", answer: "y" })).toBeUndefined();
});

it("a real mixed search can only score published, quotable originals", async () => {
  const library = worlds("practice");
  const { originals, requests } = library.versions[0];
  vi.useFakeTimers({ toFake: ["Date"], now: clock });
  try {
    const ids = new Set(originals.map((r) => r.id));
    let visits = 0;
    await eachWorld(
      { ...library, versions: [{ originals, requests: requests.slice(0, 2) }] },
      undefined,
      async (w, q) => {
        const hints = await preview(w, q);
        expect(hints.hits.length).toBeGreaterThan(0);
        expect(hints.hits.length).toBeLessThanOrEqual(6);
        for (const row of hints.hits)
          expect(Object.keys(row).sort()).toEqual(["days", "text", "title"]);
        const { trace, records } = await lookup(w, q, echo(q, hints.hits), hints);
        expect(trace.ids).toEqual(records.map((r) => r.id));
        expect(trace.ids.length).toBeGreaterThan(0);
        expect(trace.ids.length).toBeLessThanOrEqual(6);
        expect(trace.ids.every((id) => ids.has(id) && trace.seen.includes(id))).toBe(true);
        expect(trace.searches).toBeGreaterThan(hints.searches);
        expect(trace.previewBytes).toBe(hints.bytes);
        visits++;
      },
    );
    expect(visits).toBe(2);
  } finally {
    vi.useRealTimers();
  }
}, 30_000);

const week = 7 * 86_400_000;
function entry(n, age = 0) {
  return {
    id: "internal-" + n,
    source: "archive:hidden",
    medium: "note",
    title: "Raft " + n,
    body: "Reserve the berth for raft " + n + ".",
    at: new Date(clock - age).toISOString(),
  };
}

it("plans once per recent original across worlds without exposing owner questions, answers or keys", () => {
  const recent = Array.from({ length: 7 }, (_, i) => entry(i, i ? week - 1 : 0));
  const older = entry(8, week);
  const excluded = [
    older,
    entry(9, -1),
    { ...entry(10), at: "invalid" },
    { ...entry(11), loss: "deleted" },
    { ...entry(12), loss: "removed" },
  ];
  const a = {
    originals: [...recent, ...excluded],
    requests: [{ ask: "secret question", ids: [older.id] }],
    answer: "secret answer",
  };
  const b = { originals: [...recent.toReversed(), { ...older, body: "alternative past" }] };
  const units = batches([a, b]);
  expect(units).toEqual(batches([b, a]));
  expect(units).toEqual(batches([{ originals: recent }]));
  expect(units.map((u) => u.rows.length)).toEqual([6, 1]);
  expect(units.flatMap((u) => u.rows.map((r) => r.id))).toEqual(recent.map((r) => r.id));
  for (const { input, rows } of units) {
    expect(input).not.toMatch(/internal-|secret|archive:hidden|alternative past/);
    expect(JSON.parse(input.split("\n").at(-1))).toEqual(
      rows.map(({ title, body }, i) => ({ entry: String(i + 1), title, body })),
    );
  }
});

it("never uses one world's advance index on a conflicting or expired version", () => {
  const a = { originals: [entry(0)] };
  for (const row of [
    { ...entry(0), body: "New terms." },
    entry(0, week),
    { ...entry(0), loss: "removed" },
  ]) {
    const b = { originals: [row] };
    expect(() => batches([a, b])).toThrow("Conflicting recent records");
    expect(() => batches([b, a])).toThrow("Conflicting recent records");
  }
});

it("binds each search by local label and rejects the entire batch for any malformed entry", () => {
  const rows = [entry(1), entry(2)];
  const a = { entry: "1", subject: " raft ", condition: "raft" };
  const b = { entry: "2", subject: "", condition: "" };
  expect(parseBatch(rows, { searches: [b, a] })).toEqual(
    new Map([
      [rows[0].id, ["raft"]],
      [rows[1].id, []],
    ]),
  );
  for (const searches of [
    null,
    [a],
    [a, a],
    [a, b, b],
    [a, {}],
    [a, { ...b, extra: "guess" }],
    [a, { ...b, subject: "x".repeat(161) }],
    [a, { ...b, condition: "split\nterm" }],
    ...["0", "3", "7", "02", "2 ", 2, rows[1].id].map((entry) => [a, { ...b, entry }]),
  ])
    expect(parseBatch(rows, { searches })).toBeUndefined();
  expect(parseBatch(rows, { searches: [a, b], answer: "guess" })).toBeUndefined();
});

it("copies normalized whole words only from the selected record and drops empty or duplicate phrases", () => {
  const row = { ...entry(0), title: "Café ３", body: "tandem bells" };
  expect(copyTerms(row, ["cafe\u0301 unavailable 3", "bell borrowed BELLS TAndem"])).toEqual([
    "café 3",
    "bells tandem",
  ]);
  expect(copyTerms(row, ["CAFÉ", "other Café"])).toEqual(["café"]);
  expect(copyTerms(row, ["borrowed bell", "bells ".repeat(27)])).toEqual([]);
});

it("bounds keyword searches and prefers locally repeated and uncommon words over shared ones", () => {
  const rows = [
    { ...entry(0), body: "book valve tent axle tarp dry brass brass" },
    { ...entry(1), body: "book solo" },
    { ...entry(2), title: "  ", body: "a !" },
    { ...entry(3), title: "x".repeat(170), body: "z".repeat(180) },
  ];
  expect(keywords(rows)).toEqual(
    new Map([
      [rows[0].id, ["Raft 0", "brass valve tent axle tarp"]],
      [rows[1].id, ["Raft 1", "solo book"]],
      [rows[2].id, []],
      [rows[3].id, ["x".repeat(160), "z".repeat(160)]],
    ]),
  );
});

it("charges once per completed preparation batch, including unusable responses", async () => {
  const originals = Array.from({ length: 13 }, (_, i) => entry(i));
  const units = batches([{ originals }, { originals }]);
  replay.mockImplementationOnce((_, plan, packets, schema, record) => {
    expect(plan.units).toEqual(units.map((u) => digest(u)));
    expect(new Set(packets.map((p) => p.dir)).size).toBe(3);
    for (const [i, { arm, unit }] of packets.entries()) {
      expect(schema(arm)).toEqual(aheadSchema);
      const searches = unit.rows.map((r, j) => ({
        entry: String(j + 1),
        subject: r.title,
        condition: "",
      }));
      const usage = { inputTokens: 13, cachedTokens: 8, outputTokens: 5 };
      if (i === 0) record(arm, unit, { searches }, usage);
      if (i === 1) record(arm, unit, { searches: searches.slice(1) }, usage);
      if (i === 2) record(arm, unit, undefined);
    }
    return { assigned: 3, completed: 2 };
  });
  expect(await prepare({ mode: "report", bank: "practice", root: "/fictional" }, units)).toEqual({
    receipt: { assigned: 3, completed: 2 },
    proposed: new Map(units[0].rows.map((r) => [r.id, [r.title]])),
    tokens: { input: 42, cached: 16, output: 10 },
  });
});
