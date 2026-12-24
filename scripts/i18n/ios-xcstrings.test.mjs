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
const PLACEHOLDER_RE = /%(?:(\d+)\$)?([-+# 0,(]*(?:\d+)?(?:\.\d+)?(?:ll)?[@dDuUxXoOfeEgGcCsSp])/g;

/**
 * The format each argument is printed with, as sorted "position:format" pairs.
 * An unnumbered placeholder takes the next argument, so "%@ of %@" and
 * "%2$@ / %1$@" read the same arguments: a translation numbers them when its
 * word order differs. "%%" prints a percent sign and takes none. Foundation
 * doesn't define mixing the two forms.
 */
function placeholders(text) {
  const found = [...text.replaceAll("%%", "").matchAll(PLACEHOLDER_RE)];
  const numbered = found.filter((m) => m[1] !== undefined).length;
  if (numbered !== 0 && numbered !== found.length) {
    throw new Error(`numbered and unnumbered placeholders mixed in "${text}"`);
  }
  return found.map((m, index) => `${m[1] ?? index + 1}:${m[2]}`).sort();
}

describe("iOS Localizable.xcstrings", () => {
  it("has valid schema and complete translations with matching placeholders", () => {
    const catalog = JSON.parse(readFileSync(xcstringsPath, "utf8"));
    expect(catalog.sourceLanguage).toBe("en");
    expect(catalog.version).toBe("1.0");
    const entries = Object.entries(catalog.strings);
    expect(entries.length).toBeGreaterThan(0);

    for (const [key, entry] of entries) {
      for (const locale of ["de", "es", "fr", "it", "ja", "ko", "pt-BR", "ru", "zh-Hans"]) {
        const unit = entry.localizations?.[locale]?.stringUnit;
        expect(unit, `missing ${locale} localization for "${key}"`).toBeDefined();
        expect(unit.state).toBe("translated");
        expect(
          unit.value.trim().length,
          `empty ${locale} translation for "${key}"`,
        ).toBeGreaterThan(0);
        expect(placeholders(unit.value), `${locale} placeholders for "${key}"`).toEqual(
          placeholders(key),
        );
      }
    }
  });

  it("matches placeholders by the argument they print", () => {
    expect(placeholders("%2$@ / %1$@")).toEqual(placeholders("%@ of %@"));
    expect(placeholders("%1$@ / %1$@")).not.toEqual(placeholders("%@ of %@"));
    expect(placeholders("%lld: %@")).not.toEqual(placeholders("%@: %lld"));
    expect(placeholders("%lld%% des")).toEqual(placeholders("%lld%% ready"));
    expect(() => placeholders("%1$@ / %@")).toThrow("mixed");
  });
});
