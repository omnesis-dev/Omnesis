// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// @ts-nocheck — browser-only presentation module.
// A sync pass in flight on the Sources page: what each shape of `progress`
// shows, and that the phase a source sends reaches the page only as text.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SyncProgress, fmtCount, syncProgressModel } from "./sync-progress.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("syncProgressModel", () => {
  test("a known total with a phase: the phase, then the count", () => {
    const model = syncProgressModel({ phase: "Checking your library", processed: 2340, total: 5787 });
    expect(model.kind).toBe("determinate");
    expect(model.label).toBe("Checking your library · 2,340 of 5,787");
    expect(model.pct).toBeCloseTo(40.43, 1);
    expect(model.title).toBe("40% (2,340 of 5,787)");
  });

  test("a known total without a phase: the count alone", () => {
    const model = syncProgressModel({ processed: 10, total: 146246 });
    expect(model).toMatchObject({ kind: "determinate", label: "10 of 146,246" });
  });

  test("a blank phase is no phase", () => {
    expect(syncProgressModel({ phase: "   ", processed: 1, total: 2 }).label).toBe("1 of 2");
  });

  test("a collector's code is no step, and a phone's own words win over its key", () => {
    expect(syncProgressModel({ phase: "bootstrap", processed: 900, total: 10000 }).label).toBe(
      "900 of 10,000",
    );
    expect(syncProgressModel({ phase: "edit-sweep" }).label).toBe("Starting…");
    expect(
      syncProgressModel({ phase: "library", message: "Checking your library", processed: 3 }).label,
    ).toBe("Checking your library · 3 so far");
  });

  test("a count past its total fills the bar and no further", () => {
    expect(syncProgressModel({ processed: 12, total: 10 }).pct).toBe(100);
  });

  test("a percentage alone draws the bar and names the percentage", () => {
    const model = syncProgressModel({ phase: "Fetching messages", percentComplete: 41.6 });
    expect(model).toMatchObject({ kind: "determinate", pct: 41.6, label: "Fetching messages · 42%" });
  });

  test("items counted with no total: a running count", () => {
    expect(syncProgressModel({ processed: 1204 })).toMatchObject({ kind: "count", label: "1,204 so far" });
    expect(syncProgressModel({ phase: "Fetching messages", processed: 1204 }).label).toBe(
      "Fetching messages · 1,204 so far",
    );
  });

  test("nothing counted yet: starting, with the phase when there is one", () => {
    expect(syncProgressModel(undefined)).toMatchObject({ kind: "starting", label: "Starting…" });
    expect(syncProgressModel({})).toMatchObject({ kind: "starting", label: "Starting…" });
    expect(syncProgressModel({ processed: 0 })).toMatchObject({ kind: "starting", label: "Starting…" });
    expect(syncProgressModel({ processed: 5, total: 0 }).kind).toBe("count");
    expect(syncProgressModel({ phase: "Checking your library" })).toMatchObject({
      kind: "starting",
      label: "Checking your library",
    });
  });

  test("a zero count against a known total is still determinate", () => {
    expect(syncProgressModel({ processed: 0, total: 5787 })).toMatchObject({
      kind: "determinate",
      pct: 0,
      label: "0 of 5,787",
    });
  });

  test("malformed counts are ignored rather than shown", () => {
    expect(syncProgressModel({ processed: "12", total: -1 }).kind).toBe("starting");
    expect(syncProgressModel({ processed: Number.NaN, total: 10 }).kind).toBe("starting");
  });
});

describe("fmtCount", () => {
  test("groups thousands", () => {
    expect(fmtCount(0)).toBe("0");
    expect(fmtCount(999)).toBe("999");
    expect(fmtCount(1204)).toBe("1,204");
    expect(fmtCount(146246)).toBe("146,246");
    expect(fmtCount(1234567)).toBe("1,234,567");
  });
});

describe("SyncProgress", () => {
  async function mount(model: unknown, slim = false) {
    const { window } = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("window", window);
    vi.stubGlobal("document", window.document);
    const host = window.document.querySelector("main");
    await act(() => render(h(SyncProgress, { model, slim }), host));
    return host;
  }

  test("a determinate pass fills the bar to its fraction beside its label", async () => {
    const host = await mount(syncProgressModel({ phase: "Fetching messages", processed: 250, total: 1000 }));
    const bar = host.querySelector(".index-pctbar");
    expect(bar.getAttribute("class")).toContain("partial");
    expect(bar.getAttribute("aria-valuenow")).toBe("25");
    expect(host.querySelector(".index-pctbar-fill").getAttribute("style")).toBe("width: 25%");
    expect(host.querySelector(".source-progress-text").textContent).toBe("Fetching messages · 250 of 1,000");
  });

  test("a pass with no fraction draws the sliding bar and no width", async () => {
    const host = await mount(syncProgressModel({}));
    const bar = host.querySelector(".index-pctbar");
    expect(bar.getAttribute("class")).toContain("indeterminate");
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(host.querySelector(".index-pctbar-fill").hasAttribute("style")).toBe(false);
    expect(host.querySelector(".source-progress-text").textContent).toBe("Starting…");
  });

  test("a running count is indeterminate too", async () => {
    const host = await mount(syncProgressModel({ processed: 1204 }));
    expect(host.querySelector(".index-pctbar").getAttribute("class")).toContain("indeterminate");
    expect(host.querySelector(".source-progress-text").textContent).toBe("1,204 so far");
  });

  test("the slim variant marks itself for a member's line", async () => {
    const host = await mount(syncProgressModel({ processed: 1, total: 2 }), true);
    expect(host.querySelector(".source-progress").getAttribute("class")).toContain("source-progress-slim");
  });

  test("a step is rendered as text, never as markup", async () => {
    const message = '<img src=x onerror="alert(1)"><b>Fetching</b>';
    const host = await mount(syncProgressModel({ message, processed: 3, total: 9 }));
    expect(host.querySelector("img")).toBeNull();
    expect(host.querySelector("b")).toBeNull();
    expect(host.querySelector(".source-progress-text").textContent).toBe(`${message} · 3 of 9`);
  });

  test("nothing to show renders nothing", async () => {
    const host = await mount(null);
    expect(host.innerHTML).toBe("");
  });
});
