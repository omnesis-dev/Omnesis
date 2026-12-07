// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// The answer exchange about a watch firing, on its Audit row and its page. All
// fixture data is invented.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../api.js", () => ({ getWatchV2Watch: vi.fn() }));

// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { getWatchV2Watch } from "../../api.js";
import {
  ExchangeWatchFiring,
  exchangeWatchFiring,
  watchFiringHref,
  // @ts-expect-error — portal modules are plain JS without sibling declarations.
} from "./watch-firing-link.js";
// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { PrivacyFeedRow } from "./activity.js";

const LINK = { firingId: "firing-1", subscriptionId: "sub-1", watchId: "watch-1" };
const EXCHANGE = {
  taskId: "task-1",
  conversationId: "conv-1",
  question: "What did this watch firing see?",
  outcome: "shared",
  status: "completed",
  createdAt: Date.parse("2026-12-01T10:00:00Z"),
  externalAgent: { displayName: "Maya's assistant", narrativeName: "Maya's assistant" },
  watchFiring: LINK,
};

describe("which firing an exchange is about", () => {
  test("names a firing only when it carries the ids a link needs", () => {
    expect(exchangeWatchFiring(EXCHANGE)).toEqual(LINK);
    expect(exchangeWatchFiring({ watchFiring: { ...LINK, watchId: null } })).toEqual({ ...LINK, watchId: null });
    expect(exchangeWatchFiring({ watchFiring: null })).toBeNull();
    expect(exchangeWatchFiring({})).toBeNull();
    expect(exchangeWatchFiring({ watchFiring: { firingId: "f", subscriptionId: "" } })).toBeNull();
    expect(watchFiringHref({ subscriptionId: "sub/1", firingId: "f 1" })).toBe("/portal/watches/sub%2F1/firings/f%201");
  });
});

describe("rendered", () => {
  let container: HTMLElement;
  beforeEach(() => {
    const { document, window } = parseHTML("<!DOCTYPE html><html><body></body></html>");
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", window);
    container = document.createElement("div");
    document.body.appendChild(container);
    vi.mocked(getWatchV2Watch).mockReset();
  });
  afterEach(() => {
    act(() => render(null, container));
    vi.unstubAllGlobals();
  });

  async function mount(node: unknown) {
    await act(async () => {
      render(node as never, container);
    });
    await act(async () => {
      await Promise.resolve();
    });
  }

  test("the Answer row stays one link and says, quietly, that it was about a watch firing", async () => {
    await mount(h(PrivacyFeedRow, { exchange: EXCHANGE }));
    const row = container.querySelector("a.privacy-feed-row");
    expect(row?.querySelector(".privacy-feed-watch-firing")?.textContent).toBe("About a watch firing");
    expect(row?.querySelectorAll("a")).toHaveLength(0);
    await mount(h(PrivacyFeedRow, { exchange: { ...EXCHANGE, watchFiring: undefined } }));
    expect(container.querySelector(".privacy-feed-watch-firing")).toBeNull();
  });

  test("the exchange's page names the watch and links its firing", async () => {
    vi.mocked(getWatchV2Watch).mockResolvedValue({
      watch: { id: "watch-1", name: "supplier-delay", status: "active", request: "tell me when a supplier says a shipment will be late" },
    });
    await mount(h(ExchangeWatchFiring, { exchange: EXCHANGE }));
    expect(getWatchV2Watch).toHaveBeenCalledWith("watch-1");
    expect(container.textContent).toContain("About the “tell me when a supplier says a shipment will be late” firing");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/portal/watches/watch-1/firings/firing-1?record=sub-1");
  });

  test("without a watch to read, or when it cannot be read, it still links the firing", async () => {
    await mount(h(ExchangeWatchFiring, { exchange: { ...EXCHANGE, watchFiring: { ...LINK, watchId: null } } }));
    expect(getWatchV2Watch).not.toHaveBeenCalled();
    expect(container.textContent).toContain("About a watch firing");
    expect(container.querySelector("a")?.textContent).toBe("Open firing");

    vi.mocked(getWatchV2Watch).mockRejectedValue(new Error("GET → 404"));
    await mount(h(ExchangeWatchFiring, { exchange: { ...EXCHANGE, taskId: "task-2" } }));
    expect(container.textContent).toContain("About a watch firing");
  });
});
