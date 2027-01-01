// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ getKnowledgeLibrary: vi.fn(), getKnowledgeNode: vi.fn(), getCognitionLoop: vi.fn() }));
const routing = vi.hoisted(() => ({ navigate: vi.fn(), replaceUrl: vi.fn(), replaceRoute: vi.fn() }));
vi.mock("../api.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...api }));
vi.mock("../lib/router.js", async (original) => ({ ...(await original<Record<string, unknown>>()), ...routing }));
// @ts-expect-error — plain JavaScript portal module.
import { KnowledgeTab } from "./cognition-knowledge.js";

const KINDS = ["wiki", "loop", "doc_annotation", "person_annotation", "observation", "root"];
const entries = KINDS.flatMap((kind) => Array.from({ length: 2 }, (_, index) => ({
  id: `${kind}_fixture_${index}`,
  kind,
  title: `${kind === "wiki" ? "Workshop planning" : kind === "loop" ? "Prepare workshop materials" : "Invented context"} ${index + 1}`,
  plainText: index ? "A fictional archive note." : "A fictional equipment checklist.",
  updatedAt: "2026-11-11T09:00:00.000Z",
  validity: index ? "stale" : "current",
  canonicalFields: { state: kind === "loop" ? "open" : "live", importance: 0.6, deadline: { type: "by", date: "2027-02-10" }, createdAt: "2026-11-10T09:00:00.000Z" },
  subjectRef: kind === "person_annotation" ? { kind: "person", id: "person_fixture", name: "Example person" } : kind === "doc_annotation" ? { kind: "source", id: "doc_fixture", title: "Workshop checklist", sourceId: "notes" } : null,
})));

describe("compact knowledge catalogue", () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.clearAllMocks();
    const dom = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("location", { pathname: "/portal/debug/brain/knowledge", search: "", hash: "" });
    vi.stubGlobal("getComputedStyle", () => ({ overflowY: "auto" }));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    api.getKnowledgeLibrary.mockImplementation(async ({ kind, cursor }) => ({
      items: (kind ? entries.filter((node) => node.kind === kind) : entries).filter((_, index) => cursor ? index >= 8 : index < 8),
      pageInfo: { nextCursor: !kind && !cursor ? "fixture-next" : null },
    }));
    api.getKnowledgeNode.mockImplementation(() => new Promise(() => {}));
    api.getCognitionLoop.mockImplementation(() => new Promise(() => {}));
    host = dom.document.querySelector("main") as unknown as HTMLElement;
  });
  afterEach(() => {
    // Inside act: Preact runs unmount cleanups after paint, so a bare render(null)
    // leaves them to run after the DOM globals below are gone.
    act(() => render(null, host));
    vi.unstubAllGlobals();
  });
  async function mount(selectedId: string | null = null) {
    await act(async () => render(h(KnowledgeTab, { selectedId }), host));
    await act(async () => {});
  }
  const button = (label: string) => [...host.querySelectorAll("button")].find((element) => element.textContent?.trim() === label)!;
  async function chooseType(value: string) {
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Knowledge type"]')!;
    await act(async () => {
      for (const option of select.querySelectorAll<HTMLOptionElement>("option")) option.selected = false;
      select.querySelector<HTMLOptionElement>(`option[value="${value}"]`)!.selected = true;
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
  }


  it("browses compact entries across every record kind with entry counts and pagination", async () => {
    await mount();
    expect(host.querySelectorAll(".kn-catalog-row")).toHaveLength(8);
    expect(host.querySelector(".kn-caption")?.textContent).toContain("8 entries · more available");
    expect(host.querySelector(".kn-home")).toBeNull();
    expect(api.getKnowledgeNode).not.toHaveBeenCalled();
    await act(async () => button("Load more entries").click());
    await act(async () => {});
    expect(api.getKnowledgeLibrary).toHaveBeenLastCalledWith({ kind: undefined, limit: 30, cursor: "fixture-next", consistency: "live" });
    expect(host.querySelectorAll(".kn-catalog-row")).toHaveLength(12);
    expect(host.querySelector(".kn-caption")?.textContent).toContain("12 entries");
    expect(button("Load more entries")).toBeUndefined();
    for (const node of entries) expect(host.querySelector(`.kn-card-list a[href*="${node.id}"]`)).not.toBeNull();
    expect(host.querySelector('a[href="/portal/people/person_fixture"]')).not.toBeNull();
    expect(host.querySelector('a[href="/portal/doc/doc_fixture"]')).not.toBeNull();
  });

  it("searches loaded text without inventing a corpus search and resets the empty filter", async () => {
    await mount();
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      input.value = "fictional equipment";
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll(".kn-catalog-row")).toHaveLength(4);
    expect(host.querySelector(".kn-catalog-status")?.textContent).toContain("4 matching entries · more available");
    expect(host.querySelector("#kn-search-scope")?.textContent).toContain("Search covers this part of the library");
    expect(api.getKnowledgeLibrary).toHaveBeenCalledOnce();
    await act(async () => {
      input.value = "no invented match exists";
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    expect(host.textContent).toContain("No matching entries");
    expect(button("Load more entries")).toBeDefined();
    await act(async () => button("Clear filters").click());
    expect(host.querySelectorAll(".kn-catalog-row")).toHaveLength(8);
  });

  it("switches kind through the catalogue type filter, fetching that kind and preserving canonical entry links", async () => {
    await mount();
    await chooseType("wiki");
    await act(async () => {});
    expect(api.getKnowledgeLibrary).toHaveBeenLastCalledWith({ kind: "wiki", limit: 30, cursor: undefined, consistency: "live" });
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Knowledge type"]')?.value).toBe("wiki");
    expect(host.querySelectorAll(".kn-catalog-row")).toHaveLength(2);
    expect(host.querySelector(".kn-card-list a")?.getAttribute("href")).toBe("/portal/debug/brain/knowledge/wiki_fixture_0?kind=wiki");
    await chooseType("loop");
    await act(async () => {});
    expect(host.querySelector(".kn-row-context")?.textContent).toContain("2027-02-10");
    expect(host.querySelector(".kn-row-state")?.textContent).toBe("Open");
  });

  it("explains each type as it filters and keeps the compact selector in sync", async () => {
    await mount();
    expect(host.querySelectorAll(".kn-kind-index button")).toHaveLength(KINDS.length + 1);
    await act(async () => button("Loops").click());
    await act(async () => {});
    expect(host.querySelector(".kn-header p")?.textContent).toContain("A loop tracks an outcome");
    expect(button("Loops").getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector(".kn-card-list a")?.getAttribute("href")).toContain("?kind=loop");
    await chooseType("observation");
    expect(button("Observations").getAttribute("aria-pressed")).toBe("true");
    expect(button("Loops").getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector(".kn-header p")?.textContent).toContain("candidate for the morning brief");
  });

  it("opens delivery for the same observation while preserving the full library on close", async () => {
    window.location.search = "?entryKind=observation";
    await mount("obs/example");
    expect(host.querySelector('.kn-inspector-toolbar a[href="/portal/debug/brain/observations/obs%2Fexample"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Close document"]')?.getAttribute("href")).toBe("/portal/debug/brain/knowledge");
  });

  it("opens a much older review result directly and restores it on Back from recent history", async () => {
    const id = "wiki_fixture_0";
    const endpoint = `/admin/brain/knowledge/${id}/history`;
    window.location.pathname = `/portal/debug/brain/knowledge/${id}`;
    api.getKnowledgeNode.mockResolvedValue({ ...entries[0], id, revision: 40, plainText: "" });
    const history = Array.from({ length: 40 }, (_, index) => ({
      revision: 40 - index,
      previousRevision: 39 - index,
      title: "Workshop plan",
      markdown: `Room ${40 - index}`,
      createdAt: 40 - index,
      validity: "current",
    }));
    // Exercise the real API helper, including the exclusive upper bound.
    const request = vi.fn(async (path: string) => {
      const query = new URL(path, "https://portal.example.org").searchParams;
      const before = Number(query.get("beforeRevision") ?? Number.MAX_SAFE_INTEGER);
      return Response.json({ items: history.filter((row) => row.revision < before).slice(0, 31) });
    });
    vi.stubGlobal("fetch", request);
    const target = "?tab=history&revision=2";
    const open = async (search: string, count: number) => {
      window.location.search = search;
      await mount(id);
      await vi.waitFor(() => expect(host.querySelectorAll(".kn-revision")).toHaveLength(count));
    };
    await open(target, 1);
    expect(request.mock.calls.map(([path]) => path)).toEqual([endpoint + "?beforeRevision=3"]);
    expect(host.querySelector(".kn-revision h4")?.textContent).toBe("Version 2");
    expect(host.querySelector(".kn-revision")?.textContent).toContain("Changes from version 1");
    expect(host.querySelector(".kn-revision pre")?.textContent).toContain("Room 2");
    const latest = host.querySelector(".kn-section-intro a")?.getAttribute("href");
    expect(latest).toBe(window.location.pathname + "?tab=history");
    await open("?tab=history", 30);
    expect(request.mock.calls.at(-1)?.[0]).toBe(endpoint);
    expect(host.querySelector(".kn-revision h4")?.textContent).toBe("Version 40");
    expect(host.querySelector(".kn-revision details")).toBeNull();
    await open(target, 1);
    expect(host.querySelector(".kn-revision h4")?.textContent).toBe("Version 2");
    await act(async () => button("Overview").click());
    expect(routing.navigate).toHaveBeenCalledWith(window.location.pathname + "?tab=overview");
  });

  it("distinguishes a missing target from a missing predecessor and ignores late history", async () => {
    const id = "wiki_fixture_0";
    api.getKnowledgeNode.mockResolvedValue({ ...entries[0], id, revision: 40, plainText: "" });
    const history = {
      revision: 5,
      previousRevision: 4,
      title: "Workshop plan",
      markdown: "Saved studio description",
      createdAt: 5,
      validity: "current",
    };
    const delayed = Promise.withResolvers<Response>();
    const request = vi.fn(async () => Response.json({ items: [history] }))
      .mockImplementationOnce(() => delayed.promise);
    vi.stubGlobal("fetch", request);
    window.location.search = "?tab=history&revision=3";
    await mount(id);
    expect(request).toHaveBeenCalledOnce();
    expect(host.textContent).not.toContain("This revision is unavailable");
    window.location.search = "?tab=history&revision=6";
    await mount(id);
    await vi.waitFor(() => expect(host.textContent).toContain("This revision is unavailable"));
    expect(host.querySelector(".kn-empty")?.textContent).toContain("Version 6");
    expect(host.querySelector(".kn-revision")).toBeNull();
    expect(host.textContent).not.toContain("Saved studio description");
    window.location.search = "?tab=history&revision=5";
    await mount(id);
    await vi.waitFor(() => expect(host.textContent).toContain("no longer available for comparison"));
    expect(host.querySelector(".kn-revision pre")?.textContent).toContain("Saved studio description");
    await act(async () => delayed.resolve(Response.json({ items: [] })));
    expect(host.querySelector(".kn-revision h4")?.textContent).toBe("Version 5");
    window.location.search = "?tab=history&revision=9007199254740991";
    await mount(id);
    expect(request).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain("This revision is unavailable");
    expect(host.querySelector(".kn-revision")).toBeNull();
  });

  it("offers optional summaries", async () => {
    await mount();
    const toggle = button("Show summaries");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await act(async () => toggle.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
  });

  it("clears a selected inspector when changing its type, while retaining a return link", async () => {
    await mount("wiki_fixture_0");
    expect(host.querySelector(".knowledge-library.has-selection")).not.toBeNull();
    expect(host.querySelector('[aria-label="Close document"]')?.getAttribute("href")).toBe("/portal/debug/brain/knowledge");
    await chooseType("loop");
    expect(routing.replaceRoute).toHaveBeenCalledWith("/portal/debug/brain/knowledge?kind=loop");
  });

  it("clears a selected loop when changing lifecycle filters and retains the exact catalogue scope", async () => {
    window.location.search = "?kind=loop&tab=history";
    await mount("loop_fixture_0");
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Loop status"]')!;
    await act(async () => {
      for (const option of select.querySelectorAll<HTMLOptionElement>("option")) option.selected = false;
      select.querySelector<HTMLOptionElement>('option[value="retired"]')!.selected = true;
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    expect(routing.replaceRoute).toHaveBeenCalledWith("/portal/debug/brain/knowledge?kind=loop&status=retired");
    expect(api.getKnowledgeLibrary).toHaveBeenLastCalledWith({ kind: "loop", status: "retired", limit: 30, cursor: undefined, consistency: "live" });
  });

  it("clears selected synthesis when its evidence filter changes without losing the type", async () => {
    window.location.search = "?kind=wiki&claim=old-claim";
    await mount("wiki_fixture_0");
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Page status"]')!;
    await act(async () => {
      for (const option of select.querySelectorAll<HTMLOptionElement>("option")) option.selected = false;
      select.querySelector<HTMLOptionElement>('option[value="stale"]')!.selected = true;
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    expect(routing.replaceRoute).toHaveBeenCalledWith("/portal/debug/brain/knowledge?kind=wiki");
    expect(host.querySelectorAll(".kn-catalog-row")).toHaveLength(1);
  });

  it("closes the document through the shared routed control and restores the full catalogue", async () => {
    await mount("wiki_fixture_0");
    const close = host.querySelector<HTMLAnchorElement>('[aria-label="Close document"]')!;
    expect(host.querySelector(".brain-split-view.has-selection")).not.toBeNull();
    const event = new window.Event("click", { bubbles: true, cancelable: true });
    await act(async () => { close.dispatchEvent(event); });
    expect(routing.navigate).toHaveBeenCalledWith("/portal/debug/brain/knowledge");
    await mount();
    expect(host.querySelector(".brain-split-view.has-selection")).toBeNull();
    expect(host.querySelector('[aria-label="Close document"]')).toBeNull();
    expect(host.querySelectorAll(".kn-catalog-row")).toHaveLength(8);
    expect(button("Refresh")).toBeUndefined();
  });

  it("still appends the next cursor page when the infinite-scroll boundary enters its scroll root", async () => {
    let enter: (entries: { isIntersecting: boolean }[]) => void = () => {};
    let observedRoot: unknown;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: typeof enter, options: { root: unknown }) { enter = callback; observedRoot = options.root; }
      observe() {}
      disconnect() {}
    });
    await mount();
    expect(observedRoot).toBe(host.querySelector(".kn-card-list"));
    await act(async () => enter([{ isIntersecting: true }]));
    await act(async () => {});
    expect(api.getKnowledgeLibrary).toHaveBeenLastCalledWith({ kind: undefined, limit: 30, cursor: "fixture-next", consistency: "live" });
    expect(host.querySelectorAll(".kn-catalog-row")).toHaveLength(12);
  });

});
