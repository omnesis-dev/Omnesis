// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  chunks,
  liveCopies,
  matchedFive,
  fullSentences,
  copied,
  selected,
  measureProof,
  numberPassages,
} from "../../../brain-life/sections/passage-numbers.mjs";

const left = "The workshop uses a spruce pattern.";
const right = "The second visit switches to birch.";
const other = "The joints use maple dowels.";
const records = [
  { id: "a", body: left + "  " + right },
  { id: "b", body: other },
];
const batch = (rows = records) =>
  JSON.stringify({
    kind: "document.batch",
    marker: "keep",
    items: rows.map(({ id, body }) => ({
      kind: "document",
      ref: { documentId: id },
      document: { id, title: "Do not cite this title.", content: body },
    })),
  });

it("keeps punctuation, whitespace, fragments and every word across recursive splits", () => {
  const clause = "wood ".repeat(12) + "laminations, ";
  const long = clause + "grain ".repeat(17);
  expect(chunks(long)[0]).toBe(clause);
  for (const body of [
    "",
    " ",
    left + "\r\nOK.\t " + right,
    "𐐀 Érable. 茶会。あすの午後。",
    long,
    " wood ".repeat(303),
  ]) {
    const values = chunks(body);
    expect(values.join("")).toBe(body);
    for (const part of values) expect(part.match(/\S+/gu)?.length ?? 0).toBeLessThanOrEqual(25);
  }
  expect(chunks("Yes. " + right)).toEqual(["Yes. " + right]);
});

it("numbers the delivered bodies only and resolves every position within the originating batch", () => {
  const { input, resolve, sample } = numberPassages(batch());
  const reconstructed = JSON.parse(input);
  for (const { document } of reconstructed.items)
    document.content = document.content.map(([, part]) => part).join("");
  expect(JSON.stringify(reconstructed)).toBe(batch());
  expect(resolve([2, 1, 3])).toEqual([
    { documentId: "a", quote: right },
    { documentId: "a", quote: left },
    { documentId: "b", quote: other },
  ]);
  expect(sample(["b", "a", "a"])).toEqual([3, 1, 2]);
  expect(() => sample(["absent"])).toThrow("No usable passage");
  expect(numberPassages(batch([records[1]])).resolve([1])).toEqual(resolve([3]));
  expect(resolve([])).toEqual([]);
  for (const bad of [[0], [1, 4], [2, -1], [3, 3], [1.5], [NaN]])
    expect(resolve(bad)).toBeUndefined();
  expect(() => numberPassages(batch([records[0], records[0]]))).toThrow("Ambiguous");
  expect(() => numberPassages(batch().replace('"documentId":"a"', '"documentId":"b"'))).toThrow(
    "Ambiguous",
  );
  expect(() => numberPassages(batch([]))).toThrow();
});

it("requires receipts and distinct verbatim passages from precisely the needed originals", () => {
  const { resolve } = numberPassages(batch());
  const grade = (c, recorded = true, answer = "answer", ids = ["a", "b"], read = records) =>
    measureProof(ids, read, answer, c, recorded);
  const all = resolve([1, 2, 3]);
  expect(grade(all).grounded).toBe(true);
  expect(grade(all, false).grounded).toBe(false);
  expect(grade(all, true, " ").grounded).toBe(false);
  expect(grade(all, true, "answer", ["b"]).grounded).toBe(false);
  expect(grade(resolve([1, 2])).grounded).toBe(false);
  expect(grade([...all, ...all])).toMatchObject({ distinct: false, grounded: false });
  expect(grade([], false, "", [])).toMatchObject({ abstained: true, grounded: false });
  expect(grade(undefined, false, "", [])).toMatchObject({ abstained: false, invalidQuote: true });
  for (const quote of ["The joints", "Do not cite this title.", left, other.toLowerCase()]) {
    expect(grade([all[0], { documentId: "b", quote }])).toMatchObject({
      invalidQuote: true,
      grounded: false,
    });
  }
  const body = "maple ".repeat(26).trim();
  expect(
    grade([{ documentId: "a", quote: body }], true, "answer", ["a"], [{ id: "a", body }]),
  ).toMatchObject({ short: false, grounded: false });
  const finalAnswer = "Answer";
  expect(copied.safeParse({ annotations: Array(9).fill(all[0]), finalAnswer }).success).toBe(false);
  expect(
    selected.safeParse({ passages: Array.from({ length: 9 }, (_, i) => i + 1), finalAnswer })
      .success,
  ).toBe(false);
  expect(selected.safeParse({ passages: ["2"], finalAnswer }).success).toBe(false);
});

