// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { en } from "./en.js";
import { it } from "./it.js";
import { et } from "./index.js";

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;

function placeholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER_RE)].map((m) => m[1]!).sort();
}

describe("extension i18n catalogs", () => {
  test("it matches en keys, non-empty values, plural shapes, and placeholders", () => {
    const enKeys = Object.keys(en).sort();
    const itKeys = Object.keys(it).sort();
    expect(itKeys).toEqual(enKeys);

    for (const key of enKeys) {
      const k = key as keyof typeof en;
      const enVal = en[k];
      const itVal = it[k];
      if (typeof enVal === "string") {
        expect(typeof itVal, `type for ${key}`).toBe("string");
        expect((itVal as string).trim().length, `it.${key}`).toBeGreaterThan(0);
        expect(placeholders(itVal as string), `placeholders for ${key}`).toEqual(
          placeholders(enVal),
        );
      } else {
        expect(typeof itVal, `type for ${key}`).toBe("object");
        const itObj = itVal as { one?: string; other: string };
        expect(itObj.one?.trim().length, `it.${key}.one`).toBeGreaterThan(0);
        expect(itObj.other.trim().length, `it.${key}.other`).toBeGreaterThan(0);
        expect(placeholders(itObj.one ?? ""), `placeholders for ${key}.one`).toEqual(
          placeholders(enVal.one),
        );
        expect(placeholders(itObj.other), `placeholders for ${key}.other`).toEqual(
          placeholders(enVal.other),
        );
      }
    }
  });

  test("et translates singular/plural and interpolates", () => {
    expect(et("safari.queuedWaiting", { count: 1 }, "it")).toBe("1 pagina in attesa di invio.");
    expect(et("safari.queuedWaiting", { count: 3 }, "it")).toBe("3 pagine in attesa di invio.");
    expect(et("chrome.badge.queued", { count: 1 }, "it")).toBe("Omnesis — 1 caricamento in coda");
    expect(et("chrome.badge.queued", { count: 4 }, "it")).toBe("Omnesis — 4 caricamenti in coda");
  });
});
