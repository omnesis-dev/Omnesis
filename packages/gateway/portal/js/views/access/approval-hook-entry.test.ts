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
const OFF = { enabled: false, url: null, publicKey: null };
const ON = { enabled: true, url: "https://approvals.example.org/events", publicKey: "fictional-public-key" };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("gateway-wide approval hook entry under Access", () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.resetAllMocks();
    api.getApprovalHook.mockResolvedValue(OFF);
    const dom = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.document);
    host = dom.document.querySelector("main") as unknown as HTMLElement;
  });
  afterEach(async () => {
    await act(() => render(null, host));
    expect(api.getAccessOverview).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  async function mount() { await act(async () => { render(h(ApprovalHookEntry, {}), host); }); }
  const link = () => host.querySelector<HTMLAnchorElement>(".access-approval-hook-link")!;
  const pill = () => host.querySelector(".portal-pill")!;

  test("offers configuration when off and explicitly describes authority across every agent", async () => {
    await mount();
    expect(pill().textContent?.trim()).toBe("Off");
    expect(link().textContent?.trim()).toBe("Configure hook");
    expect(link().getAttribute("href")).toBe(PATH);
    expect(host.textContent).toContain("before approval");
    expect(host.textContent).toContain("all agents and workflows");
    expect(api.getApprovalHook).toHaveBeenCalledTimes(1);
    await act(() => link().click());
    expect(router.navigate).toHaveBeenCalledExactlyOnceWith(PATH);
  });

  test.each([true, false])("shows the saved endpoint and authentication with key configured=%s", async (signed) => {
    api.getApprovalHook.mockResolvedValue({ ...ON, publicKey: signed ? ON.publicKey : null });
    await mount();
    expect(pill().textContent?.trim()).toBe("Enabled");
    expect(link().textContent?.trim()).toBe("Manage hook");
    expect(host.querySelector("code")?.textContent).toBe(ON.url);
    expect(host.textContent).toContain(signed ? "Bearer + signing key" : "Bearer only");
    expect(host.textContent).not.toContain(ON.publicKey);
  });

  test("reports loading rather than falsely showing Off and leaves the configuration link available", async () => {
    const loading = deferred<typeof OFF>();
    api.getApprovalHook.mockReturnValueOnce(loading.promise);
    await mount();
    expect(pill().textContent?.trim()).toBe("Loading…");
    expect(link().getAttribute("href")).toBe(PATH);
    await act(async () => { loading.resolve(OFF); });
    expect(pill().textContent?.trim()).toBe("Off");
  });

  test("reports unavailable settings without implying the hook is off, and retries independently", async () => {
    api.getApprovalHook.mockRejectedValueOnce(new Error("Fictional internal details."));
    await mount();
    expect(pill().textContent?.trim()).toBe("Unavailable");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not be loaded");
    expect(host.textContent).not.toContain("internal details");
    expect(link().textContent?.trim()).toBe("Configure hook");
    api.getApprovalHook.mockResolvedValueOnce(ON);
    await act(async () => { host.querySelector<HTMLButtonElement>("button")!.click(); });
    expect(pill().textContent?.trim()).toBe("Enabled");
    expect(link().textContent?.trim()).toBe("Manage hook");
    expect(api.getApprovalHook).toHaveBeenCalledTimes(2);
  });

  test.each(["ctrlKey", "metaKey", "shiftKey", "altKey", "middle"])("preserves native link navigation for %s", async (modifier) => {
    await mount();
    const event = new window.Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, modifier === "middle" ? "button" : modifier, { value: modifier === "middle" ? 1 : true });
      await act(() => { link().dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(router.navigate).not.toHaveBeenCalled();
  });

  test("reloads the status when returning from configuration and ignores an unmounted pending request", async () => {
    const loading = deferred<typeof ON>();
    api.getApprovalHook.mockReturnValueOnce(loading.promise);
    await mount();
    await act(() => render(null, host));
    await act(async () => { loading.resolve(ON); });
    expect(host.childNodes).toHaveLength(0);
    api.getApprovalHook.mockResolvedValueOnce(ON);
    await mount();
    expect(pill().textContent?.trim()).toBe("Enabled");
    expect(api.getApprovalHook).toHaveBeenCalledTimes(2);
  });

  test("renders a saved endpoint literally without executable markup", async () => {
    const url = 'https://example.org/<img src=x onerror="alert(1)">';
    api.getApprovalHook.mockResolvedValue({ ...ON, url });
    await mount();
    expect(host.querySelector("code")?.textContent).toBe(url);
    expect(host.querySelector("img,script,svg")).toBeNull();
  });

  test("the dedicated page returns to Access without loading the agent inventory", async () => {
    await act(() => render(h(AccessApprovalHookPage, {}), host));
    expect(host.querySelector(".hook-editor-stub")?.textContent).toBe("Hook editor");
    const back = host.querySelector<HTMLButtonElement>(".access-page-back")!;
    expect(back.textContent).toContain("Back to Access");
    await act(() => back.click());
    expect(router.replaceRoute).toHaveBeenCalledExactlyOnceWith("/portal/settings/access");
    expect(api.getApprovalHook).not.toHaveBeenCalled();
  });
});
