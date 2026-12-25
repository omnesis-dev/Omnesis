// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — exercises plain-JS portal helpers from vitest.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mergeStance, startsTicked } from "./merge-suggestion.js";

const cases = JSON.parse(
  readFileSync(new URL("../../../../../wire-fixtures/merge-suggestions.json", import.meta.url), "utf8"),
);

describe("a possible duplicate", () => {
  it.each(cases)("$name", ({ items, stances, startsTicked: ticked }) => {
    expect(items.map(mergeStance)).toEqual(stances);
    expect(startsTicked(items)).toBe(ticked);
  });
});
