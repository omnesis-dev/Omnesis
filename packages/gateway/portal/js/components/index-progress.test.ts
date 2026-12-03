// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { PctBar } from "./index-hero.js";

afterEach(() => { vi.unstubAllGlobals(); });
for (const pct of [0, 10, 50, 90, 100]) {
  test(`${pct}% keeps one announced label and clips the contrasting copy to the fill`, () => {
    const { document, window } = parseHTML("<html><body><div id='test'></div></body></html>");
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", window);
    const host = document.querySelector("#test") as unknown as HTMLElement;
    render(h(PctBar, { pct }), host);
    const text = host.querySelector(".index-pctbar-label")!;
    const fillText = host.querySelector(".index-pctbar-fill-label")!;
    expect(text.textContent).toBe(`${pct}%`);
    expect(text.getAttribute("aria-hidden")).toBeNull();
    expect(fillText.textContent).toBe(text.textContent);
    expect(fillText.getAttribute("aria-hidden")).toBe("true");
    expect(fillText.getAttribute("style")).toContain(`inset(0 ${100-pct}% 0 0)`);
    act(() => render(null, host));
  });
}
