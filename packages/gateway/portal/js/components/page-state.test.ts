// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are authored JavaScript.
import { PageState } from "./page-state.js";
let host: HTMLElement;
beforeEach(() => {
  const parsed = parseHTML("<html><body><div id='root'></div></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = document.querySelector("#root") as HTMLElement;
});
afterEach(async () => { await act(() => render(null, host)); vi.unstubAllGlobals(); });
test("loading is announced without presenting a false empty state", async () => {
  await act(async () => render(h(PageState, { loading: true, message: "Loading people…" }), host));
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Loading people");
  expect(host.querySelector("h2")).toBeNull();
});
test("failure offers local recovery and keeps diagnostics under disclosure", async () => {
  const retry = vi.fn();
  await act(async () => render(h(PageState, { error: new Error("503 fictional diagnostic"), title: "Couldn't load people", message: "Try the connection again.", onRetry: retry }), host));
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.querySelector("details")?.hasAttribute("open")).toBe(false);
  expect(host.querySelector("pre")?.textContent).toContain("503");
  await act(async () => (host.querySelector("button") as HTMLButtonElement).click());
  expect(retry).toHaveBeenCalledOnce();
});
