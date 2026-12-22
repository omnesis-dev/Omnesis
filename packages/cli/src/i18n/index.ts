// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  DEFAULT_LOCALE,
  interpolate,
  localeFromEnvironment,
  pluralForm,
  type LocaleSetting,
  type SupportedLocale,
} from "@omnesis/core/i18n";
import { en, type CliCatalog, type CliI18nKey } from "./en.js";
import { de } from "./de.js";
import { es } from "./es.js";
import { fr } from "./fr.js";
import { it } from "./it.js";
import { ja } from "./ja.js";
import { ko } from "./ko.js";
import { pt } from "./pt.js";
import { ru } from "./ru.js";
import { zh } from "./zh.js";

export type { CliI18nKey } from "./en.js";

const CATALOGS: Record<SupportedLocale, CliCatalog> = { en, de, es, fr, it, ja, ko, pt, ru, zh };

function explicitFlag(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--lang" && i + 1 < argv.length) return argv[i + 1];
    if (arg?.startsWith("--lang=")) return arg.slice("--lang=".length);
  }
  return undefined;
}

export function resolveCliLocale(gatewaySetting?: LocaleSetting | null): SupportedLocale {
  const explicit = explicitFlag(process.argv);
  if (process.env.VITEST && !explicit && !process.env.OMNESIS_LANG) {
    return DEFAULT_LOCALE;
  }
  return localeFromEnvironment(process.env, { explicit, gatewaySetting });
}

export function ct(
  key: CliI18nKey,
  params?: Readonly<Record<string, unknown>>,
  locale: SupportedLocale = resolveCliLocale(),
): string {
  const entry = CATALOGS[locale]?.[key] ?? en[key];
  const template =
    typeof entry === "string"
      ? entry
      : pluralForm(locale, typeof params?.count === "number" ? params.count : 0, entry);
  return params ? interpolate(template, params) : template;
}
