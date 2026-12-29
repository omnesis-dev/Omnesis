// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — mounts the plain-JS portal search view in a lightweight DOM.
// The search page's address names its query: a link opens a search, and a
// search run on the page is written back to the address.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  search: vi.fn(),
  searchAgentContext: vi.fn(),
  getSearchReadiness: vi.fn(),
  getDocumentsPeopleBulk: vi.fn(),
  getDocumentSummariesBulk: vi.fn(),
  getPeople: vi.fn(),
  getStatus: vi.fn(),
  getAdminSources: vi.fn(),
}));
vi.mock("../api.js", () => api);
vi.mock("../components/facets.js", () => ({ FacetPanel: () => null }));
vi.mock("../components/pipeline-debug.js", () => ({ PipelineDebug: () => null }));
vi.mock("../components/indexer-warming-card.js", () => ({ IndexerWarmingCard: () => null }));
import { SearchView } from "./search.js";
import { resetImageUnderstanding, setImageUnderstanding } from "../lib/image-understanding.js";

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

let host;
let replaceState;
beforeEach(() => {
  vi.resetAllMocks();
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("requestAnimationFrame", (callback) => {
    callback();
    return 1;
  });
  const cache = new Map();
  vi.stubGlobal("sessionStorage", {
    getItem: (key) => cache.get(key) ?? null,
    setItem: (key, value) => cache.set(key, value),
    removeItem: (key) => cache.delete(key),
  });
  vi.stubGlobal("location", { pathname: "/portal/search", search: "" });
  replaceState = vi.fn();
  vi.stubGlobal("history", { replaceState, pushState: vi.fn() });
  host = dom.document.querySelector("main");
  api.getSearchReadiness.mockResolvedValue({ indexer: { status: "ready" } });
  api.getPeople.mockResolvedValue({ people: [] });
  api.getStatus.mockResolvedValue({});
  api.getAdminSources.mockResolvedValue({ items: [] });
  api.getDocumentsPeopleBulk.mockResolvedValue({ docs: {} });
  api.search.mockImplementation(async (text) => ({ query: { original: text }, results: [] }));
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
  resetImageUnderstanding();
});

describe("search page address", () => {
  it("runs the query the address names", async () => {
    await act(async () => {
      render(h(SearchView, { initialQuery: "dentist next month" }), host);
    });
    await flush();
    expect(api.search).toHaveBeenCalledWith("dentist next month", { verbose: false });
    expect(host.querySelector(".search-input").value).toBe("dentist next month");
  });

  it("writes a search run on the page to the address", async () => {
    await act(async () => {
      render(h(SearchView), host);
    });
    await flush();
    await act(async () => {
      const input = host.querySelector(".search-input");
      input.value = "invoice from March";
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await act(async () => {
      host
        .querySelector("form")
        .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(replaceState).toHaveBeenCalledWith({ __omnesisRouteIndex: 0 }, "", "/portal/search?q=invoice%20from%20March");
  });

  it("leaves other addresses this view answers alone", async () => {
    vi.stubGlobal("location", { pathname: "/portal/unknown", search: "" });
    await act(async () => {
      render(h(SearchView, { initialQuery: "receipts last week" }), host);
    });
    await flush();
    expect(api.search).toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
  });

  describe("picture matches", () => {
    beforeEach(() => setImageUnderstanding(true));
    const bar = () => host.querySelector(".image-match-bar");
    const pictures = (count, matched) => ({
      imageMatches: count,
      results: Array.from({ length: 12 }, (_, i) => ({
        documentId: `doc-${i}`, sourceId: "example-photos:account", title: `Result ${i}`, imageMatch: i < matched,
      })),
    });
    const open = async (props) => {
      await act(async () => { render(h(SearchView, props), host); });
      await flush();
    };

    it("offers the pictures the top of the list leaves out, keeps the choice in the address, and goes back", async () => {
      api.search.mockImplementation(async (text) => ({ query: { original: text }, ...pictures(18, 3) }));
      await open({ initialQuery: "red car" });
      expect(bar().textContent).toContain("18 pictures match");
      await act(async () => { bar().querySelector("button").click(); });
      await flush();
      expect(api.search).toHaveBeenLastCalledWith("red car", { verbose: false, imagesOnly: true, limit: 50 });
      expect(replaceState.mock.lastCall[2]).toBe("/portal/search?q=red%20car&images=1");
      expect(bar().textContent).toContain("Showing only pictures");
      await act(async () => { bar().querySelector("button").click(); });
      await flush();
      expect(api.search).toHaveBeenLastCalledWith("red car", { verbose: false });
      expect(replaceState.mock.lastCall[2]).toBe("/portal/search?q=red%20car");
    });

    it("opens on pictures only when the address says so", async () => {
      await open({ initialQuery: "red car", initialImagesOnly: true });
      expect(api.search).toHaveBeenCalledWith("red car", { verbose: false, imagesOnly: true, limit: 50 });
      expect(bar().textContent).toContain("Show all results");
    });

    it("waits for the gateway to say whether it can, then searches once", async () => {
      resetImageUnderstanding();
      await open({ initialQuery: "red car", initialImagesOnly: true });
      expect(api.search).not.toHaveBeenCalled();
      await act(async () => setImageUnderstanding(true));
      await flush();
      expect(api.search.mock.calls).toEqual([["red car", { verbose: false, imagesOnly: true, limit: 50 }]]);
    });

    it("are neither asked for nor offered while Image Understanding is off", async () => {
      setImageUnderstanding(false);
      api.search.mockResolvedValue({ query: { original: "red car" }, ...pictures(18, 3) });
      await open({ initialQuery: "red car", initialImagesOnly: true });
      expect(api.search.mock.calls[0]).toEqual(["red car", { verbose: false }]);
      expect(replaceState.mock.lastCall[2]).toBe("/portal/search?q=red%20car");
      expect(bar()).toBeNull();
      expect(host.querySelector(".image-match-badge")).toBeNull();
    });

    it("kept from before it was turned off are searched again as any other result", async () => {
      api.search.mockImplementation(async (text) => ({ query: { original: text }, ...pictures(18, 3) }));
      await open({ initialQuery: "red car", initialImagesOnly: true });
      await act(async () => { render(null, host); });
      setImageUnderstanding(false);
      api.search.mockClear();
      api.search.mockImplementation(async (text) => ({ query: { original: text }, results: [] }));
      await open({});
      expect(api.search.mock.calls).toEqual([["red car", { verbose: false }]]);
      expect(host.querySelectorAll(".result-card")).toHaveLength(0);
    });

    it.each([["all are at the top", pictures(3, 3)], ["none match", pictures(0, 0)], ["the gateway does not count them", pictures(undefined, 3)]])(
      "says nothing when %s",
      async (_, answer) => {
        api.search.mockResolvedValue({ query: { original: "red car" }, ...answer });
        await open({ initialQuery: "red car" });
        expect(host.querySelectorAll(".result-card")).toHaveLength(12);
        expect(bar()).toBeNull();
      },
    );
  });
});
