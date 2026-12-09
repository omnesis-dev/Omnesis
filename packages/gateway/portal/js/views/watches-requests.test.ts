// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// Pinned requests on the watches page follow the gateway's signals. All
// fixture data is invented.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({
  listSubscriptionApprovals: vi.fn(),
  listWatchV2Watches: vi.fn(),
  getWatchV2Watch: vi.fn(),
  getPrivacySubscription: vi.fn(),
  restampWatchV2Watches: vi.fn(),
  getStatus: vi.fn(),
  listWatchAgentRequests: vi.fn(),
}));
const signals = vi.hoisted(() => ({ emit: (_topic: string | null) => {}, setHealthy: (_healthy: boolean) => {} }));
vi.mock("../api.js", () => api);
vi.mock("../lib/portal-signals.js", async (importOriginal) =>
  (await import("../lib/portal-signals-fake.js")).mockPortalSignals(await importOriginal(), signals));

// @ts-expect-error — portal is plain JS without sibling declarations.
import { WatchesView } from "./watches.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { agentWatchRequestHref } from "./watches/requests.js";

const request = (id: string) => ({
  id,
  subscriptionId: `subscription-${id}`,
  integration: { displayName: "Fictional agent", source: "token" },
  status: "pending",
  interpretedCondition: { summary: "A fictional project update asks for a decision", pushDetail: "existence" },
  revision: 1,
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_003_600_000,
});

let host: HTMLElement;
beforeEach(() => {
  const parsed = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", parsed.document);
  vi.stubGlobal("window", parsed.window);
  host = parsed.document.querySelector("main") as unknown as HTMLElement;
  api.listWatchAgentRequests.mockReset().mockResolvedValue({ requests: [] });
  api.getStatus.mockReset().mockResolvedValue({ watchCompiler: { modelAssigned: true } });
  api.listWatchV2Watches.mockReset().mockResolvedValue({ watches: [] });
  api.listSubscriptionApprovals.mockReset().mockResolvedValue({ approvals: [], nextCursor: null, totalCount: 0 });
  api.restampWatchV2Watches.mockReset();
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 4; i += 1) await act(async () => { await Promise.resolve(); });
}

test("a watch request signalled by the gateway is pinned without a reload, and leaves once decided", async () => {
  await act(async () => render(h(WatchesView, {}), host));
  await settle();
  expect(host.querySelectorAll(".privacy-approval-row")).toHaveLength(0);

  api.listSubscriptionApprovals.mockResolvedValue({ approvals: [request("w1")], nextCursor: null, totalCount: 1 });
  signals.emit("answers");
  await settle();
  expect(api.listSubscriptionApprovals).toHaveBeenCalledTimes(1);

  signals.emit("watches");
  await settle();
  expect(api.listSubscriptionApprovals).toHaveBeenCalledTimes(2);
  expect(api.listSubscriptionApprovals).toHaveBeenLastCalledWith({ status: "pending", limit: 50 });
  expect(host.querySelectorAll(".privacy-approval-row")).toHaveLength(1);
  expect(host.textContent).not.toContain("Loading watches");

  api.listSubscriptionApprovals.mockResolvedValue({ approvals: [], nextCursor: null, totalCount: 0 });
  signals.emit(null);
  await settle();
  expect(host.querySelectorAll(".privacy-approval-row")).toHaveLength(0);
});

test("re-stamps all drifted watches from the list banner and refreshes the list", async () => {
  const drifted = {
    id: "watch-drifted-example",
    name: "drifted-example",
    status: "paused",
    stoppedCause: "drifted",
    note: "the ontology it reads has changed: re-stamp it to accept the surface it now reads",
    request: "notify me when an invoice arrives",
    firings: 0,
    addedAt: "2026-05-01T09:00:00.000Z",
    fromSeq: 10,
  };
  api.listWatchV2Watches
    .mockResolvedValueOnce({ watches: [drifted] })
    .mockResolvedValueOnce({
      watches: [{ ...drifted, status: "active", stoppedCause: null, note: null }],
    });
  api.restampWatchV2Watches.mockResolvedValue({
    fingerprint: "next-fingerprint",
    restamped: [{ id: drifted.id, name: drifted.name, resumed: true }],
    refused: [],
    skipped: [],
  });

  await act(async () => render(h(WatchesView, {}), host));
  await settle();

  expect(host.textContent).toContain("1 watch is paused because the ontology it reads changed.");
  const button = [...host.querySelectorAll("button")].find(
    (node) => node.textContent?.trim() === "Re-stamp all",
  ) as HTMLButtonElement | undefined;
  expect(button).toBeDefined();

  await act(async () => {
    button!.click();
  });
  await settle();

  expect(api.restampWatchV2Watches).toHaveBeenCalledTimes(1);
  expect(api.listWatchV2Watches).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Re-stamped 1 watch (1 resumed).");
  expect(host.textContent).not.toContain("Re-stamp all");
});

