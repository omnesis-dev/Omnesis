// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const router = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("../lib/router.js", () => router);
// @ts-expect-error — portal modules are plain JS.
import { ApprovalsView } from "../views/approvals.js";
// @ts-expect-error — portal modules are plain JS.
import { WaitingApprovals } from "./waiting-approvals.js";

let host: HTMLElement;
beforeEach(() => {
  const parsed = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = parsed.document.querySelector("main") as unknown as HTMLElement;
  router.navigate.mockReset();
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});

type Waiting = {
  devices?: string[];
  access?: number;
  answers?: number;
  watches?: { count: number; watchId?: string | null; instructionChanges?: number; taskConfirmations?: number };
};
const attention = ({ devices = [], access = 0, answers = 0, watches }: Waiting = {}) => ({
  devices: { cloud: devices.map((requestId) => ({ requestId })), tailscale: [], count: devices.length },
  access: { count: access },
  answers: { count: answers },
  watches: { watchId: null, instructionChanges: 0, taskConfirmations: 0, ...(watches ?? { count: 0 }) },
});

async function strip(waiting: Waiting, route: Record<string, unknown> = { view: "search" }) {
  await act(async () => render(h(WaitingApprovals, { attention: attention(waiting), route }), host));
  const section = host.querySelector(".approvals-strip");
  return section && {
    text: section.querySelector(".access-pending-client")?.textContent,
    review: section.querySelector("button") as HTMLButtonElement,
  };
}

test("nothing waiting: no strip and nothing announced", async () => {
  expect(await strip({})).toBeNull();
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe("");
});

test("one kind is one line that opens it, and is announced", async () => {
  const shown = await strip({ devices: ["a"] });
  expect(shown?.text).toBe("A device is waiting for your approval to pair to this gateway.");
  expect(host.querySelector('[aria-live="polite"]')?.textContent).toBe(shown?.text);
  expect(shown?.review.textContent?.trim()).toBe("Review");
  await act(async () => shown?.review.click());
  expect(router.navigate).toHaveBeenCalledExactlyOnceWith("/portal/settings/devices?request=a");
});

test("several kinds share one strip that opens the page listing them", async () => {
  const shown = await strip({ access: 1, answers: 2, watches: { count: 1, watchId: "a/b" } });
  expect(host.querySelectorAll(".access-pending-item")).toHaveLength(1);
  expect(shown?.text).toBe("4 approvals are waiting for you.");
  await act(async () => shown?.review.click());
  expect(router.navigate).toHaveBeenCalledExactlyOnceWith("/portal/approvals");
});

test("a page that already shows what waits has no strip for it", async () => {
  const everything = { devices: ["a"], access: 1, answers: 1, watches: { count: 1, watchId: "a/b" } };
  expect(await strip(everything, { view: "approvals" })).toBeNull();
  expect(await strip({ devices: ["a"] }, { view: "settings", tab: "devices" })).toBeNull();
  expect(await strip({ access: 1 }, { view: "settings", tab: "access" })).toBeNull();
  expect(await strip({ answers: 1 }, { view: "privacy" })).toBeNull();
  expect(await strip({ answers: 1 }, { view: "privacy", conversationId: "c" })).not.toBeNull();
  expect(await strip({ watches: everything.watches }, { view: "watches", watchId: "a/b" })).toBeNull();
  expect(await strip({ watches: everything.watches }, { view: "watches", watchId: "other" })).not.toBeNull();
  // Only the other kind is left to say.
  expect((await strip({ access: 1, answers: 2 }, { view: "privacy" }))?.text)
    .toBe("An agent is waiting for your approval to connect.");
});

test("a waiting Claude task counts as shown only where it is confirmed", async () => {
  const task = { watches: { count: 1, watchId: "a/b", taskConfirmations: 1 } };
  expect(await strip(task, { view: "watches", watchId: "a/b", watchTab: "delivery" })).toBeNull();
  const shown = await strip(task, { view: "watches", watchId: "a/b", watchTab: "activity" });
  await act(async () => shown?.review.click());
  expect(router.navigate).toHaveBeenCalledExactlyOnceWith("/portal/watches/a%2Fb/delivery");
});

test("the Approvals waiting page has one row per kind, each opening the page that decides it", async () => {
  const waiting = attention({ devices: ["a", "b"], answers: 3 });
  await act(async () => render(h(ApprovalsView, { attention: waiting }), host));
  expect(host.querySelector("h1")?.textContent).toBe("Approvals waiting");
  expect([...host.querySelectorAll("a.approvals-row")].map((row) => [
    row.querySelector(".approvals-row-label")?.textContent,
    row.querySelector(".approvals-count")?.textContent,
    row.getAttribute("href"),
  ])).toEqual([
    ["Devices asking to join", "2", "/portal/settings/devices"],
    ["Answers to review", "3", "/portal/audit"],
  ]);
  await act(async () => render(h(ApprovalsView, { attention: attention() }), host));
  expect(host.querySelector(".approvals-list")).toBeNull();
  expect(host.textContent).toContain("Nothing is waiting for you");
});

test("the Approvals waiting page says when a list could not be read, and never that nothing waits", async () => {
  const unread = "Some requests could not be checked. Omnesis keeps trying.";
  const none = attention();
  await act(async () => render(h(ApprovalsView, { attention: { ...none, access: { ...none.access, failed: true } } }), host));
  expect(host.querySelector('[role="status"]')?.textContent).toBe(unread);
  expect(host.textContent).not.toContain("Nothing is waiting for you");
  const some = attention({ answers: 3 });
  await act(async () => render(h(ApprovalsView, { attention: { ...some, devices: { ...some.devices, failed: true } } }), host));
  expect(host.textContent).toContain(unread);
  expect(host.querySelectorAll("a.approvals-row")).toHaveLength(1);
  await act(async () => render(h(ApprovalsView, { attention: some }), host));
  expect(host.querySelector('[role="status"]')).toBeNull();
});
