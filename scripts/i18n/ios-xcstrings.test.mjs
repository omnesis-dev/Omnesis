// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const xcstringsPath = resolve(
  import.meta.dirname,
  "..",
  "..",
  "ios",
  "Resources",
  "Localizable.xcstrings",
);
const PLACEHOLDER_RE = /%(?:\d+\$)?[-+# 0,(]*(?:\d+)?(?:\.\d+)?(?:ll)?[@dDuUxXoOfeEgGcCsSp]/g;

function placeholders(text) {
  return [...text.matchAll(PLACEHOLDER_RE)].map((m) => m[0]).sort();
}

describe("iOS Localizable.xcstrings", () => {
  it("has valid schema and complete Italian translations with matching placeholders", () => {
    const catalog = JSON.parse(readFileSync(xcstringsPath, "utf8"));
    expect(catalog.sourceLanguage).toBe("en");
    expect(catalog.version).toBe("1.0");
    const entries = Object.entries(catalog.strings);
    expect(entries.length).toBeGreaterThan(0);

    for (const [key, entry] of entries) {
      const itUnit = entry.localizations?.it?.stringUnit;
      expect(itUnit, `missing it localization for "${key}"`).toBeDefined();
      expect(itUnit.state).toBe("translated");
      expect(itUnit.value.trim().length, `empty it translation for "${key}"`).toBeGreaterThan(0);
      expect(placeholders(itUnit.value)).toEqual(placeholders(key));
    }
  });
});
