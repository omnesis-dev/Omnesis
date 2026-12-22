// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  DEFAULT_LOCALE,
  interpolate,
  negotiateLocale,
  pluralForm,
  type SupportedLocale,
} from "@omnesis/core/i18n";
import { en, type ExtensionCatalog, type ExtensionI18nKey } from "./en.js";
import { de } from "./de.js";
import { es } from "./es.js";
import { fr } from "./fr.js";
import { it } from "./it.js";
import { ja } from "./ja.js";
import { ko } from "./ko.js";
import { pt } from "./pt.js";
import { ru } from "./ru.js";
import { zh } from "./zh.js";

export type { ExtensionI18nKey } from "./en.js";

const CATALOGS: Record<SupportedLocale, ExtensionCatalog> = {
  en,
  de,
  es,
  fr,
  it,
  ja,
  ko,
  pt,
  ru,
  zh,
};

export function resolveExtensionLocale(): SupportedLocale {
  const globalOverride = (globalThis as { __OMNESIS_EXTENSION_LOCALE__?: string })
    .__OMNESIS_EXTENSION_LOCALE__;
  const runtimeApi =
    (
      globalThis as {
        browser?: { i18n?: { getUILanguage?: () => string } };
        chrome?: { i18n?: { getUILanguage?: () => string } };
      }
    ).browser ?? (globalThis as { chrome?: { i18n?: { getUILanguage?: () => string } } }).chrome;
  const uiLanguage = runtimeApi?.i18n?.getUILanguage?.();
  const nav = globalThis.navigator as
    { languages?: readonly string[]; language?: string } | undefined;
  return negotiateLocale([
    globalOverride,
    uiLanguage,
    ...(nav?.languages ?? []),
    nav?.language,
    DEFAULT_LOCALE,
  ]);
}

export function et(
  key: ExtensionI18nKey,
  params?: Readonly<Record<string, unknown>>,
  locale: SupportedLocale = resolveExtensionLocale(),
): string {
  const entry = CATALOGS[locale]?.[key] ?? en[key];
  const template =
    typeof entry === "string"
      ? entry
      : pluralForm(locale, typeof params?.count === "number" ? params.count : 0, entry);
  return params ? interpolate(template, params) : template;
}

export function applyDocumentTranslations(
  doc: Document,
  locale: SupportedLocale = resolveExtensionLocale(),
): void {
  if (doc.documentElement) {
    doc.documentElement.lang = locale;
  }
  for (const el of doc.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n") as ExtensionI18nKey | null;
    if (key && key in en) el.textContent = et(key, undefined, locale);
  }
  for (const el of doc.querySelectorAll("[data-i18n-attr]")) {
    const spec = el.getAttribute("data-i18n-attr");
    if (!spec) continue;
    for (const pair of spec.split(",")) {
      const [attr, key] = pair.split(":");
      if (attr && key && key in en) {
        el.setAttribute(attr.trim(), et(key.trim() as ExtensionI18nKey, undefined, locale));
      }
    }
  }
}
