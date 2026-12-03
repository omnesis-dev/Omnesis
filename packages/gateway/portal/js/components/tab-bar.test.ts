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
