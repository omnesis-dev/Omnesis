// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** The public origin, for canonical, alternate and sitemap URLs. */
export const SITE_ORIGIN = "https://omnesis.dev";

/**
 * The languages the site is translated into: `dir` is the URL prefix and the
 * catalog file name, `tag` the BCP 47 value of `lang` and `hreflang`.
 */
export const LANGUAGES = [
  { dir: "de", tag: "de", name: "Deutsch" },
  { dir: "es", tag: "es", name: "Español" },
  { dir: "fr", tag: "fr", name: "Français" },
  { dir: "it", tag: "it", name: "Italiano" },
  { dir: "ja", tag: "ja", name: "日本語" },
  { dir: "ko", tag: "ko", name: "한국어" },
  { dir: "pt", tag: "pt-BR", name: "Português (Brasil)" },
  { dir: "ru", tag: "ru", name: "Русский" },
  { dir: "zh", tag: "zh-Hans", name: "简体中文" },
];

export const ENGLISH = { dir: "en", tag: "en", name: "English" };

/** Docs pages that are not translated. */
export const UNTRANSLATED_DOCS = ["experimental.html"];
