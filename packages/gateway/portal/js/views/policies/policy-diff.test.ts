// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";

// @ts-expect-error — portal modules are intentionally plain JavaScript.
import { wordDiff, compactPolicyDiff, policyDiff, policyDiffPage } from "./policy-diff.js";

describe("privacy policy diff", () => {
  test("keeps line numbers while marking added and removed lines", () => {
    const rows = policyDiff("first\nold\nlast", "first\nnew\nlast");
    expect(rows).toMatchObject([
      { kind: "same", oldLine: 1, newLine: 1, text: "first" },
      { kind: "remove", oldLine: 2, newLine: null, text: "old" },
      { kind: "add", oldLine: null, newLine: 2, text: "new" },
      { kind: "same", oldLine: 3, newLine: 3, text: "last" },
    ]);
  });

  test("marks the words that changed inside a replaced line", () => {
    const changes = wordDiff("exact detail", "summary detail");
    expect(changes.some((part: { kind: string }) => part.kind === "remove")).toBe(true);
    expect(changes.some((part: { kind: string }) => part.kind === "add")).toBe(true);
    expect(changes.filter((part: { kind: string }) => part.kind !== "add").map((part: { value: string }) => part.value).join(""))
      .toBe("exact detail");
    expect(changes.filter((part: { kind: string }) => part.kind !== "remove").map((part: { value: string }) => part.value).join(""))
      .toBe("summary detail");
  });

  test("never marks single letters of two different words", () => {
    const changes = wordDiff("Approval required: health, home.", "Allowed when asked: wealth, home.");
    const values = (kind: string) =>
      changes.filter((part: { kind: string }) => part.kind === kind).map((part: { value: string }) => part.value);
    expect(values("same")).toEqual([" ", ": ", ", home."]);
    expect(new Set(values("remove"))).toEqual(new Set(["Approval", "required", "health"]));
    expect(wordDiff("don’t share it", "do share it")).toEqual([
      { kind: "remove", value: "don’t" },
      { kind: "add", value: "do" },
      { kind: "same", value: " share it" },
    ]);
  });

  test("compares words in a browser without Intl.Segmenter", () => {
    vi.stubGlobal("Intl", { ...Intl, Segmenter: undefined });
    try {
      expect(wordDiff("don’t share the city 🙂", "do share the country 🙂")).toEqual([
        { kind: "remove", value: "don’t" },
        { kind: "add", value: "do" },
        { kind: "same", value: " share the " },
        { kind: "remove", value: "city" },
        { kind: "add", value: "country" },
        { kind: "same", value: " 🙂" },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("falls back safely for large dissimilar documents", () => {
    const before = Array.from({ length: 1_000 }, (_, index) => `before ${index}`).join("\n");
    const after = Array.from({ length: 1_000 }, (_, index) => `after ${index}`).join("\n");
    const rows = policyDiff(before, after);
    expect(rows.filter((row: { kind: string }) => row.kind === "remove")).toHaveLength(1_000);
    expect(rows.filter((row: { kind: string }) => row.kind === "add")).toHaveLength(1_000);
  });

  test("paginates a 64k diff without hiding changed rows", () => {
    const before = Array.from({ length: 16_000 }, (_, index) => `before ${index}`).join("\n").slice(0, 64_000);
    const after = Array.from({ length: 16_000 }, (_, index) => `after ${index}`).join("\n").slice(0, 64_000);
    const compact = compactPolicyDiff(before, after);
    const pages = Array.from(
      { length: policyDiffPage(before, after).totalPages },
      (_, page) => policyDiffPage(before, after, page).rows,
    ).flat();
    expect(pages).toEqual(compact);
    expect(pages.filter((row: { kind: string }) => row.kind === "add")).toHaveLength(
      policyDiff(before, after).filter((row: { kind: string }) => row.kind === "add").length,
    );

    const spans = wordDiff("a".repeat(32_000), "b".repeat(32_000));
    expect(spans).toHaveLength(2);
  });

  test("preserves Unicode characters in the bounded fallback", () => {
    const before = `${"🙂".repeat(250)}old${"🚀".repeat(250)}`;
    const after = `${"🙂".repeat(250)}new${"🚀".repeat(250)}`;
    const changes = wordDiff(before, after);
    expect(changes.filter((part: { kind: string }) => part.kind !== "add").map((part: { value: string }) => part.value).join(""))
      .toBe(before);
    expect(changes.filter((part: { kind: string }) => part.kind !== "remove").map((part: { value: string }) => part.value).join(""))
      .toBe(after);
  });
});
