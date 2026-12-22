// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Interface language for the portal. English is the source catalog and is
// always loaded; another language's catalog is loaded before the first render
// and again when the language changes. `t()` is synchronous: a key the active
// catalog lacks falls back to English, and a key English lacks renders as the
// key itself so a missing string is visible rather than blank.
//
// The language is the browser-local choice when there is one, else the
// gateway owner's setting from `/status`, else the browser's languages. The
// negotiation rules mirror `@omnesis/core/i18n`; `i18n.test.ts` holds them
// together. See docs/i18n.md for how to add a string.

import { en } from "../i18n/en.js";

export const SUPPORTED_LOCALES = ["en", "de", "es", "fr", "it", "ja", "ko", "pt", "ru", "zh"];
export const LOCALE_KEY = "omnesis.locale";
// The owner's setting as last read from /status, so the next load starts in
// that language instead of switching after the first poll.
export const GATEWAY_LOCALE_KEY = "omnesis.locale.gateway";
export const LOCALE_CHANGE_EVENT = "omnesis:localechange";

const loaders = {
  en: async () => en,
  de: async () => (await import("../i18n/de.js")).de,
  es: async () => (await import("../i18n/es.js")).es,
  fr: async () => (await import("../i18n/fr.js")).fr,
  it: async () => (await import("../i18n/it.js")).it,
  ja: async () => (await import("../i18n/ja.js")).ja,
  ko: async () => (await import("../i18n/ko.js")).ko,
  pt: async () => (await import("../i18n/pt.js")).pt,
  ru: async () => (await import("../i18n/ru.js")).ru,
  zh: async () => (await import("../i18n/zh.js")).zh,
};

let activeLocale = "en";
let activeCatalog = en;
// The owner's setting as this page knows it; undefined until first read, so a
// browser without storage still compares polls against what it last saw.
let gatewaySetting;
const pluralRules = new Map();

const isSupported = (value) => typeof value === "string" && SUPPORTED_LOCALES.includes(value);
const asSetting = (value) => (isSupported(value) ? value : "auto");

/** The supported language best matching preferred tags, most preferred first. */
export function negotiateLocale(preferred) {
  for (const tag of preferred ?? []) {
    if (typeof tag !== "string") continue;
    const primary = tag.trim().split(/[-_.@]/, 1)[0]?.toLowerCase();
    if (isSupported(primary)) return primary;
  }
  return "en";
}

/** The language to show for a browser choice, the owner's setting and the browser's languages. */
export function resolveLocale({ preference, gatewaySetting, languages } = {}) {
  if (isSupported(preference)) return preference;
  if (isSupported(gatewaySetting)) return gatewaySetting;
  return negotiateLocale(languages);
}

function readStored(key) {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}

function writeStored(key, value) {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch { /* The choice lasts for this page only. */ }
}

/** This browser's own choice: a language, or `auto` to follow the gateway and the browser. */
export function getLocalePreference() {
  return asSetting(readStored(LOCALE_KEY));
}

export function getLocale() {
  return activeLocale;
}

function browserLanguages() {
  const nav = globalThis.navigator;
  if (!nav) return [];
  return nav.languages?.length ? nav.languages : [nav.language];
}

async function activate(locale) {
  const catalog = await loaders[locale]();
  const changed = locale !== activeLocale;
  activeLocale = locale;
  activeCatalog = catalog;
  if (globalThis.document?.documentElement) globalThis.document.documentElement.lang = locale;
  if (changed) globalThis.window?.dispatchEvent(new CustomEvent(LOCALE_CHANGE_EVENT, { detail: { locale } }));
  return locale;
}

function knownGatewaySetting() {
  if (gatewaySetting === undefined) gatewaySetting = asSetting(readStored(GATEWAY_LOCALE_KEY));
  return gatewaySetting;
}

function currentChoice() {
  return resolveLocale({
    preference: readStored(LOCALE_KEY),
    gatewaySetting: knownGatewaySetting(),
    languages: browserLanguages(),
  });
}

/** Load the language this browser should show. Await before the first render. */
export async function loadLocale() {
  try {
    return await activate(currentChoice());
  } catch {
    // A catalog that fails to load leaves the portal in English.
    return activate("en");
  }
}

/** Save this browser's choice (`auto` clears it) and switch to the language it resolves to. */
export async function setLocalePreference(value) {
  const setting = asSetting(value);
  writeStored(LOCALE_KEY, setting === "auto" ? null : setting);
  return loadLocale();
}

/** Record the owner's setting from `/status`; switches only a browser that follows it. */
export async function applyGatewayLocale(setting) {
  const next = asSetting(setting);
  if (knownGatewaySetting() === next) return activeLocale;
  gatewaySetting = next;
  writeStored(GATEWAY_LOCALE_KEY, next === "auto" ? null : next);
  return loadLocale();
}

/** Follow a language chosen in another tab of this browser. Returns a stop function. */
export function observeLocalePreference() {
  const changed = (event) => {
    if (event.key === LOCALE_KEY || event.key === null) loadLocale();
  };
  globalThis.window?.addEventListener("storage", changed);
  return () => globalThis.window?.removeEventListener("storage", changed);
}

function pluralCategory(locale, count) {
  let rules = pluralRules.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRules.set(locale, rules);
  }
  return rules.select(count);
}

function interpolate(template, params) {
  return template.replace(/\{(\w+)\}/g, (whole, name) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole);
}

/**
 * The active language's text for `key`, with `{name}` placeholders filled
 * from `params`. A plural entry (`{ one, other }`) picks its form by
 * `params.count`.
 */
function resolveEntry(key, params) {
  let entry = activeCatalog[key];
  let locale = activeLocale;
  if (entry === undefined) {
    entry = en[key];
    locale = "en";
  }
  if (entry === undefined) return undefined;
  if (typeof entry === "object") {
    const count = Number(params.count ?? 0);
    entry = entry[pluralCategory(locale, count)] ?? entry.other;
  }
  return entry;
}

export function t(key, params = {}) {
  const entry = resolveEntry(key, params);
  return entry === undefined ? key : interpolate(entry, params);
}

/**
 * Like `t`, but returns an array of strings and `params` values so callers
 * can pass VNodes (links, `<code>`, `<strong>`) as placeholder values.
 */
export function tRich(key, params = {}) {
  const entry = resolveEntry(key, params);
  if (entry === undefined) return [key];
  const parts = [];
  for (const token of entry.split(/(\{\w+\})/g)) {
    if (!token) continue;
    const match = token.match(/^\{(\w+)\}$/);
    if (match && Object.prototype.hasOwnProperty.call(params, match[1])) {
      parts.push(params[match[1]]);
    } else {
      parts.push(token);
    }
  }
  return parts;
}

/** The native name of each supported language, for a language picker. */
export function localeName(locale) {
  try {
    const name = new Intl.DisplayNames([locale], { type: "language" }).of(locale) ?? locale;
    return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
  } catch {
    return locale;
  }
}

/** Test seam: switch language without storage or events. */
export async function __setLocaleForTest(locale) {
  gatewaySetting = undefined;
  activeLocale = locale;
  activeCatalog = await loaders[locale]();
}
