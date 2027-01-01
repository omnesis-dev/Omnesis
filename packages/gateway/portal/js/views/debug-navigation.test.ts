// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const routing = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("../lib/router.js", () => routing);
// @ts-expect-error — portal modules are plain JavaScript.
import { debugNavigation, DebugNavigation, followDebugLink } from "./debug-navigation.js";

it("keeps stable timeline and system tools available without exposing Brain", () => {
  const { groups, active } = debugNavigation(false, "calendar");
  const keys = groups.flatMap((group: { items: { key: string }[] }) =>
    group.items.map((item) => item.key),
  );
  expect(keys).toContain("calendar");
  expect(keys).toContain("doctor");
  expect(keys).toContain("graph");
  expect(keys.some((key: string) => key.startsWith("brain/"))).toBe(false);
  expect(keys).not.toContain("watch");
  expect(active.key).toBe("brain");
});

it("unifies library and activity while preserving routed selections", () => {
  expect(debugNavigation(true, "brain", "knowledge").active.key).toBe("brain");
  expect(debugNavigation(true, "brain", "loops").active.key).toBe("brain");
  expect(debugNavigation(true, "brain", "maintenance").active.key).toBe("brain");
  expect(debugNavigation(true, "brain", "scheduled").key).toBe("brain/runs");
  expect(debugNavigation(true, "brain").key).toBe("brain/overview");
  expect(debugNavigation(true, "brain", "unknown").key).toBe("brain/overview");
  expect(debugNavigation(true, "graph").active.key).toBe("data");
});


it("offers one Cognition area with all existing view URLs", () => {
  const { groups, active } = debugNavigation(true, "brain", "knowledge");
  expect(groups.map((group: { label: string }) => group.label)).toEqual([
    "Brain", "System", "Data tools",
  ]);
  expect(active.items.map((item: { key: string }) => item.key)).toEqual([
    "brain/overview", "brain/context", "brain/knowledge", "brain/questions", "brain/review", "calendar",
    "brain/runs", "brain/observations", "brain/interest", "brain/maintenance",
    "brain/bootstrap", "brain/calibration", "brain/notes",
  ]);
  for (const section of ["context", "questions", "review", "knowledge", "loops", "runs", "observations", "interest", "maintenance", "bootstrap"])
    expect(debugNavigation(true, "brain", section).active.key).toBe("brain");
});

it("keeps memory deep links on the behavioral notes view", () => {
  expect(debugNavigation(true, "brain", "memory").key).toBe("brain/notes");
});

it("gates Brain and Watch independently from experimental mode", () => {
  const keys = (lab: { brain: boolean; watches: boolean }) => debugNavigation(true, "data", null, lab).groups.flatMap((group: { items: { key: string }[] }) => group.items.map((item) => item.key));
  expect(keys({ brain: false, watches: true })).toContain("watch");
  expect(keys({ brain: false, watches: true })).not.toContain("brain/runs");
  expect(keys({ brain: true, watches: false })).toContain("brain/runs");
  expect(keys({ brain: true, watches: false })).not.toContain("watch");
});

