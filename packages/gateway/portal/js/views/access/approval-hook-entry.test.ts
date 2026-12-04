// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ getApprovalHook: vi.fn(), getAccessOverview: vi.fn() }));
const router = vi.hoisted(() => ({ navigate: vi.fn(), replaceRoute: vi.fn() }));
vi.mock("../../api.js", () => api);
vi.mock("../../lib/router.js", () => router);
vi.mock("../../lib/lazy.js", () => ({ lazy: () => () => h("div", { class: "hook-editor-stub" }, "Hook editor") }));
// @ts-expect-error — portal modules are plain JavaScript.
import { ApprovalHookEntry, AccessApprovalHookPage } from "./approval-hook-entry.js";

const PATH = "/portal/settings/access/approval-hook";
describe("Access header Configure hook action", () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.resetAllMocks();
    const dom = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.document);
    host = dom.document.querySelector("main") as unknown as HTMLElement;
  });
  afterEach(async () => {
    await act(() => { render(null, host); });
    expect(api.getApprovalHook).not.toHaveBeenCalled();
    expect(api.getAccessOverview).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  async function mount() { await act(() => { render(h(ApprovalHookEntry, {}), host); }); }
  const link = () => host.querySelector<HTMLAnchorElement>("a")!;

  test("renders exactly one native Configure hook link without a status section or settings request", async () => {
    await mount();
    expect(host.children).toHaveLength(1);
    expect(host.firstElementChild?.tagName).toBe("A");
    expect(link().textContent?.trim()).toBe("Configure hook");
    expect(link().getAttribute("href")).toBe(PATH);
    expect(link().classList.contains("btn-secondary")).toBe(true);
    expect(host.querySelector("section,h3,p,.portal-pill,[role=status]")).toBeNull();
    await act(() => { link().click(); });
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith(PATH);
  });

  test.each(["ctrlKey", "metaKey", "shiftKey", "altKey", "middle"])("preserves native link navigation for %s", async (modifier) => {
    await mount();
    const event = new window.Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, modifier === "middle" ? "button" : modifier, { value: modifier === "middle" ? 1 : true });
    await act(() => { link().dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(router.navigate).not.toHaveBeenCalled();
  });

  test("the dedicated page returns to Access and defers the editor without loading either inventory", async () => {
    await act(() => { render(h(AccessApprovalHookPage, {}), host); });
    expect(host.querySelector(".hook-editor-stub")?.textContent).toBe("Hook editor");
    const back = host.querySelector<HTMLButtonElement>(".access-page-back")!;
    expect(back.textContent).toContain("Back to Access");
    await act(() => { back.click(); });
    expect(router.replaceRoute).toHaveBeenCalledExactlyOnceWith("/portal/settings/access");
  });
});
