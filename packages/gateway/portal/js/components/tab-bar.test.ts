// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { TabBar } from "./tab-bar.js";

let host: HTMLElement;
function mount(tabs: Array<Record<string, string>>, onSelect = vi.fn()) {
  const dom = parseHTML("<html><body><div id='test'></div></body></html>");
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  host = dom.document.querySelector("#test") as unknown as HTMLElement;
  act(() => render(h(TabBar, { tabs, active: "one", onSelect, label: "Settings" }), host));
  return onSelect;
}
afterEach(async () => { await act(() => render(null, host)); vi.unstubAllGlobals(); });

test("route tabs expose links and current destination while retaining browser shortcuts", () => {
  const select = mount([{ key: "one", label: "First", href: "/portal/one" }, { key: "two", label: "Second", href: "/portal/two" }]);
  expect(host.querySelector("nav")?.getAttribute("aria-label")).toBe("Settings");
  expect(host.querySelector("a")?.getAttribute("aria-current")).toBe("page");
  const second = host.querySelectorAll("a")[1];
  const modified = Object.assign(new window.Event("click", { bubbles: true, cancelable: true }), { ctrlKey: true });
  second.dispatchEvent(modified);
  expect(modified.defaultPrevented).toBe(false);
  expect(select).not.toHaveBeenCalled();
  const plain = new window.Event("click", { bubbles: true, cancelable: true });
  second.dispatchEvent(plain);
  expect(plain.defaultPrevented).toBe(true);
  expect(select).toHaveBeenCalledWith("two");
});

test("local switches retain native button keyboard activation and expose pressed state", () => {
  const select = mount([{ key: "one", label: "First" }, { key: "two", label: "Second" }]);
  const buttons = host.querySelectorAll("button");
  expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
  expect(buttons[1].getAttribute("aria-pressed")).toBe("false");
  buttons[1].click();
  expect(select).toHaveBeenCalledWith("two");
  expect(host.querySelector('[role="tablist"]')).toBeNull();
});

function scrollable(options: {
  revealActive?: boolean;
  width?: number;
  scrollWidth?: number;
  scrollLeft?: number;
  itemLeft?: number;
  itemWidth?: number;
} = {}) {
  const tabs = [{ key: "one", label: "First", href: "/portal/one" }, { key: "two", label: "Second", href: "/portal/two" }];
  mount(tabs);
  const container = host.querySelector("nav")!;
  const geometry = { width: options.width ?? 300, scrollWidth: options.scrollWidth ?? 900, scrollLeft: options.scrollLeft ?? 0, itemLeft: options.itemLeft ?? 500, itemWidth: options.itemWidth ?? 90 };
  const horizontal = vi.fn((value: number) => { geometry.scrollLeft = value; });
  const vertical = vi.fn();
  const rect = (left: number, width: number): DOMRect => ({ x: left, y: 40, left, right: left + width, top: 40, bottom: 80, width, height: 40, toJSON: () => ({}) });
  Object.defineProperties(container, {
    clientWidth: { configurable: true, get: () => geometry.width },
    scrollWidth: { configurable: true, get: () => geometry.scrollWidth },
    clientLeft: { configurable: true, value: 0 },
    scrollLeft: { configurable: true, get: () => geometry.scrollLeft, set: horizontal },
    scrollTop: { configurable: true, get: () => 37, set: vertical },
  });
  container.getBoundingClientRect = () => rect(10, geometry.width);
  const focus = vi.fn();
  const scrollIntoView = vi.fn();
  for (const [index, item] of [...container.querySelectorAll<HTMLElement>(".config-tab")].entries()) {
    item.getBoundingClientRect = () => rect(10 + geometry.itemLeft + index * 200 - geometry.scrollLeft, geometry.itemWidth);
    item.focus = focus;
    item.scrollIntoView = scrollIntoView;
  }
  window.scrollTo = vertical;
  const refresh = (active = "one", revealActive = options.revealActive ?? true) => act(() => render(h(TabBar, { tabs: [...tabs], active, revealActive, label: "Settings" }), host));
  refresh();
  return { container, geometry, horizontal, vertical, focus, scrollIntoView, refresh };
}

test("reveals a clipped active route at the right edge without moving focus or vertical scroll", () => {
  const view = scrollable();
  expect(view.geometry.scrollLeft).toBe(290);
  expect(view.horizontal).toHaveBeenCalledExactlyOnceWith(290);
  expect(view.container.scrollTop).toBe(37);
  expect(view.vertical).not.toHaveBeenCalled();
  expect(view.focus).not.toHaveBeenCalled();
  expect(view.scrollIntoView).not.toHaveBeenCalled();
  expect(view.container.querySelector('[aria-current="page"]')?.textContent).toBe("First");
});

test("reveals a clipped active route at the left edge", () => {
  const view = scrollable({ itemLeft: 100, scrollLeft: 400 });
  expect(view.geometry.scrollLeft).toBe(100);
  expect(view.horizontal).toHaveBeenCalledExactlyOnceWith(100);
});

test.each([
  { revealActive: false, itemLeft: 500 },
  { scrollWidth: 280, itemLeft: 500 },
  { itemLeft: 100 },
])("leaves the horizontal strip alone when revealing is unnecessary: %j", (options) => {
  const view = scrollable(options);
  expect(view.horizontal).not.toHaveBeenCalled();
  expect(view.vertical).not.toHaveBeenCalled();
  expect(view.focus).not.toHaveBeenCalled();
});

test("reveals a newly selected route without taking focus", () => {
  const view = scrollable();
  view.horizontal.mockClear();
  view.refresh("two");
  expect(view.geometry.scrollLeft).toBe(490);
  expect(view.container.querySelector('[aria-current="page"]')?.textContent).toBe("Second");
  expect(view.focus).not.toHaveBeenCalled();
});

test("preserves manual horizontal browsing across unrelated parent renders", () => {
  const view = scrollable();
  view.geometry.scrollLeft = 0;
  view.horizontal.mockClear();
  view.refresh();
  expect(view.geometry.scrollLeft).toBe(0);
  expect(view.horizontal).not.toHaveBeenCalled();
  expect(view.focus).not.toHaveBeenCalled();
});

test("keeps a tab wider than its viewport aligned consistently across renders", () => {
  const view = scrollable({ itemWidth: 450 });
  expect(view.geometry.scrollLeft).toBe(500);
  view.horizontal.mockClear();
  view.refresh();
  expect(view.geometry.scrollLeft).toBe(500);
  expect(view.horizontal).not.toHaveBeenCalled();
});

test("reveals the current tab after a viewport resize and disconnects its observer", () => {
  const callbacks: ResizeObserverCallback[] = [];
  const observe = vi.fn();
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
    observe = observe;
    disconnect = disconnect;
  });
  const view = scrollable({ width: 1000 });
  expect(view.horizontal).not.toHaveBeenCalled();
  expect(observe).toHaveBeenCalledTimes(2);
  view.geometry.width = 300;
  callbacks[0]!([], {} as ResizeObserver);
  expect(view.geometry.scrollLeft).toBe(290);
  act(() => render(null, host));
  expect(disconnect).toHaveBeenCalledTimes(1);
  view.horizontal.mockClear();
  callbacks[0]!([], {} as ResizeObserver);
  expect(view.horizontal).not.toHaveBeenCalled();
  expect(view.vertical).not.toHaveBeenCalled();
});