describe("contextual Debug navigation", () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.clearAllMocks();
    const dom = parseHTML("<html><body><main></main><button id='outside'>Outside</button></body></html>");
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom.window);
    host = dom.document.querySelector("main") as unknown as HTMLElement;
  });
  afterEach(() => {
    // Inside act: Preact runs unmount cleanups after paint, so a bare render(null)
    // leaves them to run after the DOM globals below are gone.
    act(() => render(null, host));
    vi.unstubAllGlobals();
  });
  async function mount(props: Record<string, unknown>) {
    await act(async () => render(h(DebugNavigation, props), host));
    await act(async () => {});
  }
  const directory = () => host.querySelector<HTMLDetailsElement>(".debug-directory")!;
  const summary = () => host.querySelector<HTMLElement>("summary")!;
  const click = (target: Element, extra = {}) => {
    const event = new window.Event("click", { bubbles: true, cancelable: true });
    Object.assign(event, { button: 0, ...extra });
    target.dispatchEvent(event);
    return event;
  };

  it("shows one familiar area-tab row, a location, and an on-demand grouped Brain directory", async () => {
    await mount({ experimental: true, tab: "brain", cognitionTab: "maintenance" });
    const tabs = [...host.querySelectorAll(".config-tabs .config-tab")];
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Health", "Metrics", "Jobs", "Watch runtime", "Tables", "SQL", "Graph", "Brain"]);
    expect(tabs.map((tab) => tab.getAttribute("href"))).toEqual([
      "/portal/debug/doctor", "/portal/debug/metrics", "/portal/debug/background-jobs", "/portal/debug/watch",
      "/portal/debug/data", "/portal/debug/sql", "/portal/debug/graph", "/portal/debug/brain/overview",
    ]);
    expect(host.querySelectorAll(".config-tabs")).toHaveLength(1);
    expect(host.querySelector(".debug-section-links, select")).toBeNull();
    expect(host.querySelector(".debug-location")?.textContent).toContain("Maintenance");
    expect(summary().textContent?.split(/\s+/)).toEqual(["Browse", "Brain"]);
    expect(Boolean(directory().open)).toBe(false);
    expect([...directory().querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual(["Activity", "Knowledge", "Learning"]);
    const links = [...directory().querySelectorAll<HTMLAnchorElement>("a")];
    expect(links).toHaveLength(13);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/portal/debug/brain/overview", "/portal/debug/brain/context", "/portal/debug/brain/runs", "/portal/debug/calendar",
      "/portal/debug/brain/knowledge", "/portal/debug/brain/questions", "/portal/debug/brain/review",
      "/portal/debug/brain/maintenance", "/portal/debug/brain/bootstrap",
      "/portal/debug/brain/observations", "/portal/debug/brain/interest", "/portal/debug/brain/calibration", "/portal/debug/brain/notes",
    ]);
    expect(directory().querySelector('a[aria-current="page"]')?.textContent).toBe("Maintenance");
  });

  it("closes after ordinary navigation and preserves modified links for the browser", async () => {
    await mount({ experimental: true, tab: "brain", cognitionTab: "runs" });
    const link = directory().querySelector('a[href="/portal/debug/brain/bootstrap"]')!;
    directory().open = true;
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      expect(click(link, modifiers).defaultPrevented).toBe(false);
      expect(directory().open).toBe(true);
    }
    expect(routing.navigate).not.toHaveBeenCalled();
    expect(click(link).defaultPrevented).toBe(true);
    expect(routing.navigate).toHaveBeenCalledWith("/portal/debug/brain/bootstrap");
    expect(directory().open).toBe(false);
  });

  it("leaves the current URL untouched when its directory entry is selected again", async () => {
    await mount({ experimental: true, tab: "brain", cognitionTab: "runs" });
    directory().open = true;
    const focus = vi.spyOn(summary(), "focus");
    click(directory().querySelector('a[aria-current="page"]')!);
    expect(routing.navigate).not.toHaveBeenCalled();
    expect(directory().open).toBe(false);
    expect(focus).toHaveBeenCalledOnce();
  });

  it("closes on Escape with focus restored and on outside pointer interaction", async () => {
    await mount({ experimental: true, tab: "brain" });
    directory().open = true;
    const focus = vi.spyOn(summary(), "focus");
    const escape = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(escape, { key: "Escape" });
    directory().dispatchEvent(escape);
    expect(directory().open).toBe(false);
    expect(focus).toHaveBeenCalledOnce();
    directory().open = true;
    document.querySelector("#outside")!.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    expect(directory().open).toBe(false);
    expect(focus).toHaveBeenCalledOnce();
  });

  it("closes the directory when a routed page changes", async () => {
    await mount({ experimental: true, tab: "brain", cognitionTab: "runs" });
    directory().open = true;
    await mount({ experimental: true, tab: "brain", cognitionTab: "knowledge" });
    expect(directory().open).toBe(false);
    expect(host.querySelector(".debug-location")?.textContent).toContain("Library");
  });

  it("offers direct tabs without redundant directories or breadcrumbs outside Brain", async () => {
    for (const [tab, label] of [["metrics", "Metrics"], ["sql", "SQL"], ["background-jobs", "Jobs"], ["graph", "Graph"]]) {
      await mount({ experimental: false, tab });
      expect(host.querySelector("summary, .debug-directory, .debug-context-bar")).toBeNull();
      expect(host.querySelector(".config-tab.active")?.textContent).toBe(label);
      expect(host.querySelector(".config-tab.active")?.getAttribute("aria-current")).toBe("page");
    }
  });

  it("keeps the top-level order while gating Watch and Brain independently", async () => {
    await mount({ experimental: true, tab: "metrics", lab: { brain: false, watches: true } });
    expect([...host.querySelectorAll(".config-tab")].map((tab) => tab.textContent)).toEqual(["Health", "Metrics", "Jobs", "Watch runtime", "Tables", "SQL", "Graph", "Timeline"]);
    await mount({ experimental: true, tab: "brain", lab: { brain: true, watches: false } });
    expect([...host.querySelectorAll(".config-tab")].map((tab) => tab.textContent)).toEqual(["Health", "Metrics", "Jobs", "Tables", "SQL", "Graph", "Brain"]);
  });

  it("keeps stable Timeline inside the Brain directory when enabled", async () => {
    await mount({ experimental: true, tab: "calendar" });
    expect(host.querySelector(".config-tab.active")?.textContent).toBe("Brain");
    expect(host.querySelector(".debug-location")?.textContent).toContain("Timeline");
    expect(directory().querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe("/portal/debug/calendar");
    expect([...host.querySelectorAll(".config-tab")].some((tab) => tab.textContent === "Timeline")).toBe(false);
  });

  it("keeps the Brain status slot beside its breadcrumb", async () => {
    await mount({ experimental: true, tab: "brain", cognitionTab: "knowledge", status: h("span", { class: "fixture-status" }, "Processing") });
    expect(host.querySelector(".debug-context-bar .fixture-status")?.textContent).toBe("Processing");
    expect(host.querySelector(".debug-location")?.textContent).toContain("Library");
  });

  it("reveals the active top-level tab on deep links and routed changes", async () => {
    const prototype = window.HTMLElement.prototype;
    const original = Object.getOwnPropertyDescriptor(prototype, "scrollIntoView");
    const scroll = vi.fn();
    Object.defineProperty(prototype, "scrollIntoView", { configurable: true, value: scroll });
    try {
      await mount({ experimental: true, tab: "brain", cognitionTab: "knowledge" });
      expect(scroll).toHaveBeenLastCalledWith({ block: "nearest", inline: "nearest" });
      expect((scroll.mock.contexts.at(-1) as HTMLElement | undefined)?.textContent).toBe("Brain");
      await mount({ experimental: true, tab: "graph" });
      expect((scroll.mock.contexts.at(-1) as HTMLElement | undefined)?.textContent).toBe("Graph");
    } finally {
      if (original) Object.defineProperty(prototype, "scrollIntoView", original);
      else delete (prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("keeps stable Timeline available alone without inventing a Brain directory", async () => {
    for (const props of [{ experimental: false }, { experimental: true, lab: { brain: false, watches: true } }]) {
      await mount({ ...props, tab: "calendar" });
      expect(host.querySelector("summary, .debug-directory")).toBeNull();
      expect(host.querySelector(".debug-context-bar")).toBeNull();
      expect(host.querySelector('.config-tab[aria-current="page"]')?.textContent).toBe("Timeline");
      expect(host.querySelector('a[href="/portal/debug/brain/overview"]')).toBeNull();
    }
  });
});


it("returns to the overview through the parent breadcrumb", async () => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  const root = dom.document.querySelector("main") as unknown as HTMLElement;
  try {
    await act(async () => render(h(DebugNavigation, { experimental: true, tab: "brain", cognitionTab: "runs" }), root));
    const parent = root.querySelector<HTMLAnchorElement>(".debug-location a")!;
    expect(parent.getAttribute("href")).toBe("/portal/debug/brain/overview");
    await act(async () => { parent.dispatchEvent(new window.Event("click", { bubbles: true, cancelable: true })); });
    expect(routing.navigate).toHaveBeenCalledWith("/portal/debug/brain/overview");
  } finally {
    await act(() => render(null, root));
    vi.unstubAllGlobals();
  }
});

it("routes nested Debug links without reloading the application", () => {
  const { document } = parseHTML('<html><body><a href="/portal/debug/brain/runs/run-1"><strong>Details</strong></a></body></html>');
  const anchor = document.querySelector("a")!;
  const click = { target: document.querySelector("strong"), preventDefault: vi.fn() };
  routing.navigate.mockClear();
  followDebugLink({ ...click, ctrlKey: true });
  followDebugLink({ ...click, defaultPrevented: true });
  anchor.target = "_blank";
  followDebugLink(click);
  anchor.target = "_self";
  anchor.setAttribute("download", "");
  followDebugLink(click);
  anchor.removeAttribute("download");
  anchor.href = "/portal/settings";
  followDebugLink(click);
  expect(click.preventDefault).not.toHaveBeenCalled();
  anchor.href = "/portal/debug/brain/runs/run-1";
  followDebugLink(click);
  expect(click.preventDefault).toHaveBeenCalledOnce();
  expect(routing.navigate).toHaveBeenCalledExactlyOnceWith(anchor.href);
});
