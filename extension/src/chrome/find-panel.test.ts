// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("dompurify", () => ({ default: { sanitize: (html: string) => html } }));
import {
  highlightFindText,
  initFindPanel,
  type FindPanelOptions,
  type FindPanelView,
} from "./find-panel.js";
import { FIND_STATE_KEY } from "./find-service.js";
import type { FindMode } from "./find-query.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function panel(options: FindPanelOptions = {}, initialView: Partial<FindPanelView> = {}) {
  const { document, window } = parseHTML(
    readFileSync(new URL("../../public/notes.html", import.meta.url), "utf8"),
  );
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  let active: Element | null = null;
  Object.defineProperty(document, "activeElement", { get: () => active });
  const input = document.getElementById("find-query") as unknown as HTMLInputElement;
  input.focus = () => {
    active = input as unknown as Element;
  };
  input.select = vi.fn();
  let view: FindPanelView = {
    canonicalizers: [],
    supported: true,
    enabled: true,
    pendingApproval: false,
    query: "invented",
    resultsQuery: "invented",
    running: false,
    interrupted: false,
    tabsPermission: false,
    faviconPermission: true,
    openResults: ["first"],
    decision: { mode: "direct", status: "not_configured", reason: "Decision model not configured" },
    results: [
      {
        id: "first",
        documentId: "same-evidence",
        title: "Invented guide",
        url: "https://example.org/guide",
        snippet: "An invented matching passage <img src=x>",
        source: "Example",
      },
      {
        id: "second",
        documentId: "same-evidence",
        title: "Another guide",
        url: "https://example.org/another",
        snippet: "More invented context",
        source: "Example",
      },
    ],
    ...initialView,
  };
  let changed:
    ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | undefined;
  const openOptionsPage = vi.fn().mockResolvedValue(undefined);
  const send = vi.fn(async (message: unknown) => {
    const msg = message as {
      type: string;
      query?: string;
      mode?: FindMode | null;
      runId?: string;
    };
    if (msg.type === "notes-view") return { enabled: true };
    if (msg.type === "find-result") return { ok: true };
    if (msg.type === "find-update" || msg.type === "find-query")
      view = {
        ...view,
        query: msg.query!,
        mode: msg.mode ?? undefined,
        ...(msg.type === "find-query"
          ? { resultsQuery: msg.query!, resultsMode: msg.mode ?? undefined, runId: msg.runId }
          : {}),
      };
    return view;
  });
  initFindPanel(
    document as unknown as Document,
    {
      runtime: {
        openOptionsPage,
        getURL: (path) => `chrome-extension://test/${path}`,
        sendMessage: async <T>(message: unknown): Promise<T> => {
          const value: unknown = await send(message);
          return value as T;
        },
      },
      storage: {
        local: {
          get: async () => ({ "omnesis.panel.view.v1": "find" }),
          set: vi.fn().mockResolvedValue(undefined),
        },
        onChanged: {
          addListener: (callback) => {
            changed = callback;
          },
        },
      },
    },
    options,
  );
  return {
    document,
    window,
    openOptionsPage,
    input,
    send,
    focus: (element: Element) => {
      active = element;
    },
    update: (next: Partial<FindPanelView>) => {
      view = { ...view, ...next };
      changed?.({ [FIND_STATE_KEY]: { newValue: {} } }, "local");
    },
    mode: (mode: "notes" | "find") => {
      changed?.({ "omnesis.panel.view.v1": { newValue: mode } }, "local");
    },
  };
}
describe("Find panel", () => {
  it("opens a submitted full-page query using shared Find and keeps its workflow independent", async () => {
    const p = panel({ initialQuery: "invented full-page query" });
    await vi.waitFor(() =>
      expect(p.send).toHaveBeenCalledWith({
        type: "find-query",
        query: "invented full-page query",
        mode: null,
        runId: expect.any(String),
      }),
    );
    expect(p.input.value).toBe("invented full-page query");
    const result = p.document.querySelector(".find-result-open")!;
    p.focus(result);
    p.mode("notes");
    expect(p.document.activeElement).toBe(result);
    expect(p.document.getElementById("find-section")?.hidden).toBe(false);
    expect(p.document.getElementById("notes-section")?.hidden).toBe(true);
    expect(p.document.querySelector(".brand-title")?.textContent).toBe("OMNESIS");
  });
  it.each(["direct", "agentic"] as const)(
    "keeps %s mode separate from the visible query",
    async (mode) => {
      const p = panel({ initialQuery: "invented guide", initialMode: mode });
      await vi.waitFor(() =>
        expect(p.send).toHaveBeenCalledWith({
          type: "find-query",
          query: "invented guide",
          mode,
          runId: expect.any(String),
        }),
      );
      expect(p.input.value).toBe("invented guide");
    },
  );
  it("cleans a legacy prefixed link while keeping its mode", async () => {
    const p = panel({ initialQuery: "/agent invented guide" });
    await vi.waitFor(() =>
      expect(p.send).toHaveBeenCalledWith({
        type: "find-query",
        query: "invented guide",
        mode: "agentic",
        runId: expect.any(String),
      }),
    );
    expect(p.input.value).toBe("invented guide");
  });
  it("does not auto-submit a full-page query edited while initial status is loading", async () => {
    const p = panel({ initialQuery: "invented original query" });
    p.input.value = "a different unfinished thought";
    p.input.dispatchEvent(new p.window.Event("input"));
    await vi.waitFor(() => expect(p.document.getElementById("find-form")?.hidden).toBe(false));
    expect(
      p.send.mock.calls.some(([message]) => (message as { type: string }).type === "find-query"),
    ).toBe(false);
  });
  it("clears a running query through the search field without a separate cancel button", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    p.update({ running: true });
    p.input.value = "";
    p.input.dispatchEvent(new p.window.Event("input"));
    await vi.waitFor(() =>
      expect(p.send).toHaveBeenCalledWith({ type: "find-update", query: "", mode: null }),
    );
    expect(p.document.querySelectorAll(".find-result")).toHaveLength(0);
    expect(p.document.getElementById("find-cancel")).toBeNull();
  });
  it("renders destination links without copy buttons and shows opening failures", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    const link = p.document.querySelector<HTMLAnchorElement>(".find-result-open")!;
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("https://example.org/guide");
    expect(p.document.querySelector(".find-new-copy")).toBeNull();
    p.send.mockRejectedValueOnce(new Error("Invented opening failure"));
    link.click();
    await vi.waitFor(() =>
      expect(p.document.getElementById("find-status")?.textContent).toBe(
        "Invented opening failure",
      ),
    );
  });
  it("keeps the query selection stable during progress and offers settings only for supported missing authority", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    const select = vi.mocked(p.input.select);
    select.mockClear();
    p.update({ running: true, agentText: "Invented progress" });
    await vi.waitFor(() =>
      expect(p.document.getElementById("find-agent")?.textContent).toContain("Invented progress"),
    );
    expect(p.document.getElementById("find-cancel")).toBeNull();
    expect(select).not.toHaveBeenCalled();
    p.update({ running: false, enabled: false });
    await vi.waitFor(() => expect(p.document.getElementById("find-settings")?.hidden).toBe(false));
    p.document.getElementById("find-settings")!.click();
    expect(p.openOptionsPage).toHaveBeenCalledOnce();
    p.update({ supported: false });
    await vi.waitFor(() => expect(p.document.getElementById("find-settings")?.hidden).toBe(true));
    expect(p.document.querySelector(".panel-nav")).toBeNull();
  });
  it("renders ranked highlighted cards with local favicon, source and open-tab badge", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    expect(p.document.querySelector(".find-open-badge")?.textContent).toBe("Open tab");
    expect(p.document.querySelector(".find-result-meta")?.textContent).toContain(
      "example.org · Example",
    );
    expect(p.document.querySelector(".find-snippet mark")?.textContent).toBe("invented");
    expect(p.document.querySelector(".find-snippet img")).toBeNull();
    const img = p.document.querySelector(".find-icon img") as unknown as HTMLImageElement;
    expect(img.src).toContain("chrome-extension://test/_favicon/");
    const fallback = p.document.querySelector(".find-icon span") as HTMLElement;
    expect(img.hidden).toBe(true);
    expect(fallback.hidden).toBe(false);
    img.dispatchEvent(new p.window.Event("load"));
    expect(img.hidden).toBe(false);
    expect(fallback.hidden).toBe(true);
    img.dispatchEvent(new p.window.Event("error"));
    expect(img.hidden).toBe(true);
    expect(fallback.hidden).toBe(false);
    img.dispatchEvent(new p.window.Event("load"));
    expect(img.hidden).toBe(false);
    expect(fallback.hidden).toBe(true);
    expect(p.document.getElementById("find-mode")?.hidden).toBe(true);
    expect(p.document.querySelector('label[for="find-query"]')).toBeNull();
    expect(p.input.getAttribute("aria-label")).toBe("Find in Omnesis");
  });
  it("shows a result's picture in place of its icon and asks for it once", async () => {
    const image = "data:image/jpeg;base64,aW52ZW50ZWQ=";
    let answer: string | null = null;
    const pictured = (id: string) => ({
      id,
      title: `Invented ${id}`,
      url: `https://example.org/${id}`,
      snippet: "",
      source: "Example",
    });
    const p = panel(
      {},
      {
        results: [{ ...pictured("photo"), preview: "/documents/photo/preview" }, pictured("plain")],
      },
    );
    const answerThumbnails = p.send.getMockImplementation()!;
    p.send.mockImplementation(async (message) =>
      (message as { type: string }).type === "find-thumbnail"
        ? ({ image: answer } as never)
        : answerThumbnails(message),
    );
    const asked = () =>
      p.send.mock.calls.filter(
        ([message]) => (message as { type: string }).type === "find-thumbnail",
      );
    const picture = () => p.document.querySelector(".find-thumbnail") as HTMLImageElement | null;

    await vi.waitFor(() => expect(asked()).toHaveLength(1));
    expect(asked()[0]![0]).toMatchObject({ resultId: "photo" });
    expect(picture()).toBeNull();
    expect(p.document.querySelector(".find-icon span")?.textContent).toBe("E");

    answer = image;
    p.input.value = "invented again";
    p.document
      .getElementById("find-form")!
      .dispatchEvent(new p.window.Event("submit", { cancelable: true, bubbles: true }));
    await vi.waitFor(() => expect(picture()).not.toBeNull());
    expect(asked()).toHaveLength(2);
    expect(picture()!.src).toBe(image);
    expect(picture()!.hidden).toBe(true);
    picture()!.dispatchEvent(new p.window.Event("load"));
    expect(picture()!.hidden).toBe(false);

    p.update({ openResults: [] });
    await vi.waitFor(() => expect(p.document.querySelector(".find-open-badge")).toBeNull());
    await vi.waitFor(() => expect(picture()?.hidden).toBe(false));
    expect(asked()).toHaveLength(2);
    expect(p.document.querySelectorAll(".find-thumbnail")).toHaveLength(1);
  });
  it("opens stable result identity with arrow/Enter and supports modified Enter", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    function key(key: string) {
      const event = new p.window.Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(event, { key });
      p.input.dispatchEvent(event);
    }
    key("ArrowDown");
    key("Enter");
    await vi.waitFor(() =>
      expect(p.send).toHaveBeenCalledWith({
        type: "find-result",
        resultId: "second",
        newCopy: false,
      }),
    );
    const modified = new p.window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(modified, { key: "Enter", ctrlKey: true });
    p.input.dispatchEvent(modified);
    await vi.waitFor(() =>
      expect(p.send).toHaveBeenCalledWith({
        type: "find-result",
        resultId: "second",
        newCopy: true,
      }),
    );
  });
  it("navigates results after focus moves from the search box to the page or agent output", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    for (const [target, key, expected] of [
      [p.document.body, "ArrowDown", "second"],
      [p.document.getElementById("find-agent")!, "ArrowUp", "first"],
      [p.document.querySelector(".find-result-open")!, "ArrowDown", "second"],
    ] as const) {
      const event = new p.window.Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(event, { key });
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(
        p.document.querySelector(".find-result.selected")?.getAttribute("data-result-id"),
      ).toBe(expected);
      expect(p.document.querySelectorAll(".find-result.selected")).toHaveLength(1);
    }
  });
  it("leaves arrow keys available in other editable controls", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    const field = p.document.createElement("textarea");
    p.document.body.appendChild(field);
    const event = new p.window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(event, { key: "ArrowDown" });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(p.document.querySelector(".find-result.selected")?.getAttribute("data-result-id")).toBe(
      "first",
    );
  });
  it.each(["button", "input", "result", "page"])(
    "reruns direct results in agent mode from the %s without opening a result",
    async (trigger) => {
      const p = panel();
      await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
      const button = p.document.getElementById("find-agent-search")!;
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(button.getAttribute("title")).toBe("Search with agent mode");
      if (trigger === "button") button.click();
      else {
        const target =
          trigger === "input"
            ? p.input
            : trigger === "result"
              ? p.document.querySelector(".find-result-open")!
              : p.document.body;
        const event = new p.window.Event("keydown", { bubbles: true, cancelable: true });
        Object.assign(event, { key: "Enter", shiftKey: true });
        target.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
      }
      await vi.waitFor(() =>
        expect(p.send).toHaveBeenCalledWith({
          type: "find-query",
          query: "invented",
          mode: "agentic",
          runId: expect.any(String),
        }),
      );
      expect(
        p.send.mock.calls.some(([message]) => (message as { type: string }).type === "find-result"),
      ).toBe(false);
    },
  );
  it("overrides a direct command and suppresses duplicate agent submissions", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    p.input.value = "/search invented";
    p.input.dispatchEvent(new p.window.Event("input"));
    const button = p.document.getElementById("find-agent-search")!;
    button.click();
    button.click();
    expect(
      p.send.mock.calls.filter(([message]) => (message as { type: string }).type === "find-query"),
    ).toEqual([
      [{ type: "find-query", query: "invented", mode: "agentic", runId: expect.any(String) }],
    ]);
    expect(p.input.value).toBe("invented");
  });
  it("allows retry after an agent request fails", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    const button = p.document.getElementById("find-agent-search")!;
    p.send.mockRejectedValueOnce(new Error("Gateway unavailable"));
    button.click();
    await vi.waitFor(() =>
      expect(p.document.getElementById("find-status")?.textContent).toBe("Gateway unavailable"),
    );
    expect(button.hasAttribute("disabled")).toBe(false);
    button.click();
    await vi.waitFor(() =>
      expect(
        p.send.mock.calls.filter(
          ([message]) => (message as { type: string }).type === "find-query",
        ),
      ).toHaveLength(2),
    );
  });
  it.each([false, true])(
    "does not rerun an already agentic query (requested=%s)",
    async (requested) => {
      const p = panel();
      await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
      p.update({ decision: { mode: "agentic", status: "decided", reason: "Research", requested } });
      const button = p.document.getElementById("find-agent-search")!;
      await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
      const event = new p.window.Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(event, { key: "Enter", shiftKey: true });
      p.input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(
        p.send.mock.calls.some(([message]) =>
          ["find-query", "find-result"].includes((message as { type: string }).type),
        ),
      ).toBe(false);
      p.input.value = "another invented query";
      p.input.dispatchEvent(new p.window.Event("input"));
      expect(button.hasAttribute("disabled")).toBe(false);
    },
  );
  it("disables agent search for empty input and while the current query runs", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    const button = p.document.getElementById("find-agent-search")!;
    p.update({ running: true });
    await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
    p.update({ running: false });
    await vi.waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    p.input.value = "   ";
    p.input.dispatchEvent(new p.window.Event("input"));
    expect(button.hasAttribute("disabled")).toBe(true);
    button.click();
    expect(
      p.send.mock.calls.some(([message]) => (message as { type: string }).type === "find-query"),
    ).toBe(false);
  });
  it.each([{ isComposing: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }])(
    "leaves modified/composing Shift+Enter alone (%j)",
    async (modifiers) => {
      const p = panel();
      await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
      const event = new p.window.Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(event, { key: "Enter", shiftKey: true, ...modifiers });
      p.input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(
        p.send.mock.calls.some(([message]) => (message as { type: string }).type === "find-query"),
      ).toBe(false);
    },
  );
  it("does not offer a search-more control", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    expect(p.document.getElementById("find-more")).toBeNull();
  });
  it("tracks a result focused with native tab before ctrl/command+enter", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    const copy = p.document.querySelectorAll(".find-result-open")[1]!;
    p.focus(copy);
    copy.dispatchEvent(new p.window.Event("focusin", { bubbles: true }));
    const event = new p.window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(event, { key: "Enter", ctrlKey: true });
    copy.dispatchEvent(event);
    await vi.waitFor(() =>
      expect(p.send).toHaveBeenCalledWith({
        type: "find-result",
        resultId: "second",
        newCopy: true,
      }),
    );
  });
  it("opens streamed results with Enter before the search request settles, never a previous search's", async () => {
    const p = panel(
      { initialQuery: "invented" },
      { resultsQuery: "invented", runId: "00000000-0000-4000-8000-000000000001" },
    );
    const original = p.send.getMockImplementation()!;
    let searchRun: string | undefined;
    p.send.mockImplementation(async (message: unknown) => {
      const msg = message as { type: string; runId?: string };
      if (msg.type !== "find-query") return original(message);
      searchRun = msg.runId;
      return new Promise<never>(() => undefined);
    });
    await vi.waitFor(() => expect(searchRun).toBeDefined());
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    function enter() {
      const event = new p.window.Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(event, { key: "Enter", ctrlKey: true });
      p.input.dispatchEvent(event);
      return event.defaultPrevented;
    }
    // The previous search's cards are still on screen while the new one starts.
    expect(enter()).toBe(false);
    expect(p.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: "find-result" }));
    // The new search's first cards arrive through storage while its request is still open.
    p.update({ runId: searchRun, running: true });
    await vi.waitFor(() => {
      expect(enter()).toBe(true);
      expect(p.send).toHaveBeenCalledWith({
        type: "find-result",
        resultId: "first",
        runId: searchRun,
        newCopy: true,
      });
    });
  });
  it("streams current decision/explanation/cards and hides stale decisions during a different typed query", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    p.update({
      running: true,
      decision: {
        mode: "agentic",
        status: "decided",
        reason: "A relationship requires investigation",
      },
      agentText: "I found an invented link.",
      activity: "search documents",
      tools: [
        { kind: "text", text: "I found an invented link." },
        {
          kind: "tool",
          toolCallId: "tool-1",
          tool: "search_documents",
          argsSummary: "Invented query",
        },
      ],
    });
    await vi.waitFor(() =>
      expect(p.document.getElementById("find-agent")?.textContent).toContain("invented link"),
    );
    expect(p.document.getElementById("find-cancel")).toBeNull();
    expect(p.document.getElementById("find-mode")?.hidden).toBe(false);
    expect(p.document.getElementById("find-mode")?.textContent).toContain(
      "Agentic mode auto enabled",
    );
    expect(p.document.getElementById("find-mode")?.textContent).not.toContain(
      "A relationship requires investigation",
    );
    expect(p.document.querySelectorAll("#find-mode-progress .agent-typing > span")).toHaveLength(3);
    expect(p.document.querySelector("#find-mode svg path")).not.toBeNull();
    expect(p.document.getElementById("find-status")?.hidden).toBe(true);
    expect(p.document.querySelector(".agent-ephemeral")?.textContent).toContain("Search");
    p.update({ running: false });
    await vi.waitFor(() =>
      expect(p.document.getElementById("find-mode-progress")?.hidden).toBe(true),
    );
    expect(p.document.getElementById("find-mode")?.hidden).toBe(false);
    p.input.value = "different";
    p.input.dispatchEvent(new p.window.Event("input"));
    expect(p.document.getElementById("find-mode")?.hidden).toBe(true);
    expect(p.document.getElementById("find-agent")?.hidden).toBe(true);
    expect(p.document.querySelectorAll(".agent-ephemeral")).toHaveLength(0);
    expect(p.document.querySelectorAll(".find-result")).toHaveLength(0);
    await vi.waitFor(() =>
      expect(p.send).toHaveBeenCalledWith({ type: "find-update", query: "different", mode: null }),
    );
  });
  it("preserves focus on a result link while live result updates render", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    const copy = p.document.querySelector(".find-result-open")!;
    p.focus(copy);
    // A browser's native button focus is modeled for newly rendered nodes.
    p.document.addEventListener("focus", (event) => p.focus(event.target as Element));
    const prototype = Object.getPrototypeOf(copy) as { focus?: () => void };
    const original = prototype.focus;
    prototype.focus = function (this: Element) {
      p.focus(this);
    };
    try {
      p.update({ running: true });
      await vi.waitFor(() => {
        expect(p.document.activeElement?.classList.contains("find-result-open")).toBe(true);
        expect(p.document.activeElement).not.toBe(copy);
      });
    } finally {
      prototype.focus = original;
    }
  });
  it("does not force scroll during stream renders but scrolls explicit keyboard selection", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    const row = p.document.querySelector(".find-result")!;
    const prototype = Object.getPrototypeOf(row) as { scrollIntoView?: () => void };
    const original = prototype.scrollIntoView,
      scroll = vi.fn();
    prototype.scrollIntoView = scroll;
    try {
      p.update({ running: true, agentText: "Invented progress" });
      await vi.waitFor(() => expect(p.document.querySelector(".find-result")).not.toBe(row));
      expect(scroll).not.toHaveBeenCalled();
      const event = new p.window.Event("keydown", { bubbles: true, cancelable: true });
      Object.assign(event, { key: "ArrowDown" });
      p.input.dispatchEvent(event);
      expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      prototype.scrollIntoView = original;
    }
  });
  it("does not offer unsupported features or persistently expose revoked results", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    p.update({ supported: false, enabled: false, results: [] });
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(0));
    expect(p.document.getElementById("find-form")?.hidden).toBe(true);
    expect(p.document.getElementById("find-form")?.hidden).toBe(true);
    expect((p.document.querySelector(".find-footer") as unknown as HTMLElement).hidden).toBe(true);
  });
  it("offers results immediately without an additional tab-access action", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    expect(p.document.getElementById("find-match-tabs")).toBeNull();
  });
  it("typing saves the query without starting a billed decision or agent turn", async () => {
    const p = panel();
    await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
    vi.useFakeTimers();
    p.input.value = "A new invented question";
    p.input.dispatchEvent(new p.window.Event("input"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(p.send).toHaveBeenCalledWith({
      type: "find-update",
      query: "A new invented question",
      mode: null,
    });
    expect(
      p.send.mock.calls.some(([message]) => (message as { type: string }).type === "find-query"),
    ).toBe(false);
    p.document
      .getElementById("find-form")!
      .dispatchEvent(new p.window.Event("submit", { cancelable: true }));
    await vi.advanceTimersByTimeAsync(0);
    expect(p.send).toHaveBeenCalledWith({
      type: "find-query",
      query: "A new invented question",
      mode: null,
      runId: expect.any(String),
    });
  });
  it("treats indexed HTML as text", () => {
    const { document } = parseHTML("<div id=snippet></div>");
    const snippet = document.getElementById("snippet")!;
    highlightFindText(
      document as unknown as Document,
      snippet as unknown as HTMLElement,
      "<script>invented</script>",
      "invented",
    );
    expect(snippet.querySelector("script")).toBeNull();
    expect(snippet.textContent).toBe("<script>invented</script>");
  });
  it("excludes routing commands from snippet highlighting", () => {
    const { document } = parseHTML("<p></p>");
    const target = document.querySelector("p")!;
    highlightFindText(
      document as unknown as Document,
      target as unknown as HTMLElement,
      "An agent wrote the search guide",
      "/agent guide",
    );
    expect([...target.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["guide"]);
  });
  it("highlights meaningful terms without highlighting every common function word", () => {
    const { document } = parseHTML("<div id='target'></div>");
    const target = document.getElementById("target")!;
    highlightFindText(
      document as unknown as Document,
      target as unknown as HTMLElement,
      "The project brief uses UI design",
      "the project brief UI",
    );
    expect([...target.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
      "project",
      "brief",
      "UI",
    ]);
  });
  describe("coming back to a search", () => {
    const sent = (p: ReturnType<typeof panel>, type: string) =>
      p.send.mock.calls
        .map(([message]) => message as { type: string; runId?: string })
        .filter((message) => message.type === type);

    it("names each search it starts so the page URL can return to it", async () => {
      const onSearch = vi.fn();
      const p = panel({ initialQuery: "invented guide", initialMode: "agentic", onSearch });
      await vi.waitFor(() => expect(sent(p, "find-query")).toHaveLength(1));
      const [query] = sent(p, "find-query");
      expect(onSearch).toHaveBeenCalledWith({
        query: "invented guide",
        mode: "agentic",
        runId: query!.runId,
      });
      p.document.querySelector<HTMLAnchorElement>(".find-result-open")!.click();
      await vi.waitFor(() => expect(sent(p, "find-result")).toHaveLength(1));
      expect(sent(p, "find-result")[0]).toMatchObject({ runId: query!.runId });
    });

    it("shows its earlier search on Back or reload without searching again", async () => {
      const onSearch = vi.fn();
      const p = panel(
        { initialQuery: "invented", runId: "earlier-run", onSearch },
        { runId: "earlier-run", mode: "agentic", query: "something newer" },
      );
      await vi.waitFor(() => expect(p.document.querySelectorAll(".find-result")).toHaveLength(2));
      expect(sent(p, "find-query")).toHaveLength(0);
      expect(onSearch).not.toHaveBeenCalled();
      expect(sent(p, "find-status")[0]).toMatchObject({ runId: "earlier-run" });
      expect(p.input.value).toBe("invented");
      p.update({ agentText: "A later update" });
      await vi.waitFor(() =>
        expect(sent(p, "find-view")[0]).toMatchObject({ runId: "earlier-run" }),
      );
    });

    it("asks before searching again when its earlier search is no longer saved", async () => {
      const p = panel(
        { initialQuery: "invented old question", runId: "forgotten-run" },
        { resultsQuery: "", results: [] },
      );
      await vi.waitFor(() =>
        expect(p.document.getElementById("find-status")?.textContent).toContain(
          "no longer saved in the browser",
        ),
      );
      expect(sent(p, "find-query")).toHaveLength(0);
      expect(p.input.value).toBe("invented old question");
      p.document
        .getElementById("find-form")!
        .dispatchEvent(new p.window.Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(sent(p, "find-query")).toHaveLength(1));
      expect(sent(p, "find-query")[0]!.runId).not.toBe("forgotten-run");
    });
  });
});
