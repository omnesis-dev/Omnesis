// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — mounts the plain-JS portal search view in a lightweight DOM.
// Asking for more results at the end of the list. All example data is invented.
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
const items = (from, to) =>
  Array.from({ length: to - from }, (_, i) => ({
    documentId: `doc-${from + i}`,
    sourceId: "example-mail:maya@example.com",
    title: `Result ${from + i}`,
  }));

let host;
let observers;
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
  vi.stubGlobal("history", { replaceState: vi.fn(), pushState: vi.fn() });
  observers = new Set();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback) {
        this.reach = () => callback([{ isIntersecting: true }]);
      }
      observe() {
        observers.add(this);
      }
      disconnect() {
        observers.delete(this);
      }
    },
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
  host = dom.document.querySelector("main");
  api.getSearchReadiness.mockResolvedValue({ indexer: { status: "ready" } });
  api.getPeople.mockResolvedValue({ people: [] });
  api.getStatus.mockResolvedValue({});
  api.getAdminSources.mockResolvedValue({ items: [] });
  api.getDocumentsPeopleBulk.mockResolvedValue({ docs: {} });
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetImageUnderstanding();
});

const open = async (props = { initialQuery: "budget" }) => {
  await act(async () => {
    render(h(SearchView, props), host);
  });
  await flush();
};
const reachEnd = async () => {
  await act(async () => {
    for (const observer of [...observers]) observer.reach();
  });
  await flush();
};
const answer = (results, extra = {}) => ({ query: { original: "budget" }, results, ...extra });
const count = () => host.querySelector(".results-count")?.textContent;
const titles = () =>
  [...host.querySelectorAll(".search-result-with-context")].map((row) => row.textContent.match(/Result \d+/)?.[0]);

describe("more search results", () => {
  it("asks for a longer list at the end and keeps what is shown in its place", async () => {
    api.search.mockResolvedValueOnce(answer(items(0, 30)));
    await open();
    expect(api.search).toHaveBeenCalledExactlyOnceWith("budget", { verbose: false });
    expect(count()).toBe("First 30 results");

    api.search.mockResolvedValueOnce(answer([...items(30, 45), ...items(0, 30).reverse()]));
    await reachEnd();
    expect(api.search).toHaveBeenLastCalledWith("budget", { verbose: false, limit: 60 });
    expect(count()).toBe("45 results");
    expect(titles()).toEqual(items(0, 45).map((item) => item.title));
    expect(api.getDocumentsPeopleBulk).toHaveBeenLastCalledWith(items(30, 45).map((item) => item.documentId));
    expect(observers.size).toBe(0);
  });

  it("offers another try when more could not be loaded", async () => {
    api.search.mockResolvedValueOnce(answer(items(0, 30)));
    await open();
    api.search.mockRejectedValueOnce(new Error("offline"));
    await reachEnd();
    const error = host.querySelector(".cursor-page-error");
    expect(error.textContent).toBe("More results could not be loaded.");
    expect(titles()).toHaveLength(30);
    expect(observers.size).toBe(0);

    api.search.mockResolvedValueOnce(answer(items(0, 60)));
    await act(async () => {
      error.parentElement.querySelector("button").dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    await flush();
    expect(count()).toBe("First 60 results");
    expect(host.querySelector(".cursor-page-error")).toBeNull();
  });

  it("shows a short answer as all there is", async () => {
    api.search.mockResolvedValueOnce(answer(items(0, 12)));
    await open();
    expect(count()).toBe("12 results");
    expect(observers.size).toBe(0);
  });

  it("drops an answer that comes after another search", async () => {
    api.search.mockResolvedValueOnce(answer(items(0, 30)));
    await open();
    let finish;
    api.search.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await reachEnd();
    api.search.mockResolvedValueOnce({ query: { original: "trip" }, results: items(100, 103) });
    await open({ initialQuery: "trip" });
    await act(async () => finish(answer(items(0, 60))));
    await flush();
    expect(titles()).toEqual(["Result 100", "Result 101", "Result 102"]);
    expect(count()).toBe("3 results");
  });

  it("keeps to pictures", async () => {
    setImageUnderstanding(true);
    api.search.mockResolvedValue(answer(items(0, 50)));
    await open({ initialQuery: "budget", initialImagesOnly: true });
    expect(api.search).toHaveBeenLastCalledWith("budget", { verbose: false, imagesOnly: true, limit: 50 });
    await reachEnd();
    expect(api.search).toHaveBeenLastCalledWith("budget", { verbose: false, imagesOnly: true, limit: 80 });
    expect(count()).toBe("50 results");
  });

  it("comes back to a longer list with more still to load", async () => {
    api.search.mockResolvedValueOnce(answer(items(0, 30))).mockResolvedValueOnce(answer(items(0, 60)));
    await open();
    await reachEnd();
    await act(() => render(null, host));
    await open({});
    expect(count()).toBe("First 60 results");
    api.search.mockResolvedValueOnce(answer(items(0, 61)));
    await reachEnd();
    expect(api.search).toHaveBeenLastCalledWith("budget", { verbose: false, limit: 90 });
    expect(count()).toBe("61 results");
  });

  it("asks for the graph context of a search once", async () => {
    api.getSearchReadiness.mockResolvedValue({ indexer: { status: "ready" }, agentContextAvailable: true });
    api.searchAgentContext.mockResolvedValue({ kind: "search.results", results: [] });
    api.getDocumentSummariesBulk.mockResolvedValue({ docs: {} });
    api.search.mockResolvedValueOnce(answer(items(0, 30))).mockResolvedValueOnce(answer(items(0, 40)));
    await open();
    await flush();
    const asked = api.searchAgentContext.mock.calls.length;
    expect(asked).toBeGreaterThan(0);
    await reachEnd();
    expect(count()).toBe("40 results");
    expect(api.searchAgentContext).toHaveBeenCalledTimes(asked);
  });

  it("says that People is where to say who you are, only when that is why nothing was found", async () => {
    const notice = (level, token) => ({ notices: [{ filter: "person", level, token, message: "" }] });
    api.search.mockResolvedValueOnce(answer([], notice("error", "from:me")));
    await open({ initialQuery: "from:me" });
    const advice = host.querySelector(".empty-state p");
    expect(advice.textContent).toBe("Omnesis doesn’t know which person is you yet. Tell it in People.");
    expect(advice.querySelector("a").getAttribute("href")).toBe("/portal/people");

    api.search.mockResolvedValueOnce(answer([], notice("info", "to:me")));
    await open({ initialQuery: "to:me" });
    expect(host.querySelector(".empty-state p").textContent).toContain("Try different keywords");
  });
});
