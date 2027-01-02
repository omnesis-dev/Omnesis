// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { JsonArraySplitter } from "./json-array.js";

function split(text: string, chunkSize: number, maxChars = 1000) {
  const elements: unknown[] = [];
  let oversized = 0;
  const splitter = new JsonArraySplitter(
    (json) => elements.push(JSON.parse(json)),
    maxChars,
    () => oversized++,
  );
  for (let at = 0; at < text.length; at += chunkSize) {
    splitter.write(text.slice(at, at + chunkSize));
  }
  return { elements, oversized, sawArray: splitter.arrayKeys.size > 0 };
}

const records = [
  { title: 'Searched for "brackets ] and } braces"', time: "2026-03-01T10:00:00Z" },
  { title: 'Back\\slash and \\" quote', nested: { list: [1, [2, { deep: "}" }]] } },
  { title: "Unicode — café ☕", subtitles: [{ name: "a" }, { name: "b" }] },
];

test("hands over each element of an array whatever the chunk boundaries", () => {
  const text = JSON.stringify(records, null, 2);
  for (const chunkSize of [1, 2, 7, 64, text.length]) {
    const result = split(text, chunkSize);
    expect(result.elements).toEqual(records);
    expect(result.sawArray).toBe(true);
    expect(result.oversized).toBe(0);
  }
});

test("an empty array is an array with nothing in it", () => {
  expect(split("  [ ]\n", 3)).toEqual({ elements: [], oversized: 0, sawArray: true });
});

test("a document with no array of records yields nothing and says so", () => {
  for (const text of [
    '"just text"',
    "42",
    JSON.stringify({ type: "none", nested: { a: [{ b: 1 }] } }),
  ]) {
    const result = split(text, 5);
    expect(result.elements).toEqual([]);
    expect(result.sawArray).toBe(false);
  }
});

test("the arrays under an object's members are read, each element with its member's name", () => {
  const text = JSON.stringify({
    type: "FeatureCollection",
    meta: { ignored: [{ not: "a record" }], note: "braces } and [ brackets" },
    features: [{ id: 1 }, { id: 2, nested: [{ deep: true }] }],
    "second list": [{ id: 3 }],
    empty: [],
  });
  for (const size of [1, 3, 7, 1000]) {
    const seen: Array<[unknown, string | null]> = [];
    const splitter = new JsonArraySplitter(
      (json, key) => seen.push([JSON.parse(json), key]),
      1000,
      () => {},
    );
    for (let i = 0; i < text.length; i += size) splitter.write(text.slice(i, i + size));
    expect(seen).toEqual([
      [{ id: 1 }, "features"],
      [{ id: 2, nested: [{ deep: true }] }, "features"],
      [{ id: 3 }, "second list"],
    ]);
    expect(splitter.arrayKeys.size).toBeGreaterThan(0);
  }
});

test("elements of a top-level array carry no member name", () => {
  const keys: Array<string | null> = [];
  const splitter = new JsonArraySplitter(
    (_json, key) => keys.push(key),
    1000,
    () => {},
  );
  splitter.write('[{"a":1}]');
  expect(keys).toEqual([null]);
});

test("scalars at the top of the array are passed over", () => {
  const result = split('["text with [brackets]", 12, null, {"kept": true}, true]', 4);
  expect(result.elements).toEqual([{ kept: true }]);
});

test("an element past the size bound is dropped and the next one still arrives", () => {
  const big = { title: "x".repeat(500) };
  const result = split(JSON.stringify([{ a: 1 }, big, { b: 2 }]), 16, 100);
  expect(result.elements).toEqual([{ a: 1 }, { b: 2 }]);
  expect(result.oversized).toBe(1);
});
