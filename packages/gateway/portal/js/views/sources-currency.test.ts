// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SourceCurrencyView } from "@omnesis/types";

const api = vi.hoisted(() => ({
  getAdminSources: vi.fn(),
  getAdminSyncStatus: vi.fn(),
  getOverallStatus: vi.fn(),
  getIndexStats: vi.fn(),
  listDevices: vi.fn(),
  getSourceDescriptorsUnion: vi.fn(),
  getSourceDebug: vi.fn(),
  getSourceWatermark: vi.fn(),
  decideSourceWaiting: vi.fn(),
}));
vi.mock("../api.js", async (original) => ({ ...(await original<object>()), ...api }));
// @ts-expect-error — portal is plain JS without sibling declarations.
import { currencyLines } from "../components/source-currency.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { formatDateTime, formatTime } from "../lib/locale-format.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { SourcesView } from "./sources.js";

const EARLY = "2030-03-01T09:00:00.000Z";
const LATE = "2030-03-04T09:00:00.000Z";
const lines = (currency: SourceCurrencyView) => currencyLines(currency);

describe("what a source's dates say", () => {
  test("a source that vouched says what it is complete through, once", () => {
    const said = `Everything through ${formatDateTime(EARLY)}`;
    expect(
      lines({ standard: "vouched", vouchedThrough: EARLY, checkedThrough: EARLY }),
    ).toEqual({ dates: [said], note: null });
    expect(lines({ standard: "vouched", vouchedThrough: EARLY, checkedThrough: LATE })).toEqual({
      dates: [said, `Last looked ${formatDateTime(LATE)}`],
      note: null,
    });
  });

  test("looking is never presented as being complete", () => {
    const looked = [`Last looked ${formatDateTime(LATE)}`];
    const read = lines({ standard: "read", checkedThrough: LATE });
    expect(read.dates).toEqual(looked);
    expect(read.note).toContain("can’t prove that nothing is missing");
    const unconfirmed = lines({ standard: "vouched", checkedThrough: LATE });
    expect(unconfirmed.dates).toEqual(looked);
    expect(unconfirmed.note).toBe("No read has confirmed yet that everything arrived.");
  });

  test("a date of today is told by its time", () => {
    const now = new Date().toISOString();
    expect(lines({ standard: "read", checkedThrough: now }).dates).toEqual([
      `Last looked ${formatTime(now)}`,
    ]);
  });

  test("an older device, a first read and a device set aside each say so", () => {
    expect(lines({ standard: "clock" }).note).toContain("doesn’t report this yet");
    expect(lines({ standard: "read" }).note).toBe("No read has finished yet.");
    expect(lines({ standard: "read", checkedThrough: LATE, setAside: true }).note).toBe(
      "Omnesis is not waiting for this device.",
    );
  });
});

