// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { serializeToolResultForModel } from "@omnesis/agent";
import { fitWikiInventory } from "./wiki-inventory.js";

const pages = Array.from({ length: 30 }, (_, i) => ({
  id: "p-" + i,
  title: "Workshop library " + i,
}));
const items = Array.from({ length: 30 }, (_, i) => ({
  id: "c-" + i,
  scope: "The design of a shared workspace. ".repeat(8),
  createdAt: Date.UTC(2026, 5, 4),
}));
const timeZone = "Europe/Rome";
function size(data: object) {
  return serializeToolResultForModel(
    { kind: "structured", resultType: "knowledge_list", data },
    { timeZone },
  ).length;
}
it("fits both first pages including local dates and continues from the last row shown", () => {
  const input = { items, nextCursor: "last-filtered" };
  const first = fitWikiInventory(pages, input, 30, 12000, timeZone);
  expect(first.pages.length).toBeGreaterThan(0);
  expect(first.pages.length).toBeLessThan(30);
  expect(size(first)).toBeLessThanOrEqual(12000);
  expect(first.pages).toEqual(pages.slice(0, first.pages.length));
  expect(first.candidates.items).toEqual(items.slice(0, first.pages.length));
  expect(first.nextPage).toBe(first.pages.at(-1)?.id);
  expect(first.candidates.nextCursor).toBe(first.candidates.items.at(-1)?.id);
  expect(fitWikiInventory(pages, input, 30, size(first), timeZone)).toEqual(first);
  expect(fitWikiInventory(pages, input, 30, size(first) - 1, timeZone).pages.length).toBeLessThan(
    first.pages.length,
  );
  expect(fitWikiInventory(pages, input, 30, 64000, timeZone)).toEqual({
    pages,
    nextPage: "p-29",
    candidates: input,
  });
  expect(input.items).toHaveLength(30);
});

it("retains the raw continuation after filtering even when no candidate survived", () => {
  const hidden = { items: [], nextCursor: "last-filtered" };
  const first = fitWikiInventory(pages, hidden, 31, 235, timeZone);
  expect(first.pages.length).toBeGreaterThan(0);
  expect(first.pages.length).toBeLessThan(30);
  expect(first.candidates).toEqual(hidden);
  const short = fitWikiInventory(
    pages.slice(0, 1),
    { items, nextCursor: null },
    31,
    1024,
    timeZone,
  );
  expect(short.nextPage).toBeNull();
  expect(short.candidates.nextCursor).toBe(short.candidates.items.at(-1)?.id);
  expect(fitWikiInventory([], hidden, 30, 235, timeZone)).toEqual({
    pages: [],
    nextPage: null,
    candidates: hidden,
  });
  expect(() => fitWikiInventory(pages, { items, nextCursor: null }, 30, 234, timeZone)).toThrow(
    "separately",
  );
});