it("changes one position only and never numbers the withdrawn original", () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({
    id: String(i + 1),
    body: "Line " + (i + 1) + " has a different value.",
  }));
  const text = batch(rows);
  const pair = (i, withheld) => matchedFive(text, ["3", "1"], i, withheld);
  expect(pair(0, false).ids).toEqual(["1", "3", "4", "5", "6"]);
  expect(pair(0, true).ids).toEqual(["2", "3", "4", "5", "6"]);
  const missing = pair(1, true);
  expect(missing.ids).toEqual(["1", "2", "4", "5", "6"]);
  expect(missing.text).not.toContain(rows[2].body);
  const map = numberPassages(missing.text);
  expect(map.resolve([2])).toEqual([{ documentId: "2", quote: rows[1].body }]);
  expect(map.resolve([6])).toBeUndefined();
  expect(() => matchedFive(text, ["7"], 0, true)).toThrow();
  expect(() => matchedFive(batch(), ["a"], 0, true)).toThrow();
});

it("leaves ambiguous, overlapping, invalid and overlong sentence displays alone", () => {
  const show = (body, quotes) =>
    fullSentences(
      [{ id: "a", body }],
      quotes.map((quote) => ({ documentId: "a", quote })),
    ).map((c) => c.quote);
  const part = "uses a spruce pattern";
  expect(show(left + " " + right, [part])).toEqual([left]);
  expect(show(left + " " + left, [part])).toEqual([part]);
  const pair = ["The workshop uses", part];
  expect(show(left, pair)).toEqual(pair);
  const cross = "spruce pattern. The second";
  expect(show(left + " " + right, [cross])).toEqual([cross]);
  expect(show(left, ["a spruce", "spruce templates"])).toEqual(["a spruce", "spruce templates"]);
  expect(show("a ".repeat(22) + left, [part])).toEqual([part]);
  expect(show("grain".repeat(20) + " " + left, [part])).toEqual([part]);
  expect(fullSentences(records, [{ documentId: "b", quote: part }])).toEqual([
    { documentId: "b", quote: part },
  ]);
});

it("checks a key against its own numbered excerpt before giving any credit", () => {
  const { confirm } = numberPassages(batch());
  const good = [
    { n: 1, key: "spruce pattern" },
    { n: 3, key: "maple" },
  ];
  expect(confirm(good)).toEqual([
    { documentId: "a", quote: left },
    { documentId: "b", quote: other },
  ]);
  for (const bad of [
    { n: 2, key: "maple" },
    { n: 1, key: "spruce" },
    { n: 3, key: "   " },
    { n: 2, key: "The second visit switches to" },
    { n: 4, key: "maple" },
  ])
    expect(confirm([good[0], bad])).toBeUndefined();
  expect(confirm([])).toEqual([]);
});

it("requires whole words and never treats part of a quantity as a key", () => {
  const row = { id: "a", body: "From 12 pears, 18.2 kilos of purée, then 2 red apples." };
  const match = (key) => numberPassages(batch([row])).confirm([{ n: 1, key }]);
  for (const key of ["2 pears", "12 pea", "8.2", "18", "2 kilos", "urée", "ées", ","])
    expect(match(key)).toBeUndefined();
  for (const key of ["12 pears", "2", "purée", "18.2 kilos", "pears, 18.2", "apples."])
    expect(match(key)).toEqual([{ documentId: "a", quote: row.body }]);
});

it("requires a matching request and one real call for both arms of a live capture", () => {
  const digest = "a".repeat(64);
  const header = {
    bank: "numbers",
    renderedBytes: 12,
    id: "abc",
    kind: "detail",
    model: "reader",
    stamp: "b".repeat(64),
    digest,
  };
  const call = { digest, inputTokens: 12, cachedTokens: 0, outputTokens: 5, ms: 2.75 };
  const pair = (packed) => [
    { ...header, packed, started: 1 },
    {
      ...header,
      packed,
      packet: digest,
      response: { answer: "", citations: [] },
      recorded: false,
      calls: [call],
    },
  ];
  const [start, end] = pair(false);
  const both = [start, end, ...pair(true)];
  const read = (input) => liveCopies(input, "reader");
  expect([...read(both).keys()]).toEqual(["abc"]);
  expect([...read([...pair(true), start, end]).keys()]).toEqual(["abc"]);
  for (const rows of [
    [start, end],
    both.slice(1),
    both.slice(0, -1),
    [start, ...both],
    [...both, ...both],
    [end, start, ...pair(true)],
    both.map((r) => ({ ...r, model: "scripted" })),
    [start, end, ...pair(true).map((r) => ({ ...r, model: "scripted" }))],
    [start, end, ...pair(true).map((r) => ({ ...r, stamp: "d".repeat(64) }))],
    [start, end, pair(true)[0], { ...pair(true)[1], packet: "c".repeat(64) }],
    ...[
      { calls: [] },
      { calls: [call, call] },
      { calls: [{ ...call, digest: "d".repeat(64) }] },
      { renderedBytes: 13 },
      { stamp: "c".repeat(64) },
      { packed: true },
      { model: "scripted" },
    ].map((changes) => [start, { ...end, ...changes }, ...pair(true)]),
  ])
    expect(() => read(rows)).toThrow();
});
