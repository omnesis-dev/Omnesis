// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The interface languages Omnesis ships translations for. English is the
 * source language and the fallback for anything a translation lacks. A tag
 * is matched on its primary subtag, so `pt` is Brazilian Portuguese and `zh`
 * is Simplified Chinese.
 *
 * Dependency-free so the config schema, the gateway, the CLI and browser
 * bundles share one list. Adding a language means adding it here and a
 * catalog on each surface; the parity tests name what is missing.
 */
export const SUPPORTED_LOCALES = [
  "en",
  "de",
  "es",
  "fr",
  "it",
  "ja",
  "ko",
  "pt",
  "ru",
  "zh",
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/** The language used when nothing the user prefers is supported. */
export const DEFAULT_LOCALE: SupportedLocale = "en";

/** `auto` follows each client's own device language. */
export const LOCALE_SETTINGS = ["auto", ...SUPPORTED_LOCALES] as const;

export type LocaleSetting = (typeof LOCALE_SETTINGS)[number];
