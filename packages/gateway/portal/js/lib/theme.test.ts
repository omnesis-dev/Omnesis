// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { applyTheme, getTheme, getThemePreference, observeThemePreference, THEME_KEY } from "./theme.js";

function browser(saved: string | null = null, dark = false) {
  const values = new Map<string, string>(saved ? [[THEME_KEY, saved]] : []);
  const events = new EventTarget();
  const media = Object.assign(new EventTarget(), { matches: dark });
  const dataset: Record<string, string> = {};
  const meta = { setAttribute: vi.fn() };
  vi.stubGlobal("document", { documentElement: { dataset }, querySelector: () => meta });
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  vi.stubGlobal("window", Object.assign(events, { matchMedia: () => media }));
  return { values, events, media, dataset, meta };
}
afterEach(() => vi.unstubAllGlobals());

test("explicit saved choices survive while system follows the browser", () => {
  const state = browser("dark", false);
  expect(getThemePreference()).toBe("dark");
  applyTheme(getThemePreference());
  expect(getTheme()).toBe("dark");
  expect(applyTheme("system")).toBe("light");
  expect(state.values.get(THEME_KEY)).toBe("system");
  expect(state.meta.setAttribute).toHaveBeenLastCalledWith("content", "#f4f6f8");
  const stop = observeThemePreference();
  state.media.matches = true;
  state.media.dispatchEvent(new Event("change"));
  expect(getTheme()).toBe("dark");
  applyTheme("light");
  state.media.dispatchEvent(new Event("change"));
  expect(getTheme()).toBe("light");
  stop();
  applyTheme("system");
  state.media.matches = false;
  state.media.dispatchEvent(new Event("change"));
  expect(getTheme()).toBe("dark");
});

test("another tab's preference applies and listener cleanup stops updates", () => {
  const state = browser();
  const stop = observeThemePreference();
  state.values.set(THEME_KEY, "dark");
  state.events.dispatchEvent(Object.assign(new Event("storage"), { key: THEME_KEY }));
  expect(getTheme()).toBe("dark");
  stop();
  state.values.set(THEME_KEY, "light");
  state.events.dispatchEvent(Object.assign(new Event("storage"), { key: THEME_KEY }));
  expect(getTheme()).toBe("dark");
});

test("blocked storage retains a session preference", () => {
  const state = browser();
  vi.stubGlobal("localStorage", { getItem: () => { throw new Error("Blocked"); }, setItem: () => { throw new Error("Blocked"); } });
  expect(applyTheme("light")).toBe("light");
  expect(getThemePreference()).toBe("light");
  expect(state.dataset.theme).toBe("light");
});

test("prepaint script and runtime resolve saved, absent, invalid and inaccessible preferences alike", () => {
  const html = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  expect(script).toBeTruthy();
  for (const saved of [null, "system", "light", "dark", "invalid"]) {
    for (const dark of [false, true]) {
      const state = browser(saved, dark);
      runInNewContext(script!, { document, localStorage, window });
      const before = state.dataset.theme;
      expect(applyTheme(getThemePreference())).toBe(before);
    }
  }
  const state = browser();
  runInNewContext(script!, { document, localStorage: { getItem: () => { throw new Error("Blocked"); } }, window });
  expect(state.dataset.theme).toBe("light");
});