test("says new watches cannot compile while neither compiler nor Agent can run", async () => {
  api.getStatus.mockResolvedValue({ watchCompiler: { modelAssigned: false }, brain: { modelAssigned: true } });
  await act(async () => render(h(WatchesView, {}), host));
  await settle();
  const notice = host.querySelector(".privacy-banner.warning");
  expect(notice?.textContent).toContain("can't compile new watches");
  expect(notice?.querySelector("a")?.getAttribute("href")).toBe("/portal/settings/models");
});

test("shows no compile notice while the model can run", async () => {
  await act(async () => render(h(WatchesView, {}), host));
  await settle();
  expect(host.querySelector(".privacy-banner.warning")).toBeNull();
});

test("pins an agent's request while it compiles, opening the page its watch will have", async () => {
  api.listWatchAgentRequests.mockResolvedValue({
    requests: [
      {
        id: "req-1",
        watchId: "watch-1",
        status: "compiling",
        condition: "A fictional parcel ships.",
        externalAgent: { displayName: "Assistant", narrativeName: "Assistant" },
        startedAt: Date.now() - 5_000,
        compileRunId: null,
        refusals: [],
      },
      {
        id: "run_refused",
        status: "refused",
        condition: "An email from a fictional supplier arrives.",
        externalAgent: { displayName: "Assistant", narrativeName: "Assistant" },
        startedAt: Date.now() - 60_000,
        compileRunId: "run_refused",
        refusals: [{ code: "ambiguous_request", sentence: "The request is ambiguous." }],
      },
    ],
  });
  await act(async () => render(h(WatchesView, {}), host));
  await settle();
  const text = host.textContent ?? "";
  expect(text).toContain("Assistant asked for a watch");
  expect(text).toContain("A fictional parcel ships.");
  expect(text).not.toContain("could not be compiled");
  const past = [...host.querySelectorAll("button")].find((node) => node.textContent?.startsWith("Past ("));
  expect(past).toBeDefined();
  await act(async () => { (past as HTMLButtonElement).click(); });
  await settle();
  expect(host.textContent).toContain("could not be compiled");
  const links = [...host.querySelectorAll("a.privacy-approval-row")].map((a) => a.getAttribute("href"));
  expect(links).toContain("/portal/watches/compiles/run_refused");
  // The compiling request opens its watch's page, where the compile is followed.
  expect(links).toContain("/portal/watches/watch-1");
});

test("a request the compiler named leads with that name, with the request beneath it", async () => {
  api.listWatchAgentRequests.mockResolvedValue({
    requests: [
      {
        id: "req-3",
        watchId: "watch-3",
        status: "compiling",
        label: "Parcel shipped",
        condition: "A fictional parcel ships.",
        externalAgent: { displayName: "Assistant", narrativeName: "Assistant" },
        startedAt: Date.now() - 5_000,
        compileRunId: null,
        refusals: [],
      },
    ],
  });
  await act(async () => render(h(WatchesView, {}), host));
  await settle();
  expect(host.querySelector(".watch-row-name")?.textContent).toBe("Parcel shipped");
  expect(host.querySelector(".watch-row-request")?.textContent).toBe("A fictional parcel ships.");
});

test("a compiling request from a gateway that names no watch still opens, by the request's id", () => {
  expect(agentWatchRequestHref({ id: "req-2", status: "compiling" })).toBe("/portal/watches/req-2");
  expect(agentWatchRequestHref({ id: "req-2", watchId: "watch-2", status: "compiling" })).toBe("/portal/watches/watch-2");
  expect(agentWatchRequestHref({ id: "run_1", status: "failed", compileRunId: "run_1" })).toBe("/portal/watches/compiles/run_1");
});
