// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  DEFAULT_LOCALE,
  interpolate,
  negotiateLocale,
  parseAcceptLanguage,
  type LocaleSetting,
  type SupportedLocale,
} from "@omnesis/core/i18n";
import { en, type GatewayI18nKey } from "./en.js";
import { de } from "./de.js";
import { es } from "./es.js";
import { fr } from "./fr.js";
import { it } from "./it.js";
import { ja } from "./ja.js";
import { ko } from "./ko.js";
import { pt } from "./pt.js";
import { ru } from "./ru.js";
import { zh } from "./zh.js";

export { type GatewayI18nKey } from "./en.js";

const CATALOGS: Record<SupportedLocale, Record<GatewayI18nKey, string>> = {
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

/** Translate a gateway catalog key into `locale`, falling back to English. */
export function gt(
  locale: SupportedLocale,
  key: GatewayI18nKey,
  params?: Readonly<Record<string, unknown>>,
): string {
  const template = CATALOGS[locale]?.[key] ?? en[key];
  return params ? interpolate(template, params) : template;
}

/** Resolve the gateway's default language when no HTTP client header is present. */
export function resolveGatewayLocale(setting?: LocaleSetting | null): SupportedLocale {
  return setting && setting !== "auto" ? setting : DEFAULT_LOCALE;
}

/** Resolve the best language for an HTTP request from `Accept-Language` and gateway config. */
export function resolveRequestLocale(
  acceptLanguage: string | null | undefined,
  gatewaySetting?: LocaleSetting | null,
): SupportedLocale {
  const preferred = parseAcceptLanguage(acceptLanguage);
  if (gatewaySetting && gatewaySetting !== "auto") {
    return negotiateLocale([...preferred, gatewaySetting]);
  }
  return negotiateLocale(preferred);
}
