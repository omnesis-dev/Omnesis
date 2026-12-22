// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { CONFIDENTIAL_EXPLANATION, ConfidentialShield, shieldTipPlacement } from "./confidential-shield.js";

const viewport = { width: 1200, height: 800 };
const rect = (top: number, left: number) => ({ top, bottom: top + 12, left, right: left + 12 });

let host: HTMLElement;
beforeEach(() => {
  const dom = parseHTML("<html><body><div id='test'></div></body></html>");
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  host = dom.document.querySelector("#test") as unknown as HTMLElement;
  act(() => render(h(ConfidentialShield, { focusable: true }), host));
  shield().getBoundingClientRect = () => rect(20, 600) as DOMRect;
});
afterEach(() => {
  act(() => render(null, host));
  vi.unstubAllGlobals();
});

const shield = () => host.querySelector(".confidential-shield") as HTMLElement;
const tip = () => host.querySelector(".confidential-shield-tip");
const fire = (target: EventTarget, type: string) => act(() => void target.dispatchEvent(new window.Event(type)));

test("opens above the shield when there is room", () => {
  expect(shieldTipPlacement(rect(400, 594), viewport)).toEqual({ left: 460, width: 280, bottom: 406 });
});

test("opens below a shield near the top of the page", () => {
  expect(shieldTipPlacement(rect(20, 594), viewport)).toEqual({ left: 460, width: 280, top: 38 });
});

test("stays inside both sides of the page", () => {
  expect(shieldTipPlacement(rect(20, 0), viewport).left).toBe(12);
  expect(shieldTipPlacement(rect(20, 1180), viewport).left).toBe(1200 - 280 - 12);
  expect(shieldTipPlacement(rect(20, 100), { width: 260, height: 800 })).toMatchObject({ left: 12, width: 236 });
});

test.each([
  ["mouseenter", "mouseleave"],
  ["focus", "blur"],
])("shows the explanation on %s and hides it on %s", (enter, leave) => {
  expect(tip()).toBeNull();
  fire(shield(), enter);
  expect(tip()?.textContent).toBe(CONFIDENTIAL_EXPLANATION);
  expect(tip()?.getAttribute("popover")).toBe("manual");
  fire(shield(), leave);
  expect(tip()).toBeNull();
});

test("closes when the page scrolls under it", () => {
  fire(shield(), "mouseenter");
  fire(window, "scroll");
  expect(tip()).toBeNull();
});
