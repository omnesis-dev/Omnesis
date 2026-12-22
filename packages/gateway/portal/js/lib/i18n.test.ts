// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The portal's interface language: every catalog carries exactly the source
 * catalog's keys with the same placeholders, the negotiation rules are the
 * ones `@omnesis/core/i18n` applies, and `t()` falls back the way the
 * catalogs' comments promise.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  SUPPORTED_LOCALES as CORE_LOCALES,
  negotiateLocale as coreNegotiate,
} from "@omnesis/core/i18n";
// @ts-expect-error — portal JS module, untyped by design.
import * as i18n from "./i18n.js";
// @ts-expect-error — portal JS module, untyped by design.
import { en } from "../i18n/en.js";
// @ts-expect-error — portal JS module, untyped by design.
import { formatElapsed, formatNumber } from "./locale-format.js";
// @ts-expect-error — portal JS module, untyped by design.
import { relativeTime } from "./device-grouping.js";
// @ts-expect-error — portal JS module, untyped by design.
import { clearOmnesisStorage } from "./storage.js";

type Entry = string | Record<string, string>;
type Catalog = Record<string, Entry>;

const catalogs: Record<string, Catalog> = Object.fromEntries(
  await Promise.all(
    (CORE_LOCALES as readonly string[]).map(async (locale) => [
      locale,
      locale === "en" ? en : (await import(`../i18n/${locale}.js`))[locale],
    ]),
  ),
);

const placeholders = (entry: Entry): string[] => {
  const texts = typeof entry === "string" ? [entry] : Object.values(entry);
  return [...new Set(texts.flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1])))].sort();
};

afterEach(async () => {
  await i18n.__setLocaleForTest("en");
});

describe("catalogs", () => {
  test("the portal ships a catalog for every language core supports", () => {
    expect(i18n.SUPPORTED_LOCALES).toEqual([...CORE_LOCALES]);
    expect(Object.keys(catalogs).sort()).toEqual([...CORE_LOCALES].sort());
  });

  test.each(Object.keys(catalogs).filter((l) => l !== "en"))(
    "%s has exactly the English keys with the same placeholders and shapes",
    (locale) => {
      const catalog = catalogs[locale]!;
      expect(Object.keys(catalog).sort()).toEqual(Object.keys(en).sort());
      for (const [key, source] of Object.entries(en as Catalog)) {
        const translated = catalog[key]!;
        expect({ key, kind: typeof translated }).toEqual({ key, kind: typeof source });
        expect({ key, placeholders: placeholders(translated) }).toEqual({
          key,
          placeholders: placeholders(source),
        });
        if (typeof translated === "object") expect(translated).toHaveProperty("other");
      }
    },
  );

  test("no entry is empty", () => {
    for (const [locale, catalog] of Object.entries(catalogs)) {
      for (const [key, entry] of Object.entries(catalog)) {
        const texts = typeof entry === "string" ? [entry] : Object.values(entry);
        for (const text of texts) expect({ locale, key, empty: text.trim() === "" }).toEqual({ locale, key, empty: false });
      }
    }
  });
});

describe("negotiation", () => {
  test.each([
    [["it-IT", "en"]],
    [["it_CH.UTF-8"]],
    [["fr-FR", "it"]],
    [["fr-FR", "de"]],
    [["EN-gb"]],
    [[]],
    [["", "C"]],
  ])("%j resolves as core resolves it", (preferred) => {
    expect(i18n.negotiateLocale(preferred)).toBe(coreNegotiate(preferred));
  });

  test("a browser choice beats the owner's setting, which beats the browser's languages", () => {
    expect(i18n.resolveLocale({ preference: "en", gatewaySetting: "it", languages: ["it"] })).toBe("en");
    expect(i18n.resolveLocale({ preference: null, gatewaySetting: "it", languages: ["en-US"] })).toBe("it");
    expect(i18n.resolveLocale({ preference: "auto", gatewaySetting: "auto", languages: ["it-IT"] })).toBe("it");
    expect(i18n.resolveLocale({ preference: "nl", gatewaySetting: null, languages: ["sv"] })).toBe("en");
  });
});

describe("t", () => {
  test("translates, interpolates and picks plural forms in the active language", async () => {
    await i18n.__setLocaleForTest("it");
    expect(i18n.t("settings.language")).toBe("Lingua");
    expect(i18n.t("time.justNow")).toBe("adesso");
  });

  test("a key no catalog has renders as itself", () => {
    expect(i18n.t("no.such.key")).toBe("no.such.key");
  });

  test("tRich preserves non-string placeholder values", () => {
    const marker = { node: "code" };
    expect(i18n.tRich("no.such.key", { a: marker })).toEqual(["no.such.key"]);
    expect(i18n.tRich("settings.language")).toEqual(["Language"]);
  });

  test("names each language in its own language", () => {
    expect(i18n.localeName("en")).toBe("English");
    expect(i18n.localeName("it")).toBe("Italiano");
  });
});

describe("formatting follows the active language", () => {
  test("English keeps the compact forms the portal always showed", () => {
    expect(formatElapsed(10_000)).toBe("just now");
    expect(formatElapsed(5 * 60_000)).toBe("5m ago");
    expect(formatElapsed(3 * 3_600_000)).toBe("3h ago");
    expect(formatElapsed(2 * 86_400_000)).toBe("2d ago");
    expect(formatNumber(146246)).toBe("146,246");
  });

  test("Italian", async () => {
    await i18n.__setLocaleForTest("it");
    expect(formatElapsed(10_000)).toBe("adesso");
    expect(formatElapsed(5 * 60_000)).toBe("5 min fa");
    expect(formatElapsed(2 * 86_400_000)).toBe("2 gg fa");
    expect(formatNumber(146246)).toBe("146.246");
    expect(relativeTime(null)).toBe("mai");
  });
});

describe("the language choice is this browser's", () => {
  function memoryStorage() {
    const map = new Map<string, string>();
    return {
      get length() { return map.size; },
      key: (i: number) => [...map.keys()][i] ?? null,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, String(v)); },
      removeItem: (k: string) => { map.delete(k); },
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("signing out keeps the chosen language and the owner's default", () => {
    const local = memoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", memoryStorage());
    local.setItem(i18n.LOCALE_KEY, "it");
    local.setItem(i18n.GATEWAY_LOCALE_KEY, "it");
    local.setItem("omnesis.sql.history", "[]");

    clearOmnesisStorage();

    expect(local.getItem(i18n.LOCALE_KEY)).toBe("it");
    expect(local.getItem(i18n.GATEWAY_LOCALE_KEY)).toBe("it");
    expect(local.getItem("omnesis.sql.history")).toBeNull();
  });

  test("the owner's default applies until this browser chooses, and a choice wins", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("navigator", { languages: ["en-US"] });
    await i18n.__setLocaleForTest("en");

    expect(await i18n.applyGatewayLocale("it")).toBe("it");
    expect(i18n.getLocalePreference()).toBe("auto");

    expect(await i18n.setLocalePreference("en")).toBe("en");
    expect(await i18n.applyGatewayLocale("it")).toBe("en");

    expect(await i18n.setLocalePreference("auto")).toBe("it");
    expect(await i18n.applyGatewayLocale("auto")).toBe("en");
  });
});
