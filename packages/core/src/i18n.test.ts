// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { validateConfig } from "@omnesis/config";
import {
  LOCALE_SETTINGS,
  SUPPORTED_LOCALES,
  interpolate,
  localeFromEnvironment,
  negotiateLocale,
  parseAcceptLanguage,
  pluralForm,
} from "./i18n.js";

describe("negotiateLocale", () => {
  test.each([
    [["it-IT", "en"], "it"],
    [["it_CH.UTF-8"], "it"],
    [["nl-NL", "it"], "it"],
    [["nl-NL", "sv"], "en"],
    [["pt-PT"], "pt"],
    [["zh-CN"], "zh"],
    [["EN-gb"], "en"],
    [[], "en"],
    [[null, undefined, "", "C", "POSIX"], "en"],
  ] as const)("%j → %s", (preferred, expected) => {
    expect(negotiateLocale(preferred)).toBe(expected);
  });
});

describe("parseAcceptLanguage", () => {
  test("orders by weight, keeps header order on ties, drops q=0 and *", () => {
    expect(parseAcceptLanguage("fr;q=0.5, it-IT, en;q=0.8, de;q=0, *;q=0.1")).toEqual([
      "it-IT",
      "en",
      "fr",
    ]);
  });

  test("an absent header lists nothing", () => {
    expect(parseAcceptLanguage(undefined)).toEqual([]);
    expect(parseAcceptLanguage("")).toEqual([]);
  });

  test("feeds negotiateLocale", () => {
    expect(negotiateLocale(parseAcceptLanguage("nl-NL,it;q=0.9,en;q=0.8"))).toBe("it");
  });
});

describe("localeFromEnvironment", () => {
  test("an explicit choice wins over the environment", () => {
    expect(localeFromEnvironment({ LANG: "en_US.UTF-8" }, { explicit: "it" })).toBe("it");
  });

  test("OMNESIS_LANG, then LC_ALL, LC_MESSAGES and LANG", () => {
    expect(localeFromEnvironment({ OMNESIS_LANG: "it", LANG: "en_US.UTF-8" })).toBe("it");
    expect(localeFromEnvironment({ LC_ALL: "it_IT.UTF-8", LANG: "en_US.UTF-8" })).toBe("it");
    expect(localeFromEnvironment({ LC_MESSAGES: "it_IT", LANG: "en_US" })).toBe("it");
    expect(localeFromEnvironment({ LANG: "it_IT.UTF-8" })).toBe("it");
  });

  test("an unsupported or C locale falls through to the gateway setting", () => {
    expect(localeFromEnvironment({ LANG: "C.UTF-8" }, { gatewaySetting: "it" })).toBe("it");
    expect(localeFromEnvironment({ LANG: "nl_NL" }, { gatewaySetting: "auto" })).toBe("en");
    expect(localeFromEnvironment({})).toBe("en");
  });
});

describe("pluralForm", () => {
  const forms = { one: "{count} note", other: "{count} notes" };

  test("follows the language's plural rules", () => {
    expect(pluralForm("en", 1, forms)).toBe("{count} note");
    expect(pluralForm("en", 0, forms)).toBe("{count} notes");
    expect(pluralForm("it", 1, { one: "nota", other: "note" })).toBe("nota");
    expect(pluralForm("it", 2, { one: "nota", other: "note" })).toBe("note");
  });

  test("a missing form falls back to other", () => {
    expect(pluralForm("en", 1, { other: "items" })).toBe("items");
  });
});

describe("interpolate", () => {
  test("fills known placeholders and leaves unknown ones", () => {
    expect(interpolate("{count} of {total} — {missing}", { count: 3, total: 7 })).toBe(
      "3 of 7 — {missing}",
    );
  });
});

describe("the locale config key", () => {
  test.each(LOCALE_SETTINGS)("accepts %s", (locale) => {
    const result = validateConfig({ locale });
    expect(result.ok).toBe(true);
  });

  test.each(["nl", "it-IT", "", 1])("refuses %j", (locale) => {
    expect(validateConfig({ locale }).ok).toBe(false);
  });

  test("auto is the only setting that is not a supported language", () => {
    expect(
      LOCALE_SETTINGS.filter((s) => !(SUPPORTED_LOCALES as readonly string[]).includes(s)),
    ).toEqual(["auto"]);
  });
});
