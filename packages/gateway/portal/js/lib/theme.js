// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Browser-local appearance preference. index.html resolves the same choice
// before paint; the runtime observes system changes and other open tabs.
export const THEME_KEY = "omnesis.theme";
const META_COLOR = { dark: "#0d1117", light: "#f4f6f8" };
const preference = (value) => value === "light" || value === "dark" ? value : "system";
const systemQuery = () => window.matchMedia?.("(prefers-color-scheme: dark)");

export function getTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function getThemePreference() {
  if (document.documentElement.dataset.themeStorageUnavailable === "true") {
    return preference(document.documentElement.dataset.themePreference);
  }
  try { return preference(localStorage.getItem(THEME_KEY)); }
  catch { return preference(document.documentElement.dataset.themePreference); }
}

function renderPreference(choice) {
  const next = choice === "system" ? (systemQuery()?.matches === false ? "light" : "dark") : choice;
  document.documentElement.dataset.themePreference = choice;
  document.documentElement.dataset.theme = next;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", META_COLOR[next]);
  window.dispatchEvent(new CustomEvent("omnesis:themechange", { detail: { theme: next, preference: choice } }));
  return next;
}

export function applyTheme(value) {
  const choice = preference(value);
  try {
    localStorage.setItem(THEME_KEY, choice);
    delete document.documentElement.dataset.themeStorageUnavailable;
  } catch {
    document.documentElement.dataset.themeStorageUnavailable = "true";
  }
  return renderPreference(choice);
}

/** Attach once per mounted app; explicit choices ignore system changes. */
export function observeThemePreference() {
  const query = systemQuery();
  const systemChanged = () => {
    if (getThemePreference() === "system") renderPreference("system");
  };
  const storageChanged = (event) => {
    if (event.key === THEME_KEY || event.key === null) renderPreference(getThemePreference());
  };
  query?.addEventListener?.("change", systemChanged);
  window.addEventListener("storage", storageChanged);
  return () => {
    query?.removeEventListener?.("change", systemChanged);
    window.removeEventListener("storage", storageChanged);
  };
}

export function toggleTheme() {
  return applyTheme(getTheme() === "light" ? "dark" : "light");
}
