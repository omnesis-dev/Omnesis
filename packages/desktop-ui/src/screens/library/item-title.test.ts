// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { itemTitle } from "./item-title.js";

describe("an item's title in a list", () => {
  it("stays as it is while it fits, and says when there is none", () => {
    expect(itemTitle(" Boathouse rota ")).toBe("Boathouse rota");
    expect(itemTitle("a".repeat(160))).toBe("a".repeat(160));
    expect(itemTitle("  ")).toBe("Untitled");
    expect(itemTitle(null, "Untitled attachment")).toBe("Untitled attachment");
  });

  it("ends after a whole word when it is too long", () => {
    const title = itemTitle("The boathouse opens at nine. ".repeat(40));
    expect(title.length).toBeLessThanOrEqual(161);
    expect(title).toMatch(/ (The|boathouse|opens|at|nine\.)…$/u);
  });

  it("cuts one endless word, never through a character", () => {
    expect(itemTitle("a".repeat(600))).toBe(`${"a".repeat(160)}…`);
    expect(itemTitle("⛵🚣".repeat(200))).toBe(`${"⛵🚣".repeat(80)}…`);
  });
});
