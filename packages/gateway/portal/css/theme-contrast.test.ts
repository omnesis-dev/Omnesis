// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
// @ts-expect-error — sibling .js module, no .d.ts in the portal tree.
import { QUOTE_AUTHOR_COLORS } from "../js/components/timeline.js";
const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
function palette(theme: string) {
  const values = new Map<string, string>();
  for (const [, selector, body] of css.matchAll(/(:root(?:\[data-theme="light"\])?)\s*\{([^}]+)\}/g)) {
    if (selector.includes("light") && theme !== "light") continue;
    for (const [, name, value] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) values.set(name, value.trim());
  }
  const resolve = (key: string): string => {
    const value = values.get(key);
    if (!value) throw new Error(`Missing theme role: ${key}`);
    const alias = /^var\((--[\w-]+)\)$/.exec(value);
    return alias ? resolve(alias[1]) : value;
  };
  return resolve;
}
function luminance(hex: string) {
  if (!/^#[\da-f]{6}$/i.test(hex)) throw new Error(`Expected opaque pair, got ${hex}`);
  const channels = [1, 3, 5].map((offset) => {
    const s = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
  });
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
}
function contrast(a: string, b: string) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
}
/** An rgba() wash drawn over an opaque colour. */
function washed(wash: string, over: string) {
  const [r, g, b, alpha] = [...wash.matchAll(/[\d.]+/g)].map(Number);
  const mixed = [r, g, b].map((channel, at) => {
    const below = parseInt(over.slice(1 + at * 2, 3 + at * 2), 16);
    return Math.round(channel * alpha + below * (1 - alpha)).toString(16).padStart(2, "0");
  });
  return `#${mixed.join("")}`;
}
describe("quoted people in the citation timeline", () => {
  test.each(["dark", "light"])("are readable on their chat bubble in %s", (theme) => {
    const color = palette(theme);
    const card = washed(color("--overlay-hover"), color("--surface-canvas"));
    const bubble = washed(color("--overlay-strong"), card);
    expect(QUOTE_AUTHOR_COLORS).toHaveLength(8);
    for (const author of QUOTE_AUTHOR_COLORS) {
      const token = /^var\((--[\w-]+)\)$/.exec(author)![1];
      expect(contrast(color(token), bubble), token).toBeGreaterThanOrEqual(4.5);
    }
  });
});
for (const theme of ["dark", "light"]) {
  describe(`${theme} functional color pairs`, () => {
    const color = palette(theme);
    for (const surface of ["--surface-canvas", "--surface", "--surface-inset", "--surface-popup", "--surface-hover", "--surface-selected"]) {
      for (const text of ["--text-primary", "--text-secondary", "--text-muted"]) {
        test(`${text} is readable on ${surface}`, () => expect(contrast(color(text), color(surface))).toBeGreaterThanOrEqual(4.5));
      }
    }
    for (const fill of ["--action-primary", "--action-primary-hover"]) {
      test(`normal-size action labels remain readable on ${fill}`, () => expect(contrast(color("--on-action"), color(fill))).toBeGreaterThanOrEqual(4.5));
    }
    for (const tone of ["success", "warning", "danger"]) {
      test(`${tone} feedback is readable on its soft surface`, () => expect(contrast(color(`--${tone}`), color(`--${tone}-soft`))).toBeGreaterThanOrEqual(4.5));
    }
    test("partial progress labels are readable on their fill", () => expect(contrast(color("--on-warning"), color("--warning"))).toBeGreaterThanOrEqual(4.5));
    test("unfilled progress labels are readable on their track", () => expect(contrast(color("--text-primary"), color("--bg-tertiary"))).toBeGreaterThanOrEqual(4.5));
    test("completed progress labels are readable on their fill", () => expect(contrast(color("--on-success"), color("--success"))).toBeGreaterThanOrEqual(4.5));
    test("necessary field boundaries remain distinguishable", () => expect(contrast(color("--border-control"), color("--surface-input"))).toBeGreaterThanOrEqual(3));
    test("selected controls have readable labels", () => expect(contrast(color("--text-primary"), color("--surface-selected"))).toBeGreaterThanOrEqual(4.5));
  });
}
