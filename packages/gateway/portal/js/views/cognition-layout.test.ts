// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("../lib/router.js", () => ({ navigate }));
// @ts-expect-error — portal modules are plain JavaScript.
import { InspectorClose, InspectorSections } from "./cognition-layout.js";
let host: HTMLElement;
beforeEach(() => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  navigate.mockClear();
});
afterEach(() => { render(null, host); vi.unstubAllGlobals(); });
it("closes to the catalogue and leaves modified clicks native", () => {
  render(h(InspectorClose, { href: "/portal/debug/brain/runs", label: "Close run" }), host);
  const link = host.querySelector("a")!;
  expect(link.getAttribute("href")).toBe("/portal/debug/brain/runs");
  expect(link.getAttribute("aria-label")).toBe("Close run");
  const modified = new window.Event("click", { bubbles: true, cancelable: true });
  Object.assign(modified, { ctrlKey: true, button: 0 });
  link.dispatchEvent(modified);
  expect(modified.defaultPrevented).toBe(false);
  expect(navigate).not.toHaveBeenCalled();
  const ordinary = new window.Event("click", { bubbles: true, cancelable: true });
  Object.assign(ordinary, { button: 0 });
  link.dispatchEvent(ordinary);
  expect(ordinary.defaultPrevented).toBe(true);
  expect(navigate).toHaveBeenCalledWith("/portal/debug/brain/runs");
});
it("keeps inspector sections mutually exclusive and names their actions", () => {
  const onChange = vi.fn();
  render(h(InspectorSections, { options: [{ value: "content", label: "Content" }, { value: "evidence", label: "Evidence" }], value: "content", onChange }), host);
  const buttons = host.querySelectorAll("button");
  expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
  expect(buttons[1].getAttribute("aria-pressed")).toBe("false");
  buttons[1].click();
  expect(onChange).toHaveBeenCalledWith("evidence");
});