describe("the Sources page", () => {
  const phone = { id: "dev-phone", name: "Pocket", kind: "ios", online: false };
  const desk = { id: "dev-desk", name: "Studio desk", kind: "collector", online: true };
  const steps = {
    id: "steps:local",
    type: "steps",
    accountId: "local",
    deviceId: desk.id,
    members: [desk.id, phone.id],
    multiDeviceMode: "partitioned",
    enabled: true,
  };
  const quiet = {
    kind: "quiet-device",
    severity: "warning",
    title: "Is this device still in use?",
    actions: ["keep-waiting", "stop-waiting", "later-answer"],
  };
  const statusOf = (more: object = {}) => ({
    sourceId: steps.id,
    state: "synced",
    lastSyncAt: LATE,
    currency: { standard: "vouched", stopped: true },
    members: [
      {
        deviceId: desk.id,
        state: "synced",
        lastSyncAt: LATE,
        currency: { standard: "vouched", vouchedThrough: LATE, checkedThrough: LATE },
      },
      {
        deviceId: phone.id,
        state: "synced",
        lastSyncAt: EARLY,
        currency: { standard: "clock", stopped: true, quiet: true },
        notices: [quiet],
      },
    ],
    ...more,
  });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let host: Element;

  beforeEach(() => {
    vi.clearAllMocks();
    const { document, window } = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(window, {
      innerWidth: 1200,
      innerHeight: 800,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    window.HTMLElement.prototype.getBoundingClientRect = () =>
      ({ top: 0, bottom: 20, left: 0, right: 20, width: 20, height: 20 }) as DOMRect;
    const store = { getItem: () => null, setItem() {}, removeItem() {} };
    for (const [key, value] of Object.entries({
      document,
      window,
      Node: window.Node,
      HTMLElement: window.HTMLElement,
      localStorage: store,
    })) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
    host = document.querySelector("#root")!;
    api.getAdminSources.mockResolvedValue({ items: [steps] });
    api.getAdminSyncStatus.mockResolvedValue({ items: [statusOf()] });
    api.getOverallStatus.mockResolvedValue({ documents: { total: 0, bySource: {} } });
    api.getIndexStats.mockResolvedValue(null);
    api.listDevices.mockResolvedValue({ items: [desk, phone] });
    api.getSourceDescriptorsUnion.mockResolvedValue({ items: [] });
    api.getSourceDebug.mockResolvedValue({});
    api.decideSourceWaiting.mockResolvedValue({ ok: true });
  });

  afterEach(async () => {
    await act(() => render(null, host));
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const open = async () => {
    await act(async () => render(h(SourcesView, {}), host));
    await vi.waitFor(() => expect(host.querySelector(".source-row-v2")).not.toBeNull());
  };
  const click = (element: Element | null | undefined) =>
    act(async () => (element as HTMLElement).click());
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const openDebug = async () => {
    await click(host.querySelector(".source-action-trigger"));
    await click(
      [...document.querySelectorAll(".source-action-item")].find((b) => /debug/i.test(b.textContent)),
    );
    await vi.waitFor(() => expect(host.querySelector(".source-currency")).not.toBeNull());
    return host.querySelector(".source-currency")!;
  };

  test("a stopped source does not look healthy, nor does the device that stopped", async () => {
    await open();
    expect(host.querySelector(".source-row-v2")!.classList.contains("state-behind")).toBe(true);
    expect(host.querySelector(".source-state-cell")!.textContent).toContain("may be behind");
    const [first, second] = host.querySelectorAll(".source-device-member-status");
    expect(first!.classList.contains("tone-muted")).toBe(true);
    expect(second!.classList.contains("tone-warn")).toBe(true);
  });

  test("a source's row says through when it is complete, and nothing without a date", async () => {
    await open();
    expect(host.querySelector(".source-row-v2 .source-currency-line")).toBeNull();
    await act(async () => render(null, host));
    const currency = { standard: "vouched", vouchedThrough: EARLY, checkedThrough: LATE };
    api.getAdminSyncStatus.mockResolvedValue({ items: [statusOf({ currency })] });
    await open();
    expect(host.querySelector(".source-row-v2 .source-currency-line")!.textContent).toBe(
      `Everything through ${formatDateTime(EARLY)}`,
    );
  });

  test("the owner answers about a quiet device in its notice, then the page refreshes", async () => {
    await open();
    await click(host.querySelector(".source-notice-trigger"));
    expect(host.querySelectorAll(".source-notice-entry-actions button")).toHaveLength(2);
    api.getAdminSyncStatus.mockResolvedValue({ items: [statusOf({ members: undefined })] });
    await click(button("Stop waiting"));
    await vi.waitFor(() => expect(host.querySelector(".source-notice-popover")).toBeNull());
    expect(api.decideSourceWaiting).toHaveBeenCalledExactlyOnceWith(
      steps.id,
      phone.id,
      "stop-waiting",
    );
  });

  test("the detail says how current each device's part is", async () => {
    await open();
    const section = await openDebug();
    expect(section.querySelector("h4")!.textContent).toBe("How current is it");
    const parts = [...section.querySelectorAll(".source-currency-device")].map(
      (part) => part.textContent,
    );
    expect(parts[0]).toContain(`Studio deskEverything through ${formatDateTime(LATE)}`);
    expect(parts[1]).toContain("PocketThe version of Omnesis on this device");
    expect(api.getSourceWatermark).not.toHaveBeenCalled();
  });

  test("an older gateway's record of the last sync is shown in plain words", async () => {
    api.getAdminSyncStatus.mockResolvedValue({
      items: [statusOf({ currency: undefined, members: undefined })],
    });
    api.getSourceWatermark.mockResolvedValue({
      items: [
        { guarantee: "best-effort-scan", generation: 7, observedAt: EARLY, committedAt: LATE },
      ],
    });
    await open();
    expect(host.querySelector(".source-row-v2")!.classList.contains("state-synced")).toBe(true);
    const text = (await openDebug()).textContent;
    expect(text).toContain(`Last looked ${formatDateTime(EARLY)}`);
    expect(text).toContain("it can’t prove that nothing is missing");
    expect(text).not.toMatch(/watermark|generation|best-effort/i);
  });
});
