// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// The Delivery tab's "Goes to" row, mounted: where firings go now, and the
// chooser that sends them to the app that asked, a Claude task or a signed
// webhook. All fixture data is invented.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../api.js", () => ({
  confirmWatchHook: vi.fn(),
  getWatchHook: vi.fn(async () => ({ hook: null, askConnections: [] })),
  removeWatchHook: vi.fn(async () => ({})),
  rotateWatchHookSecret: vi.fn(),
  setWatchHook: vi.fn(async () => ({ secret: null })),
  testWatchHook: vi.fn(),
}));

// @ts-expect-error — portal is plain JS without sibling declarations.
import { getWatchHook, removeWatchHook, setWatchHook } from "../../api.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { WatchSettingsView, watchRouteOfflineText } from "./settings.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { watchDestinationOf } from "./watch-hook.js";

const WATCH = {
  id: "watch-parcels",
  name: "parcels",
  delivery: { route: { kind: "stream", open: true }, firings: [] },
};
const PUSH = { text: "", bindings: [], delivers: true };
const SIGNED_HOOK = {
  id: "whook_1",
  format: "signed",
  url: "https://hooks.example.com/omnesis",
  host: "hooks.example.com",
  awaitingOwner: false,
  suspended: false,
  lastDeliveryAt: null,
  lastError: null,
  previousSecretSigning: false,
};

describe("where a watch's firings go", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  const text = () => (host.textContent ?? "").replace(/\s+/g, " ");
  async function settle() {
    for (let flush = 0; flush < 5; flush += 1) await act(async () => {});
  }
  async function mount(watch: unknown = WATCH) {
    await act(async () => {
      render(h(WatchSettingsView as any, { watch, pushDelivery: PUSH, app: "Research desk" }), host);
    });
    await settle();
  }
  function button(label: string) {
    return [...host.querySelectorAll("button")].find((node) => node.textContent?.trim() === label) as HTMLButtonElement;
  }
  function radio(value: string) {
    return host.querySelector(`input[type=radio][value='${value}']`) as HTMLInputElement;
  }
  /** Whether a radio is chosen; the test DOM keeps `checked` as an attribute. */
  function chosen(value: string) {
    return radio(value).hasAttribute("checked");
  }
  /** Submit the chooser, as its Save button does in a browser. */
  async function save() {
    expect(button("Save").disabled).toBe(false);
    await act(() => {
      host.querySelector(".watch-hook-form")?.dispatchEvent(new (globalThis.window as any).Event("submit", { bubbles: true, cancelable: true }));
    });
    await settle();
  }
  async function choose(value: string) {
    await act(() => {
      radio(value).dispatchEvent(new (globalThis.window as any).Event("change", { bubbles: true }));
    });
  }

  test("one Goes to row, with what happens while the app is away and no separate address row", async () => {
    await mount();
    const labels = [...host.querySelectorAll(".watch-setting-label")].map((node) => node.textContent);
    expect(labels).toEqual(["Goes to"]);
    expect(text()).toContain("While Research desk is not connected, a firing waits until it reconnects.");
    expect(button("Change…")).toBeTruthy();
  });

  test("the chooser offers the app first, and choosing an address says the app is no longer woken", async () => {
    await mount();
    await act(() => button("Change…").click());
    const options = [...host.querySelectorAll(".watch-hook-formats label")].map((node) => node.textContent?.trim());
    expect(options).toEqual(["Research desk, the app that asked", "Claude scheduled task", "Signed webhook"]);
    expect(chosen("app")).toBe(true);
    expect(host.querySelector(".watch-hook-warning")).toBeNull();
    // Nothing to save while the app it already goes to is chosen.
    expect(button("Save").disabled).toBe(true);

    await choose("signed");
    expect(host.querySelector(".watch-hook-warning")?.textContent).toContain(
      "Research desk will no longer be woken by this watch. It can still ask Omnesis about its firings.",
    );
    const address = host.querySelector("input[type=url]") as HTMLInputElement;
    await act(() => {
      address.value = "https://hooks.example.com/omnesis";
      address.dispatchEvent(new (globalThis.window as any).Event("input", { bubbles: true }));
    });
    await save();
    expect(setWatchHook).toHaveBeenCalledWith("watch-parcels", { format: "signed", url: "https://hooks.example.com/omnesis" });
  });

  test("choosing the app again removes the watch's own hook, after asking", async () => {
    vi.mocked(getWatchHook).mockResolvedValue({ hook: SIGNED_HOOK, askConnections: [] });
    await mount({ ...WATCH, delivery: { route: { kind: "watch_hook", format: "signed", host: "hooks.example.com", suspended: false }, firings: [] } });
    expect(button("Remove")).toBeUndefined();
    await act(() => button("Change…").click());
    expect(chosen("signed")).toBe(true);
    await choose("app");
    await save();
    expect(removeWatchHook).not.toHaveBeenCalled();
    await act(() => button("Remove hook").click());
    await settle();
    expect(removeWatchHook).toHaveBeenCalledWith("watch-parcels");
  });

  test("names the destination a hook stands for, and when the app's offline line applies", () => {
    expect(watchDestinationOf(null)).toBe("app");
    expect(watchDestinationOf({ format: "claude_task" })).toBe("claude_task");
    expect(watchDestinationOf({ format: "signed" })).toBe("signed");
    expect(watchRouteOfflineText({ kind: "stream", open: true }, "Research desk")).toContain("Research desk");
    // A closed stream's own sentence already says firings wait; a webhook never waits for the app.
    expect(watchRouteOfflineText({ kind: "stream", open: false }, "Research desk")).toBeNull();
    expect(watchRouteOfflineText({ kind: "webhook", host: "hooks.example.com" }, "Research desk")).toBeNull();
  });
});
