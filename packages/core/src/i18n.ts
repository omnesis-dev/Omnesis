// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Interface-language negotiation shared by the gateway, the CLI and any
 * bundle that cannot load Node built-ins. The portal carries its own copy of
 * these rules in `portal/js/lib/i18n.js`, because it loads without a build
 * step; `i18n.test.ts` keeps the two in step.
 */

import {
  DEFAULT_LOCALE,
  LOCALE_SETTINGS,
  SUPPORTED_LOCALES,
  type LocaleSetting,
  type SupportedLocale,
} from "@omnesis/config/locale";

export {
  DEFAULT_LOCALE,
  LOCALE_SETTINGS,
  SUPPORTED_LOCALES,
  type LocaleSetting,
  type SupportedLocale,
};

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/**
 * The supported language that best matches a list of preferred language tags,
 * most preferred first. A tag matches on its primary language (`it-CH` →
 * `it`); `C`, `POSIX` and anything malformed are skipped. Falls back to
 * English.
 */
export function negotiateLocale(
  preferred: readonly (string | null | undefined)[],
): SupportedLocale {
  for (const tag of preferred) {
    if (typeof tag !== "string") continue;
    const primary = tag
      .trim()
      .split(/[-_.@]/, 1)[0]
      ?.toLowerCase();
    if (primary && isSupportedLocale(primary)) return primary;
  }
  return DEFAULT_LOCALE;
}

/**
 * The language tags an HTTP `Accept-Language` header lists, most preferred
 * first. Entries with `q=0` are refused; `*` is ignored.
 */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map((part, index) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      const weight = q === undefined ? 1 : Number(q.slice(2));
      return { tag: tag.trim(), weight: Number.isFinite(weight) ? weight : 0, index };
    })
    .filter((entry) => entry.tag !== "" && entry.tag !== "*" && entry.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .map((entry) => entry.tag);
}

/**
 * The language a process should speak from its environment: an explicit
 * choice first, then the POSIX locale variables in their precedence order
 * (`LC_ALL`, `LC_MESSAGES`, `LANG`), then the gateway's own setting.
 */
export function localeFromEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  options: { explicit?: string | null; gatewaySetting?: LocaleSetting | null } = {},
): SupportedLocale {
  const candidates: (string | undefined | null)[] = [
    options.explicit,
    env.OMNESIS_LANG,
    env.LC_ALL,
    env.LC_MESSAGES,
    env.LANG,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const primary = candidate.split(/[-_.@]/, 1)[0]?.toLowerCase();
    if (primary && isSupportedLocale(primary)) return primary;
  }
  const setting = options.gatewaySetting;
  return setting && setting !== "auto" ? setting : DEFAULT_LOCALE;
}

/** Plural forms a catalog entry may give; `other` is always required. */
export interface PluralForms {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

const pluralRules = new Map<string, Intl.PluralRules>();

/** The form of `forms` that `count` takes in `locale`, by CLDR plural rules. */
export function pluralForm(locale: string, count: number, forms: PluralForms): string {
  let rules = pluralRules.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRules.set(locale, rules);
  }
  return forms[rules.select(count)] ?? forms.other;
}

/** Replace `{name}` placeholders with `params[name]`; unknown names stay as written. */
export function interpolate(
  template: string,
  params: Readonly<Record<string, unknown>> = {},
): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
  );
}
