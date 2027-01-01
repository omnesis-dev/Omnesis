// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/** The gateway has answered what the page asked it. */
const answered = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve))));

/** A gateway that lists no address, so the page's own is all there is. */
const { NO_PLAN } = vi.hoisted(() => ({
  NO_PLAN: { platform: null, addresses: [], recommendedUrl: null, awayFromHome: null },
}));

const apiMocks = vi.hoisted(() => ({
  buildPairQrPayload: vi.fn(),
  getPairAddresses: vi.fn(async (): Promise<unknown> => NO_PLAN),
  fleetUpdateTarget: vi.fn(async () => ({ targetVersion: null })),
  forgetDevice: vi.fn(),
  getDeviceForgetImpact: vi.fn(async () => ({ sources: [], fingerprint: "fictional-impact" })),
  getFleetDoctor: vi.fn(async () => ({ devices: [] })),
  getDoctorReport: vi.fn(),
  listDevices: vi.fn(async () => ({ items: [] })),
  getAccessOverview: vi.fn(async () => ({ levels: [] })),
  getWebCapturePolicy: vi.fn(async () => ({ screenshots: { enabled: false } })),
  listTokens: vi.fn(async () => ({ items: [] })),
  setDeviceAccessLevel: vi.fn(),
  pairDevice: vi.fn(),
  requestFleetDoctor: vi.fn(async () => ({ devices: [] })),
  requestFleetUpdate: vi.fn(),
  revokeDevice: vi.fn(),
  revokeTokenById: vi.fn(),
  whoami: vi.fn(async () => ({ deviceId: null })),
  withdrawRelayPushConsent: vi.fn(),
}));

vi.mock("../api.js", () => apiMocks);

const routerMocks = vi.hoisted(() => ({ replaceRoute: vi.fn() }));
vi.mock("../lib/router.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  replaceRoute: routerMocks.replaceRoute,
}));

// @ts-expect-error — portal is plain JS without sibling declarations.
import { APP_STORE_URL, TESTFLIGHT_URL } from "../lib/ios-links.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import { ANDROID_OPT_IN_URL, ANDROID_PLAY_URL, ANDROID_TESTER_GROUP_URL } from "../lib/android-links.js";
// @ts-expect-error — portal is plain JS without sibling declarations.
import {
  agentConnectCommands,
  DeviceCard,
  DeviceHealth,
  DeviceRevocationImpact,
  DevicesView,
  deviceCorpusCredentialImpact,
  deviceKinds,
  notificationTransportLabel,
  PairInstructions,
  resolvePairKindRequest,
  updatableDevices,
  updateChip,
  versionChip,
} from "./devices.js";

const healthReport = {
  ok: true,
  summary: { errors: 0, warnings: 0 },
  checks: [
    { section: "Gateway", id: "gateway.reachable", status: "pass", message: "Reachable" },
    {
      section: "Host",
      id: "host.service",
      status: "not-applicable",
      message: "Managed service check does not apply",
    },
  ],
};

describe("per-device health", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    vi.unstubAllGlobals();
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  test("repair link generates one code for its device and survives rerenders", async () => {
    vi.stubGlobal("location", { origin: "https://gateway.example.org" });
    const device = { id: "device-retired", name: "Retired notebook", kind: "collector",
      pairedAt: 1, lastSeenAt: 2, revokedAt: 3, online: false, capabilities: {} };
    apiMocks.listDevices.mockResolvedValue({ items: [device] });
    apiMocks.pairDevice.mockReset();
    apiMocks.pairDevice.mockResolvedValue({ pairingCode: "FICTION-2486" });
    const props = { focusDeviceId: device.id, deviceActionRequest: "repair" };
    await act(async () => { render(h(DevicesView, props), host); });
    await vi.waitFor(() => expect(host.textContent).toContain("FICTION-2486"));
    expect(apiMocks.pairDevice).toHaveBeenCalledExactlyOnceWith({ kind: "collector", repairDeviceId: device.id });
    expect(routerMocks.replaceRoute).toHaveBeenCalledWith("/portal/settings/devices?device=device-retired");
    await act(async () => { render(h(DevicesView, { ...props }), host); });
    expect(apiMocks.pairDevice).toHaveBeenCalledTimes(1);
    const done = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Done") as HTMLButtonElement;
    await act(async () => done.click());
    expect(host.textContent).not.toContain("FICTION-2486");
    expect(apiMocks.pairDevice).toHaveBeenCalledTimes(1);
  });

  test("forget link opens the selected device's confirmation without deleting it", async () => {
    apiMocks.listDevices.mockResolvedValue({ items: [
      { id: "device-retired", name: "Retired notebook", kind: "collector", pairedAt: 1,
        lastSeenAt: 2, revokedAt: 3, online: false, capabilities: {} },
    ] });
    apiMocks.forgetDevice.mockReset();
    await act(async () => { render(h(DevicesView, { focusDeviceId: "device-retired", deviceActionRequest: "forget" }), host); });
    await vi.waitFor(() => expect(host.querySelector(".confirm-modal")?.textContent).toContain('Forget device "Retired notebook"?'));
    expect(apiMocks.forgetDevice).not.toHaveBeenCalled();
    expect(host.querySelector("#device-device-retired")?.className).toContain("expanded");
  });

  test.each([
    ["missing", []],
    ["device-online", [{ id: "device-online", name: "Online notebook", kind: "collector", online: true, capabilities: {} }]],
  ])("repair link refuses unavailable target %s", async (id, items) => {
    apiMocks.listDevices.mockResolvedValue({ items });
    apiMocks.pairDevice.mockReset();
    await act(async () => { render(h(DevicesView, { focusDeviceId: id, deviceActionRequest: "repair" }), host); });
    await vi.waitFor(() => expect(host.textContent).toContain(id === "missing" ? "no longer available" : "cannot be repaired"));
    expect(apiMocks.pairDevice).not.toHaveBeenCalled();
  });

  async function renderHealth(health: Record<string, unknown>, onRun = vi.fn()) {
    await act(async () => {
      render(h(DeviceHealth, { health, deviceName: "Fictional collector", onRun }), host);
    });
    return onRun;
  }

  test("offers the initial run and retries failures with their detail", async () => {
    const onRun = await renderHealth({ state: "not-run" });
    expect(host.textContent).toContain("Not checked");
    const button = host.querySelector("button") as HTMLButtonElement;
    expect(button.textContent).toContain("Run");
    expect(button.getAttribute("aria-label")).toBe(
      "Run health checks for Fictional collector",
    );
    expect(host.querySelector("section")?.getAttribute("aria-label")).toBe(
      "Fictional collector health",
    );
    await act(async () => button.click());
    expect(onRun).toHaveBeenCalledOnce();

    await renderHealth({ state: "failed", detail: "Collector refused the request." });
    expect(host.textContent).toContain("Collector refused the request.");
    expect(host.querySelector("button")?.textContent).toContain("Retry");
  });

  test("explains pending and running states without presenting another action", async () => {
    await renderHealth({ state: "pending" });
    expect(host.textContent).toContain("will run when the collector reconnects");
    expect(host.querySelector("button")).toBeNull();

    await renderHealth({ state: "pending", online: true });
    expect(host.textContent).toContain("waiting for the collector to begin");
    expect(host.textContent).not.toContain("reconnects");

    await renderHealth({ state: "running" });
    expect(host.textContent).toContain("Running health checks");
    expect(host.querySelector("button")).toBeNull();
  });

  test("renders a completed grouped report, its N/A check, time, and rerun action", async () => {
    await renderHealth({
      state: "complete",
      completedAt: new Date().toISOString(),
      report: healthReport,
    });

    expect(host.textContent).toContain("Completed just now");
    expect(host.textContent).toContain("Gateway");
    expect(host.textContent).toContain("Host");
    expect(host.querySelector('.doctor-check-not-applicable [title="N/A"]')?.textContent).toBe(
      "—",
    );
    expect(host.querySelector("button")?.textContent).toContain("Run again");
  });

  test("renders a device-level not-applicable state neutrally", async () => {
    await renderHealth({ state: "not-applicable", detail: "This client has no host checks." });
    expect(host.textContent).toContain("N/A");
    expect(host.textContent).toContain("This client has no host checks.");
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector(".devices-health-failed")).toBeNull();
  });
});

describe("fleet health action", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
    apiMocks.listDevices.mockReset().mockResolvedValue({ items: [] });
    apiMocks.getFleetDoctor.mockReset().mockResolvedValue({ devices: [] });
    apiMocks.requestFleetDoctor.mockReset();
    apiMocks.requestFleetDoctor.mockResolvedValue({ devices: [] });
  });

  afterEach(async () => {
    await act(() => render(null, host));
    vi.useRealTimers();
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  async function openForgetDialog() {
    const device = {
      id: "device-retired", name: "Retired notebook", kind: "collector",
      pairedAt: 1, lastSeenAt: 2, online: false, revokedAt: 3, capabilities: {},
    };
    apiMocks.listDevices.mockResolvedValue({ items: [device] });
    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    await vi.waitFor(() => expect(host.querySelector(".devices-group-toggle")).not.toBeNull());
    await act(async () => (host.querySelector(".devices-group-toggle") as HTMLButtonElement).click());
    const trigger = host.querySelector(".source-action-trigger") as HTMLButtonElement;
    trigger.getBoundingClientRect = () => ({ top: 100, bottom: 120, right: 400 }) as DOMRect;
    await act(async () => trigger.click());
    const forget = [...host.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === "Forget device",
    ) as HTMLButtonElement;
    await act(async () => forget.click());
    return host.querySelector(".confirm-modal .btn-primary") as HTMLButtonElement;
  }

  test("forget keeps a refusal visible through roster refreshes and permits retry", async () => {
    vi.useFakeTimers();
    try {
      apiMocks.forgetDevice.mockReset();
      apiMocks.forgetDevice.mockRejectedValueOnce(Object.assign(new Error("HTTP 409"), {
        code: "DEVICE_STILL_HOSTS_SOURCES",
        serverMessage: "The device still hosts sources: fictional-source:private-account.",
      }));
      const confirm = await openForgetDialog();
      await act(async () => confirm.click());
      await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("sources changed"));
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Review them again");
      expect(host.querySelector('[role="alert"]')?.textContent).not.toContain("private-account");
      expect(host.querySelector(".confirm-modal")).not.toBeNull();
      const refreshCount = apiMocks.listDevices.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(apiMocks.listDevices.mock.calls.length).toBeGreaterThan(refreshCount);
      await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("sources changed"));
      apiMocks.forgetDevice.mockResolvedValueOnce(true);
      apiMocks.listDevices.mockResolvedValue({ items: [] });
      await act(async () => confirm.click());
      expect(apiMocks.forgetDevice).toHaveBeenCalledTimes(2);
      expect(apiMocks.forgetDevice).toHaveBeenLastCalledWith("device-retired", { data: "keep", impactFingerprint: "fictional-impact" });
      await vi.waitFor(() => expect(host.querySelector(".confirm-modal")).toBeNull());
      await vi.waitFor(() => expect(host.querySelector(".devices-card")).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });

  test("forget stays pending until completion and sends only one request", async () => {
    let resolveForget: (value: boolean) => void = () => {};
    apiMocks.forgetDevice.mockReset();
    apiMocks.forgetDevice.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => { resolveForget = resolve; }),
    );
    const confirm = await openForgetDialog();
    await act(async () => { confirm.click(); confirm.click(); });
    expect(apiMocks.forgetDevice).toHaveBeenCalledTimes(1);
    expect(confirm.disabled).toBe(true);
    expect(confirm.textContent).toContain("Working");
    const cancel = host.querySelector(".confirm-modal .btn-ghost") as HTMLButtonElement;
    expect(cancel.disabled).toBe(true);
    const escape = new window.Event("keydown");
    Object.assign(escape, { key: "Escape" });
    await act(async () => { window.dispatchEvent(escape); });
    expect(host.querySelector(".confirm-modal")).not.toBeNull();
    apiMocks.listDevices.mockResolvedValue({ items: [] });
    await act(async () => resolveForget(true));
    await vi.waitFor(() => expect(host.querySelector(".confirm-modal")).toBeNull());
    await vi.waitFor(() => expect(host.querySelector(".devices-card")).toBeNull());
  });

  test("the global action requests all devices by omitting ids", async () => {
    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    const button = [...host.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Run health checks",
    ) as HTMLButtonElement;

    await act(async () => button.click());

    expect(apiMocks.requestFleetDoctor).toHaveBeenCalledWith(undefined);
    expect(host.querySelector(".devices-gateway-version")).toBeNull();
  });

  test("shows the gateway version beside the device summary when available", async () => {
    apiMocks.fleetUpdateTarget.mockResolvedValueOnce({ targetVersion: "1.4.0" });

    await act(async () => {
      render(h(DevicesView, {}), host);
    });

    await vi.waitFor(() =>
      expect(host.querySelector(".devices-gateway-version")?.textContent).toContain("Gateway version 1.4.0"),
    );
    expect(host.querySelectorAll(".devices-card")).toHaveLength(0);
  });

  test("a late repair response cannot cross into another device's pairing page", async () => {
    const rows = [
      { id: "device_a", name: "Fictional phone A", kind: "ios", online: false },
      { id: "device_b", name: "Fictional phone B", kind: "android", online: false },
    ].map((device, index) => ({
      ...device,
      pairedAt: index + 1,
      lastSeenAt: null,
      capabilities: {},
    }));
    apiMocks.listDevices.mockResolvedValue({ items: rows });
    let resolveFirst: (value: unknown) => void = () => {};
    apiMocks.pairDevice.mockImplementationOnce(
      () => new Promise((resolve) => { resolveFirst = resolve; }),
    );
    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Other devices"));
    await act(async () => {
      const other = [...host.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Other devices"),
      ) as HTMLButtonElement;
      other.click();
    });

    const openRepair = async (name: string) => {
      const card = [...host.querySelectorAll(".devices-card")].find((candidate) =>
        candidate.textContent?.includes(name),
      ) as HTMLElement;
      const trigger = card.querySelector(".source-action-trigger") as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({ top: 100, bottom: 120, right: 400 }) as DOMRect;
      await act(async () => trigger.click());
      const repair = [...host.querySelectorAll('[role="menuitem"]')].find((item) =>
        item.textContent?.includes("Repair device"),
      ) as HTMLButtonElement;
      await act(async () => repair.click());
    };

    await openRepair("Fictional phone A");
    await act(async () => {
      (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await act(async () => {
      const back = [...host.querySelectorAll("button")].find((button) =>
        button.textContent?.trim() === "← Back to devices",
      ) as HTMLButtonElement;
      back.click();
    });
    await openRepair("Fictional phone B");
    await act(async () => resolveFirst({ pairingCode: "ABCDEF0123", expiresAt: Date.now() + 60_000 }));

    expect(host.querySelector("#pair-page-title")?.textContent).toContain("Fictional phone B");
    expect(host.querySelector(".devices-pair-result")).toBeNull();
  });

  test("keeps request and collector progress visible with collapsed cards", async () => {
    apiMocks.listDevices.mockResolvedValue({ items: [{
      id: "device_progress", name: "Progress collector", kind: "collector",
      pairedAt: Date.now(), lastSeenAt: Date.now(), online: true, capabilities: {},
    }] });
    apiMocks.getFleetDoctor.mockResolvedValue({ devices: [
      { deviceId: "device_progress", state: "not-run", online: true },
    ] });
    let finishRequest: (value: unknown) => void = () => {};
    apiMocks.requestFleetDoctor.mockImplementationOnce(() => new Promise((resolve) => {
      finishRequest = resolve;
    }));
    await act(async () => {
      render(h(DevicesView, {}), host);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const button = [...host.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Run health checks",
    ) as HTMLButtonElement;
    await act(async () => button.click());
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Requesting health checks");
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(host.querySelector(".devices-card-health")).toBeNull();

    await act(async () => finishRequest({ devices: [
      { deviceId: "device_progress", state: "pending", online: true },
    ] }));
    expect(host.querySelector('[role="status"]')?.textContent).toContain("1 pending");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Expand a device");

    for (const [state, expected] of [["running", "1 running"], ["complete", "1 completed"], ["failed", "1 failed"]]) {
      apiMocks.getFleetDoctor.mockResolvedValue({ devices: [
        { deviceId: "device_progress", state, online: true },
      ] });
      await act(async () => document.dispatchEvent(new window.Event("visibilitychange")));
      await vi.waitFor(() => expect(host.querySelector('[role="status"]')?.textContent).toContain(expected));
      expect(host.querySelector(".devices-card-health")).toBeNull();
    }
  });

  test("a card action requests only that device", async () => {
    apiMocks.listDevices.mockResolvedValue({
      items: [
        {
          id: "device_collector",
          name: "Fictional collector",
          kind: "collector",
          pairedAt: Date.now(),
          lastSeenAt: Date.now(),
          online: true,
          capabilities: {},
        },
      ],
    });
    apiMocks.getFleetDoctor.mockResolvedValue({
      devices: [{ deviceId: "device_collector", state: "not-run" }],
    });

    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      (host.querySelector(".devices-card-toggle") as HTMLButtonElement).click();
    });
    await act(async () => {
      (host.querySelector(".devices-card-health button") as HTMLButtonElement).click();
    });

    expect(apiMocks.requestFleetDoctor).toHaveBeenCalledWith(["device_collector"]);
  });

  test("an overlapping status poll cannot erase a health action failure", async () => {
    await act(async () => {
      render(h(DevicesView, {}), host);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    let resolveStale: (value: { devices: never[] }) => void = () => {};
    apiMocks.getFleetDoctor.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    await act(async () => {
      document.dispatchEvent(new window.Event("visibilitychange"));
    });

    apiMocks.requestFleetDoctor.mockRejectedValueOnce(new Error("Collector request failed"));
    const button = [...host.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === "Run health checks",
    ) as HTMLButtonElement;
    await act(async () => button.click());
    expect(host.textContent).toContain("Collector request failed");

    await act(async () => {
      resolveStale({ devices: [] });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.textContent).toContain("Collector request failed");
  });

  test("a timed-out older status poll cannot regress a newer completed report", async () => {
    vi.useFakeTimers();
    apiMocks.listDevices.mockResolvedValue({
      items: [
        {
          id: "device_sequence",
          name: "Sequence collector",
          kind: "collector",
          pairedAt: Date.now(),
          lastSeenAt: Date.now(),
          online: true,
          capabilities: {},
        },
      ],
    });
    apiMocks.getFleetDoctor.mockResolvedValueOnce({
      devices: [{ deviceId: "device_sequence", state: "not-run", online: true }],
    });
    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await vi.waitFor(() => expect(host.querySelector(".devices-card-toggle")).not.toBeNull());
    await act(async () => {
      (host.querySelector(".devices-card-toggle") as HTMLButtonElement).click();
    });

    let resolveOlder: (value: unknown) => void = () => {};
    apiMocks.getFleetDoctor
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOlder = resolve;
          }),
      )
      .mockResolvedValueOnce({
        devices: [
          {
            deviceId: "device_sequence",
            state: "complete",
            online: true,
            completedAt: new Date().toISOString(),
            report: healthReport,
          },
        ],
      });

    await act(async () => document.dispatchEvent(new window.Event("visibilitychange")));
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
    await vi.waitFor(() => expect(host.textContent).toContain("Completed just now"));

    await act(async () => {
      resolveOlder({
        devices: [{ deviceId: "device_sequence", state: "pending", online: true }],
      });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(host.textContent).toContain("Completed just now");
    expect(host.textContent).not.toContain("waiting for the collector to begin");
    vi.useRealTimers();
  });
});

describe("phone notification transport", () => {
  test("uses plain-language labels for every stored transport", () => {
    expect(notificationTransportLabel({ pushTransport: "direct-apns" })).toBe("Direct APNs");
    expect(notificationTransportLabel({ pushTransport: "direct-fcm" })).toBe("Direct FCM");
    expect(notificationTransportLabel({ pushTransport: "relay" })).toBe("Relay");
    expect(notificationTransportLabel({ pushTransport: null })).toBe("Not configured");
  });
});

describe("device pairing kinds", () => {
  test("agent integrations are offered on any gateway", () => {
    expect(deviceKinds()).toContain("agent");
  });

  test("presents separate OpenClaw and Hermes connect commands", () => {
    expect(agentConnectCommands("https://192.0.2.42:7600", "FICTION-2486")).toEqual([
      {
        label: "OpenClaw",
        command:
          "omnesis connect openclaw --gateway-url https://192.0.2.42:7600 --code FICTION-2486",
      },
      {
        label: "Hermes",
        command:
          "omnesis connect hermes --gateway-url https://192.0.2.42:7600 --code FICTION-2486",
      },
    ]);
    const pinned = agentConnectCommands("https://192.0.2.42:7600", "FICTION-2486", { fingerprint: "sha256:ab" });
    for (const { command } of pinned) expect(command).toMatch(/ --trust-fingerprint sha256:ab$/u);
  });
});

describe("browser extension pairing", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;
  let originalLocation: typeof globalThis.location | undefined;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    originalLocation = globalThis.location;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    Object.defineProperty(globalThis, "location", {
      value: { origin: "https://gateway.example.org:7600" },
      configurable: true,
      writable: true,
    });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
    apiMocks.listDevices.mockResolvedValue({ items: [] });
    apiMocks.getFleetDoctor.mockResolvedValue({ devices: [] });
    apiMocks.pairDevice.mockClear();
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
    Object.defineProperty(globalThis, "location", {
      value: originalLocation,
      configurable: true,
      writable: true,
    });
  });

  test("a pair deep link opens the pairing page with the browser kind preselected", async () => {
    apiMocks.pairDevice.mockResolvedValue({ pairingCode: "FICTION-2486", expiresAt: Date.now() + 60000 });
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "browser" }), host);
    });
    // The title is specific to the pairing page — the list's button reads
    // "Pair device", without "a new".
    expect(host.textContent).toContain("Pair a new device");
    expect(host.querySelector('input[name="pair-kind"][value="browser"]').hasAttribute("checked")).toBe(true);
    // Minting from the deep-linked page carries the preselected kind.
    await act(async () => {
      (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(apiMocks.pairDevice).toHaveBeenCalledWith({ kind: "browser" });
  });

  test.each(["collector", "cli", "portal", "ios", "android", "agent", "integration", "browser"])(
    "the %s tile selects the kind used to generate a code",
    async (kind) => {
      apiMocks.pairDevice.mockResolvedValue({ pairingCode: "FICTION-2486", expiresAt: Date.now() + 60000 });
      await act(async () => {
        render(h(DevicesView, { pairKindRequest: "cli" }), host);
      });
      const radios = host.querySelectorAll('input[name="pair-kind"]');
      expect(radios).toHaveLength(8);
      for (const radio of radios) {
        expect(radio.closest("label")?.textContent?.trim()).toBeTruthy();
        expect(radio.closest("label")?.querySelector("svg, img")).not.toBeNull();
      }
      await act(async () => {
        host.querySelector(`input[name="pair-kind"][value="${kind}"]`).dispatchEvent(
          new window.Event("change", { bubbles: true }),
        );
      });
      expect(host.querySelector(`input[name="pair-kind"][value="${kind}"]`).hasAttribute("checked")).toBe(true);
      expect(host.querySelector('input[name="pair-kind"][value="cli"]').hasAttribute("checked")).toBe(kind === "cli");
      expect(host.querySelector("#pair-name") !== null).toBe(kind === "integration");
      await act(async () => {
        (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
          new window.Event("submit", { bubbles: true, cancelable: true }),
        );
      });
      expect(apiMocks.pairDevice).toHaveBeenCalledWith(expect.objectContaining({ kind }));
    },
  );

  test("a portal pairing shows its code once", async () => {
    apiMocks.pairDevice.mockResolvedValue({ pairingCode: "FICTION-2486", expiresAt: Date.now() + 60000 });
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "portal" }), host);
    });
    await act(async () => {
      (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await answered();
    const result = host.querySelector(".devices-pair-result")?.textContent ?? "";
    expect(result.split("FICTION-2486").length - 1).toBe(1);
    expect(result).toContain("paste the pairing code above into its login screen");
  });

  test("a phone's pairing code is carried by the QR, not shown on its own", async () => {
    apiMocks.pairDevice.mockResolvedValue({ pairingCode: "FICTION-2486", expiresAt: Date.now() + 60000 });
    apiMocks.getPairAddresses.mockResolvedValue({
      platform: "ios",
      addresses: [],
      recommendedUrl: null,
      awayFromHome: null,
    });
    for (const kind of ["ios", "browser"] as const) {
      await act(async () => {
        render(h(DevicesView, { pairKindRequest: kind }), host);
      });
      await act(async () => {
        (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
          new window.Event("submit", { bubbles: true, cancelable: true }),
        );
      });
      const code = host.querySelector(".devices-pair-code");
      if (kind === "ios") {
        expect(code).toBeNull();
        expect(host.textContent).toMatch(/This code expires in \d+s\./);
      } else {
        expect(code?.textContent).toBe("FICTION-2486");
        expect(code?.closest(".copy-value")?.querySelector("button.copy-value-btn")?.getAttribute("title")).toBe(
          "Copy pairing code",
        );
      }
      await act(() => render(null, host));
    }
  });

  test("pairing an integration chooses its access level with the code, and says so", async () => {
    apiMocks.getAccessOverview.mockResolvedValue(accessOverview());
    apiMocks.pairDevice.mockResolvedValue({ pairingCode: "FICTION-2486", expiresAt: Date.now() + 60000 });
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "integration" }), host);
    });
    await vi.waitFor(() => {
      expect(host.querySelector("#pair-level")).not.toBeNull();
    });
    const nameInput = host.querySelector("#pair-name") as HTMLInputElement;
    Object.defineProperty(nameInput, "value", { value: "Kitchen display", configurable: true });
    await act(async () => {
      nameInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    const levelPicker = host.querySelector("#pair-level") as HTMLSelectElement;
    expect([...levelPicker.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "Choose later — questions refused until then",
      "Assistant",
      "Voice answers",
    ]);
    Object.defineProperty(levelPicker, "value", { value: "level-voice", configurable: true });
    await act(async () => {
      levelPicker.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await act(async () => {
      (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await answered();
    expect(apiMocks.pairDevice).toHaveBeenCalledWith({
      kind: "integration",
      name: "Kitchen display",
      accessLevelId: "level-voice",
    });
    expect(host.textContent).toContain("omnesis devices redeem FICTION-2486");
    expect(host.textContent).toContain("Its answers use the access level “Voice answers”.");
    apiMocks.getAccessOverview.mockResolvedValue({ levels: [] });
  });

  test("an integration paired without a level is told its questions are refused until one is chosen", async () => {
    apiMocks.getAccessOverview.mockResolvedValue(accessOverview());
    apiMocks.pairDevice.mockResolvedValue({ pairingCode: "FICTION-2487", expiresAt: Date.now() + 60000 });
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "integration" }), host);
    });
    await act(async () => {
      (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await answered();
    expect(apiMocks.pairDevice).toHaveBeenCalledWith({ kind: "integration" });
    expect(host.textContent).toContain("Its questions are refused until you choose its access level");
    apiMocks.getAccessOverview.mockResolvedValue({ levels: [] });
  });

  test("repairing an integration says it comes back on the level it kept", async () => {
    apiMocks.getAccessOverview.mockResolvedValue(accessOverview());
    apiMocks.listDevices.mockResolvedValue({
      items: [{
        id: "device_kd",
        name: "Kitchen display",
        kind: "integration",
        online: false,
        pairedAt: 1,
        lastSeenAt: null,
        revokedAt: 5,
        accessLevelId: "level-voice",
        capabilities: {},
      }],
    });
    apiMocks.pairDevice.mockResolvedValueOnce({ pairingCode: "ABCDEF0124", expiresAt: Date.now() + 60_000 });
    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Other devices"));
    await act(async () => {
      const other = [...host.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Other devices"),
      ) as HTMLButtonElement;
      other.click();
    });
    const trigger = host.querySelector(".devices-card .source-action-trigger") as HTMLButtonElement;
    trigger.getBoundingClientRect = () => ({ top: 100, bottom: 120, right: 400 }) as DOMRect;
    await act(async () => trigger.click());
    const repair = [...host.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent?.includes("Repair device"),
    ) as HTMLButtonElement;
    await act(async () => repair.click());
    expect(host.querySelector(".devices-pair-page")?.textContent).toContain(
      "Re-pairing keeps its device identity and its access level.",
    );
    await act(async () => {
      (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await answered();
    expect(apiMocks.pairDevice).toHaveBeenCalledWith({ kind: "integration", repairDeviceId: "device_kd" });
    expect(host.textContent).toContain("omnesis devices redeem ABCDEF0124");
    expect(host.textContent).toContain("It comes back on the access level “Voice answers”.");
    apiMocks.getAccessOverview.mockResolvedValue({ levels: [] });
  });

  describe("an integration repaired from a link, before its access levels are read", () => {
    const openRepair = async (accessLevelId: string | null) => {
      apiMocks.listDevices.mockResolvedValue({
        items: [{
          id: "device_kd",
          name: "Kitchen display",
          kind: "integration",
          online: false,
          pairedAt: 1,
          lastSeenAt: null,
          revokedAt: null,
          accessLevelId,
          capabilities: {},
        }],
      });
      let read!: (overview: unknown) => void;
      let fail!: (error: Error) => void;
      apiMocks.getAccessOverview.mockReturnValue(
        new Promise((resolve, reject) => {
          read = resolve;
          fail = reject;
        }),
      );
      apiMocks.pairDevice.mockResolvedValueOnce({ pairingCode: "ABCDEF0125", expiresAt: Date.now() + 60_000 });
      await act(async () => {
        render(h(DevicesView, { focusDeviceId: "device_kd", deviceActionRequest: "repair" }), host);
      });
      await vi.waitFor(() =>
        expect(host.textContent).toContain("omnesis devices redeem ABCDEF0125"),
      );
      return { read, fail };
    };
    const REFUSED = "Its questions are refused until you choose its access level";
    const KEEPS = "It keeps the access level it already has.";
    afterEach(() => apiMocks.getAccessOverview.mockResolvedValue({ levels: [] }));

    test("says it keeps its level, then names it once the levels are read", async () => {
      const { read } = await openRepair("level-voice");
      expect(host.textContent).toContain(KEEPS);
      expect(host.textContent).not.toContain(REFUSED);
      await act(async () => read(accessOverview()));
      expect(host.textContent).toContain("It comes back on the access level “Voice answers”.");
      expect(host.textContent).not.toContain(KEEPS);
    });

    test("never says its questions are refused because the levels could not be read", async () => {
      const { fail } = await openRepair("level-voice");
      await act(async () => fail(new Error("offline")));
      expect(host.textContent).toContain(KEEPS);
      expect(host.textContent).not.toContain(REFUSED);
    });

    test("says its questions are refused when its level is gone", async () => {
      const { read } = await openRepair("level-gone");
      await act(async () => read(accessOverview()));
      expect(host.textContent).toContain(REFUSED);
    });

    test("says its questions are refused when it holds no level", async () => {
      await openRepair(null);
      expect(host.textContent).toContain(REFUSED);
    });
  });

  test("a refused pairing is explained on the pairing page, and stays until the request changes", async () => {
    apiMocks.getAccessOverview.mockResolvedValue(accessOverview());
    apiMocks.pairDevice.mockRejectedValue(
      Object.assign(new Error("POST /admin/devices/pair: 400"), {
        status: 400,
        serverMessage: "name the integration when pairing it",
      }),
    );
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "integration" }), host);
    });
    await act(async () => {
      (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await answered();
    expect(host.querySelector(".devices-pair-page [role=alert]")?.textContent).toBe(
      "Name the integration when pairing it.",
    );
    const nameInput = host.querySelector("#pair-name") as HTMLInputElement;
    Object.defineProperty(nameInput, "value", { value: "Kitchen display", configurable: true });
    await act(async () => {
      nameInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    expect(host.querySelector(".devices-pair-page [role=alert]")).toBeNull();
    apiMocks.pairDevice.mockReset();
    apiMocks.getAccessOverview.mockResolvedValue({ levels: [] });
  });

  test("only pairable kinds survive deep-link validation", () => {
    expect(resolvePairKindRequest("browser")).toBe("browser");
    expect(resolvePairKindRequest("cli")).toBe("cli");
    expect(resolvePairKindRequest("toaster")).toBe(null);
    expect(resolvePairKindRequest(null)).toBe(null);
    expect(resolvePairKindRequest(undefined)).toBe(null);
  });

  test("a pair request arriving without a remount still opens the pairing page", async () => {
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: null }), host);
    });
    expect(host.textContent).not.toContain("Pair a new device");
    // Same mounted tree, new props — e.g. Back/Forward onto a ?pair= URL.
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "browser" }), host);
    });
    expect(host.textContent).toContain("Pair a new device");
  });

  test("pairing replaces the device list in place, and Back to devices restores it", async () => {
    apiMocks.listDevices.mockResolvedValue({
      items: [{
        id: "device_laptop", name: "Fictional laptop", kind: "cli",
        pairedAt: 1, lastSeenAt: Date.now(), online: true, capabilities: {},
      }],
    });
    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Fictional laptop"));
    await act(async () => {
      const pair = [...host.querySelectorAll("button")].find((button) =>
        button.textContent?.trim() === "Pair device",
      ) as HTMLButtonElement;
      pair.click();
    });
    // No dialog: the page takes the list's place inside the Devices tab.
    expect(host.querySelector("[role=dialog]")).toBeNull();
    expect(host.querySelector(".devices-header")).toBeNull();
    expect(host.textContent).not.toContain("Fictional laptop");
    const page = host.querySelector("section.devices-pair-page")!;
    expect(page.getAttribute("aria-labelledby")).toBe("pair-page-title");
    expect(page.querySelector("#pair-page-title")?.textContent?.trim()).toBe("Pair a new device");

    await act(async () => {
      (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await answered();
    await act(async () => {
      const done = [...page.querySelectorAll("button")].find((button) =>
        button.textContent?.trim() === "Done",
      ) as HTMLButtonElement;
      done.click();
    });
    expect(host.querySelector(".devices-pair-page")).toBeNull();
    expect(host.textContent).toContain("Fictional laptop");
    // A list opened without a deep link has no `?pair=` to drop.
    expect(routerMocks.replaceRoute).not.toHaveBeenCalled();
  });

  test("leaving a deep-linked pairing page drops the request from the address bar", async () => {
    routerMocks.replaceRoute.mockClear();
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "android" }), host);
    });
    await act(async () => {
      const back = [...host.querySelectorAll("button")].find((button) =>
        button.textContent?.trim() === "← Back to devices",
      ) as HTMLButtonElement;
      back.click();
    });
    expect(host.querySelector(".devices-pair-page")).toBeNull();
    expect(host.querySelector(".devices-header")).not.toBeNull();
    expect(routerMocks.replaceRoute).toHaveBeenCalledWith("/portal/settings/devices");
  });

  test("choosing a phone says how to install its app, from the same links as the Sources cards", async () => {
    const install = () => host.querySelector(".devices-app-install");
    const links = () =>
      [...(install()?.querySelectorAll("a") ?? [])].map((a) => [a.textContent?.trim(), a.getAttribute("href")]);
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "ios" }), host);
    });
    expect(install()?.textContent).toContain("Don't have the Omnesis app yet?");
    expect(links()).toEqual([
      ["App Store (stable)", APP_STORE_URL],
      ["TestFlight (beta)", TESTFLIGHT_URL],
      ["Getting the apps in the docs", "https://omnesis.dev/docs/apps#getting-the-apps"],
    ]);
    // Said before the code is made, above the button that makes it.
    expect(install()?.nextElementSibling?.matches(".devices-pair-actions, .devices-banner, .form-group")).toBe(true);
    const choose = async (kind: string) =>
      act(async () => {
        const radio = host.querySelector(`input[name="pair-kind"][value="${kind}"]`) as HTMLInputElement;
        radio.checked = true;
        radio.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
    await choose("android");
    expect(links().map(([, href]) => href)).toEqual([
      ANDROID_PLAY_URL,
      ANDROID_TESTER_GROUP_URL,
      ANDROID_OPT_IN_URL,
      "https://omnesis.dev/docs/apps#getting-the-apps",
    ]);
    expect(links().map(([text]) => text)).toEqual([
      "Google Play (stable)",
      "join the tester group",
      "opt in",
      "Getting the apps in the docs",
    ]);
    expect(install()?.textContent?.replace(/\s+/g, " ")).toContain(
      "or the beta: join the tester group, then opt in with the same Google account.",
    );
    for (const a of install()!.querySelectorAll("a")) expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    // Anything but a phone has no app to install.
    for (const kind of ["cli", "browser", "collector"]) {
      await choose(kind);
      expect(install()).toBeNull();
    }
  });

  test("an unknown pair kind leaves the device list showing", async () => {
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "toaster" }), host);
    });
    expect(host.textContent).not.toContain("Pair a new device");
  });

  test("no pair request leaves the device list showing", async () => {
    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    expect(host.textContent).not.toContain("Pair a new device");
  });

  const untrustedCertificate = {
    status: "untrusted",
    certificate: "self-signed",
    reason: "self-signed",
    names: ["localhost"],
    proxiedHosts: [],
    title: "the Chrome extension cannot connect to this gateway",
    message: "The gateway serves a self-signed certificate.",
    remedy:
      "Re-run the installer on the gateway host — with Tailscale up it sets up a trusted certificate — or run `omnesis tls provision` there.",
    docsUrl: "https://omnesis.dev/docs/setup#browser-extension",
  };

  async function renderBrowserInstructions(browserCertificate?: Record<string, unknown>) {
    await act(async () => {
      render(
        h(PairInstructions, {
          pairResult: {
            kind: "browser",
            pairingCode: "FICTION-2486",
            ...(browserCertificate ? { browserCertificate } : {}),
          },
        }),
        host,
      );
    });
    return host.querySelector(".devices-ext-cert") as HTMLElement | null;
  }

  test("a browser code against an untrusted certificate leads with an alert naming why and the fix", async () => {
    const notice = await renderBrowserInstructions(untrustedCertificate);
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(notice?.classList.contains("is-blocked")).toBe(true);
    expect(notice?.querySelector(".devices-ext-cert-title")?.textContent).toBe(
      "the Chrome extension cannot connect to this gateway",
    );
    expect(notice?.textContent).toContain("self-signed certificate");
    expect(notice?.textContent).toContain("Fix: Re-run the installer on the gateway host");
    // The gateway's backticked command is shown as code, not as literal backticks.
    expect(notice?.querySelector("code")?.textContent).toBe("omnesis tls provision");
    expect(notice?.textContent).not.toContain("`");
    const docs = notice?.querySelector("a") as HTMLAnchorElement;
    expect(docs.getAttribute("href")).toBe("https://omnesis.dev/docs/setup#browser-extension");
    expect(docs.getAttribute("target")).toBe("_blank");
    expect(notice?.textContent).toContain("still valid");
    // Above the steps, not a footnote under them.
    const snippet = host.querySelector(".devices-pair-snippet")!;
    expect(snippet.firstElementChild).toBe(notice);
  });

  test.each(["local-ca", "unknown"])("a %s certificate is a note, not an alert", async (status) => {
    const notice = await renderBrowserInstructions({
      ...untrustedCertificate,
      status,
      reason: null,
      title: "the Chrome extension connects only where the mkcert authority is installed",
      message: "Chrome trusts it only on a machine where that authority is installed.",
      remedy: null,
    });
    expect(notice?.getAttribute("role")).toBe("note");
    expect(notice?.classList.contains("is-note")).toBe(true);
    expect(notice?.textContent).toContain("only where the mkcert authority is installed");
    expect(notice?.textContent).not.toContain("Fix:");
    expect(notice?.textContent).not.toContain("still valid");
  });

  test("a trusted certificate, or a gateway that sends no verdict, shows no notice", async () => {
    expect(
      await renderBrowserInstructions({
        ...untrustedCertificate,
        status: "trusted",
        certificate: "tailscale",
        reason: null,
        title: null,
        message: null,
        remedy: null,
      }),
    ).toBeNull();
    expect(await renderBrowserInstructions()).toBeNull();
    expect(host.textContent).toContain("open Options");
  });

  test("minting a browser code from the pairing page shows the gateway's warning with the code", async () => {
    apiMocks.pairDevice.mockResolvedValue({
      pairingCode: "FICTION-2486",
      expiresAt: Date.now() + 60000,
      browserCertificate: untrustedCertificate,
    });
    await act(async () => {
      render(h(DevicesView, { pairKindRequest: "browser" }), host);
    });
    await act(async () => {
      (host.querySelector(".devices-pair-form") as HTMLFormElement).dispatchEvent(
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await answered();
    const result = host.querySelector(".devices-pair-result")!;
    expect(result.querySelector(".devices-pair-code")?.textContent).toBe("FICTION-2486");
    expect(result.querySelector(".devices-ext-cert[role=alert]")?.textContent).toContain(
      "the Chrome extension cannot connect to this gateway",
    );
  });

  test("no other kind of code shows the browser certificate notice", async () => {
    for (const kind of ["agent", "collector", "integration", "portal", "cli"]) {
      await act(async () => {
        render(
          h(PairInstructions, {
            pairResult: { kind, pairingCode: "FICTION-2486", browserCertificate: untrustedCertificate },
          }),
          host,
        );
      });
      expect(host.querySelector(".devices-ext-cert"), kind).toBeNull();
      await act(() => render(null, host));
    }
  });

  test("browser instructions preserve redemption and direct installation to source setup", async () => {
    await act(async () => {
      render(
        h(PairInstructions, {
          pairResult: { kind: "browser", pairingCode: "FICTION-2486" },
        }),
        host,
      );
    });
    expect(host.textContent).toContain("open Options and enter the gateway URL");
    expect(host.textContent).toContain("The extension redeems the code itself and stores its credential.");
    expect(host.textContent).toContain("For installation instructions, open Sources and choose Add source.");
    expect(host.querySelector('a[href^="https://chromewebstore.google.com/"]')).toBeNull();
  });

  test("a browser code shows the address its verdict is about, not the one the portal is open at", async () => {
    const gatewayUrl = "https://gateway.tail-example.ts.net:8443";
    const enter = async (verdict: Record<string, unknown>) => {
      await renderBrowserInstructions(verdict);
      return host.querySelector(".devices-pair-ext-steps code")?.textContent;
    };
    expect(
      await enter({ ...untrustedCertificate, status: "unknown", remedy: null, docsUrl: null, gatewayUrl }),
    ).toBe(gatewayUrl);
    // Nothing needs fixing, so nothing sends the owner to set up a certificate.
    const notice = host.querySelector(".devices-ext-cert");
    expect(notice?.querySelector("a")).toBeNull();
    expect(notice?.textContent).not.toContain("Fix");
    expect(await enter({ ...untrustedCertificate, gatewayUrl: null })).toBe(location.origin);
    // A gateway that does not name an address leaves the portal's own.
    expect(await enter(untrustedCertificate)).toBe(location.origin);
  });

  describe("an address for another computer", () => {
    const tailscale = {
      gatewayUrl: "https://gateway.tail-example.ts.net:8443",
      host: "gateway.tail-example.ts.net",
      label: "Tailscale name",
      usable: true,
      reach: "tailnet",
      systemTrust: true,
      summary: "Works at home and away, as long as Tailscale is connected on the device.",
    };
    const lan = {
      ...tailscale,
      gatewayUrl: "https://192.0.2.42:7600",
      host: "192.0.2.42",
      label: "Local network",
      reach: "local-network",
      systemTrust: false,
    };
    const refused = { gatewayUrl: "https://refused.example.org", host: "refused.example.org", label: "Refused", usable: false, reason: "No." };

    const show = async (kind: string, openAt: string) => {
      Object.defineProperty(globalThis, "location", {
        value: { origin: openAt },
        configurable: true,
        writable: true,
      });
      await act(async () => {
        render(h(PairInstructions, { pairResult: { kind, pairingCode: "FICTION-2486" } }), host);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve));
      });
      return host.textContent ?? "";
    };

    beforeEach(() => {
      apiMocks.getPairAddresses.mockReset().mockResolvedValue({
        platform: null,
        addresses: [tailscale, lan, refused],
        recommendedUrl: tailscale.gatewayUrl,
        awayFromHome: null,
      });
    });

    test("an agent's commands use the gateway's recommendation, and its owner can pick another", async () => {
      const text = await show("agent", "https://gateway.example.org:7600");
      expect(text).toContain(`--gateway-url ${tailscale.gatewayUrl}`);
      const select = host.querySelector("select") as HTMLSelectElement;
      expect([...select.querySelectorAll("option")].map((o) => o.getAttribute("value"))).toEqual([
        tailscale.gatewayUrl,
        lan.gatewayUrl,
      ]);
    });

    test("a collector's command never names this computer when the portal is open at localhost", async () => {
      for (const openAt of ["https://localhost:7600", "https://127.0.0.1:7600", "https://[::1]:7600"]) {
        const text = await show("collector", openAt);
        expect(text, openAt).toContain(tailscale.gatewayUrl);
        expect(text, openAt).not.toContain(openAt);
        await act(() => render(null, host));
      }
    });

    const COMMANDS = ["collector", "integration", "cli"];

    test.each([...COMMANDS, "portal"])("a %s gets the address the portal is open at, where it can use it", async (kind) => {
      const text = await show(kind, lan.gatewayUrl);
      const shown = kind === "portal" ? host.querySelector(".copy-value code")?.textContent : text;
      expect(shown).toContain(lan.gatewayUrl);
      expect(host.querySelector(".devices-phone-reach-summary")?.textContent).toBe(lan.summary);
    });

    test.each([...COMMANDS, "portal"])("a %s never gets an address it cannot use, and is told why", async (kind) => {
      await show(kind, refused.gatewayUrl);
      const given = [...host.querySelectorAll("pre, .copy-value")].map((one) => one.textContent).join("\n");
      expect(given).toContain(tailscale.gatewayUrl);
      expect(given).not.toContain(refused.gatewayUrl);
      expect(host.querySelector(".devices-phone-refused")?.textContent).toContain("Refused · refused.example.orgNo.");
    });

    test.each([...COMMANDS, "agent", "portal"])("a %s with no address it can use gets the reasons, and no command", async (kind) => {
      apiMocks.getPairAddresses.mockResolvedValue({ ...NO_PLAN, addresses: [refused] });
      const text = await show(kind, "https://gateway.example.org:7600");
      expect(text).toContain("None of this gateway's addresses would work for this device");
      expect(text).toContain("No.");
      expect(host.querySelectorAll("pre, .copy-value")).toHaveLength(0);
      expect(host.querySelector(".devices-pair-snippet > a")?.getAttribute("href")).toBe(
        "https://omnesis.dev/docs/setup#away-from-home",
      );
    });

    test("picking another address rewrites every command, and says where that one works", async () => {
      for (const kind of [...COMMANDS, "agent"]) {
        await show(kind, "https://gateway.example.org:7600");
        const select = host.querySelector("select") as HTMLSelectElement;
        Object.defineProperty(select, "value", { configurable: true, value: lan.gatewayUrl });
        await act(async () => void select.dispatchEvent(new window.Event("change", { bubbles: true })));
        const commands = [...host.querySelectorAll("pre")].map((pre) => pre.textContent);
        expect(commands.length, kind).toBeGreaterThan(1);
        for (const command of commands) expect(command, kind).toContain(lan.gatewayUrl);
        expect(host.querySelector(".devices-phone-reach")?.getAttribute("data-reach")).toBe("local-network");
        await act(() => render(null, host));
      }
    });

    describe("where the gateway serves a certificate of its own", () => {
      const certificatePin = { fingerprint: `sha256:${"ab".repeat(32)}`, publicKey: "sha256//Zm9vYmFy" };
      const offering = (pin: object) =>
        apiMocks.getPairAddresses.mockResolvedValue({
          ...NO_PLAN,
          addresses: [{ ...lan, certificatePin: pin }],
          recommendedUrl: lan.gatewayUrl,
        });
      const commands = () => [...host.querySelectorAll("pre")].map((pre) => pre.textContent!);

      test.each([...COMMANDS, "agent"])("every %s command checks it, curl by its public key", async (kind) => {
        offering(certificatePin);
        const text = await show(kind, "https://localhost:7600");
        for (const command of commands()) {
          if (command.startsWith("curl ") && !command.includes("install.sh"))
            expect(command).toContain(`curl --insecure --pinnedpubkey '${certificatePin.publicKey}' -X POST ${lan.gatewayUrl}/`);
          else expect(command).toContain(` --trust-fingerprint ${certificatePin.fingerprint}`);
        }
        expect(text).toContain("so the command connects only to this gateway");
      });

      test("no curl is offered that could not check it", async () => {
        offering({ fingerprint: certificatePin.fingerprint });
        for (const kind of ["cli", "integration"]) {
          await show(kind, "https://localhost:7600");
          expect(commands().join("\n"), kind).not.toContain("curl");
          expect(commands(), kind).toHaveLength(1);
          await act(() => render(null, host));
        }
      });

      test("elsewhere no command mentions a certificate", async () => {
        for (const kind of [...COMMANDS, "agent"]) {
          const text = await show(kind, "https://localhost:7600");
          expect(text, kind).not.toMatch(/fingerprint|insecure|pinnedpubkey/u);
          await act(() => render(null, host));
        }
      });
    });

    test("a gateway that cannot answer leaves the portal's own address", async () => {
      apiMocks.getPairAddresses.mockRejectedValue(new Error("offline"));
      expect(await show("agent", "https://gateway.example.org:7600")).toContain(
        "--gateway-url https://gateway.example.org:7600",
      );
    });
  });

  test("every command and value a pairing asks the user to enter has a copy button for exactly that text", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    apiMocks.getPairAddresses.mockRejectedValue(new Error("offline"));
    try {
      for (const kind of ["agent", "collector", "integration", "portal", "browser", "cli"]) {
        await act(async () => {
          render(
            h(PairInstructions, {
              pairResult: { kind, pairingCode: "FICTION-2486" },
            }),
            host,
          );
        });
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve));
        });
        // No bare command block: every <pre> is a copy block.
        const pres = [...host.querySelectorAll("pre")];
        expect(pres.every((pre) => pre.classList.contains("copy-block-code")), kind).toBe(true);
        const copyables = [
          ...[...host.querySelectorAll(".copy-block")].map((block) => ({
            text: block.querySelector("pre")!.textContent,
            button: block.querySelector("button.copy-block-btn") as HTMLButtonElement,
          })),
          ...[...host.querySelectorAll(".copy-value")].map((value) => ({
            text: value.querySelector("code")!.textContent,
            button: value.querySelector("button.copy-value-btn") as HTMLButtonElement,
          })),
        ];
        expect(copyables.length, kind).toBeGreaterThan(0);
        for (const { text, button } of copyables) {
          writeText.mockClear();
          await act(async () => {
            button.click();
          });
          expect(writeText, kind).toHaveBeenCalledWith(text);
        }
        // The browser and portal steps point at the code shown above them instead of repeating it.
        if (kind !== "browser" && kind !== "portal") {
          expect(copyables.some(({ text }) => text?.includes("FICTION-2486")), kind).toBe(true);
        }
        await act(() => render(null, host));
      }
    } finally {
      await act(() => render(null, host));
      vi.unstubAllGlobals();
    }
  });

  describe("phone pairing", () => {
    const local = {
      gatewayUrl: "https://192.0.2.42:7600",
      host: "192.0.2.42",
      label: "Local network",
      usable: true,
      reach: "local-network",
      systemTrust: false,
      summary: "Works only while the phone is on the same network as the gateway, such as your home Wi-Fi.",
    };
    const trustedName = {
      gatewayUrl: "https://gateway.tail-example.ts.net:7600",
      host: "gateway.tail-example.ts.net",
      label: "Tailscale name",
      usable: true,
      reach: "tailnet",
      systemTrust: true,
      summary: "Works at home and away, as long as Tailscale is connected on the phone.",
    };
    const refusedIp = {
      gatewayUrl: "https://100.101.102.103:7600",
      host: "100.101.102.103",
      label: "Tailscale IP",
      usable: false,
      reason: "iPhones refuse the gateway's own certificate at a Tailscale IP address.",
    };

    beforeEach(() => {
      apiMocks.getPairAddresses.mockReset();
      apiMocks.buildPairQrPayload.mockReset();
    });

    /** Let the address plan, then the QR payload, resolve and render. */
    async function settle() {
      for (let i = 0; i < 3; i += 1) {
        await act(async () => {
          await Promise.resolve();
        });
      }
    }

    async function renderPhone(kind: "ios" | "android", plan: unknown) {
      apiMocks.getPairAddresses.mockResolvedValue(plan);
      apiMocks.buildPairQrPayload.mockImplementation(async ({ gatewayUrl }: { gatewayUrl: string }) => ({
        qrPayload: `fictional-qr-payload for ${gatewayUrl}`,
      }));
      await act(async () => {
        render(
          h(PairInstructions, {
            pairResult: { kind, pairingCode: "FICTION-2486" },
          }),
          host,
        );
      });
      await settle();
    }

    test("opens on the recommended address and says where it works", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [trustedName, local, refusedIp],
        recommendedUrl: trustedName.gatewayUrl,
        awayFromHome: null,
      });
      expect(apiMocks.getPairAddresses).toHaveBeenCalledWith({ pairingCode: "FICTION-2486" });
      expect(apiMocks.buildPairQrPayload).toHaveBeenLastCalledWith({
        pairingCode: "FICTION-2486",
        gatewayUrl: trustedName.gatewayUrl,
      });
      expect(host.textContent).toContain("Scan with the Omnesis app on your iPhone");
      expect(host.querySelector(".devices-phone-reach")?.getAttribute("data-reach")).toBe("tailnet");
      expect(host.querySelector(".devices-phone-reach-summary")?.textContent).toBe(trustedName.summary);
      expect(host.querySelector(".devices-phone-away")).toBeNull();
    });

    test("names a refused address with its reason instead of offering it", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [trustedName, local, refusedIp],
        recommendedUrl: trustedName.gatewayUrl,
        awayFromHome: null,
      });
      const choices = [...host.querySelectorAll('input[name="pair-address"]')].map(
        (input) => (input as HTMLInputElement).value,
      );
      expect(choices).toEqual([trustedName.gatewayUrl, local.gatewayUrl]);
      const refused = host.querySelector(".devices-phone-refused")?.textContent ?? "";
      expect(refused).toContain("Not offered for an iPhone");
      expect(refused).toContain("100.101.102.103");
      expect(refused).toContain(refusedIp.reason);
    });

    test("a phone that can't scan gets the JSON, and the typed code only where manual entry works", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [trustedName, local],
        recommendedUrl: trustedName.gatewayUrl,
        awayFromHome: null,
      });
      const raw = () => host.querySelector(".devices-phone-qr-raw")?.textContent?.replace(/\s+/g, " ") ?? "";
      expect(raw()).toContain("Can't scan the code?");
      expect(raw()).toContain(`fictional-qr-payload for ${trustedName.gatewayUrl}`);
      expect(raw()).toContain(`type the gateway URL ${trustedName.gatewayUrl} and the pairing code FICTION-2486`);
      const rawPanel = host.querySelector(".devices-phone-qr-raw")!;
      expect(rawPanel.querySelector(".copy-block pre")?.textContent).toBe(
        `fictional-qr-payload for ${trustedName.gatewayUrl}`,
      );
      expect(rawPanel.querySelector(".copy-block button.copy-block-btn")).not.toBeNull();
      expect([...rawPanel.querySelectorAll(".copy-value code")].map((code) => code.textContent)).toEqual([
        trustedName.gatewayUrl,
        "FICTION-2486",
      ]);

      const localChoice = host.querySelector(`input[value="${local.gatewayUrl}"]`) as HTMLInputElement;
      await act(async () => {
        localChoice.dispatchEvent(new window.Event("change"));
      });
      await settle();
      // A pinned address needs the fingerprint the JSON carries; typed entry can't supply it.
      expect(raw()).toContain(`fictional-qr-payload for ${local.gatewayUrl}`);
      expect(raw()).not.toContain("Manual entry");
    });

    const omnesisAddress = {
      gatewayUrl: "https://g-fictional1.relay.example.test",
      host: "g-fictional1.relay.example.test",
      label: "Omnesis address",
      kind: "relay",
      usable: true,
      reach: "anywhere",
      systemTrust: false,
      summary: "Works from anywhere. Needs remote access to stay on.",
    };

    test("offers the gateway's Omnesis address, recommended when nothing else reaches beyond home", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [omnesisAddress, local],
        recommendedUrl: omnesisAddress.gatewayUrl,
        awayFromHome: null,
      });
      expect(apiMocks.buildPairQrPayload).toHaveBeenLastCalledWith({
        pairingCode: "FICTION-2486",
        gatewayUrl: omnesisAddress.gatewayUrl,
      });
      expect(host.querySelector(".devices-phone-reach")?.getAttribute("data-reach")).toBe("anywhere");
      expect(host.querySelector(".devices-phone-reach-summary")?.textContent).toBe(
        "Works from anywhere. Needs remote access to stay on.",
      );
      expect(
        host.querySelector(".devices-phone-reach-address")?.textContent?.replace(/\s+/g, " ").trim(),
      ).toBe("Omnesis address · g-fictional1.relay.example.test");
      expect(host.querySelector(".devices-phone-away")).toBeNull();
      const names = [...host.querySelectorAll(".devices-phone-choice-name")].map((n) =>
        n.textContent?.replace(/\s+/g, " ").trim(),
      );
      expect(names).toEqual([
        "Omnesis address · g-fictional1.relay.example.test (recommended)",
        "Local network · 192.0.2.42",
      ]);
      // Its QR code pins the gateway's key, so the address is never offered for typing by hand.
      expect(host.querySelector(".devices-phone-qr-raw")?.textContent).not.toContain("Manual entry");
    });

    test("lists the Omnesis address after a Tailscale name, which stays recommended", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [trustedName, omnesisAddress, local],
        recommendedUrl: trustedName.gatewayUrl,
        awayFromHome: null,
      });
      expect(apiMocks.buildPairQrPayload).toHaveBeenLastCalledWith({
        pairingCode: "FICTION-2486",
        gatewayUrl: trustedName.gatewayUrl,
      });
      const choices = [...host.querySelectorAll(".devices-phone-choice")].map((n) =>
        n.textContent?.replace(/\s+/g, " ").trim(),
      );
      expect(choices[0]).toContain("Tailscale name · gateway.tail-example.ts.net (recommended)");
      expect(choices[1]).toBe(
        "Omnesis address · g-fictional1.relay.example.testWorks from anywhere. Needs remote access to stay on.",
      );
      await act(async () => {
        const radio = host.querySelectorAll(".devices-phone-choice input")[1] as HTMLInputElement;
        radio.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await settle();
      expect(apiMocks.buildPairQrPayload).toHaveBeenLastCalledWith({
        pairingCode: "FICTION-2486",
        gatewayUrl: omnesisAddress.gatewayUrl,
      });
    });

    test("marks the recommended address among the choices", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [trustedName, local],
        recommendedUrl: trustedName.gatewayUrl,
        awayFromHome: null,
      });
      const names = [...host.querySelectorAll(".devices-phone-choice-name")].map((n) =>
        n.textContent?.replace(/\s+/g, " ").trim(),
      );
      expect(names).toEqual([
        "Tailscale name · gateway.tail-example.ts.net (recommended)",
        "Local network · 192.0.2.42",
      ]);
    });

    test("an address whose QR can't be made shows no stale code", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [trustedName, local],
        recommendedUrl: trustedName.gatewayUrl,
        awayFromHome: null,
      });
      expect(host.querySelector("canvas")?.getAttribute("aria-label")).toBe(
        "Pairing QR code for gateway.tail-example.ts.net",
      );
      apiMocks.buildPairQrPayload.mockRejectedValue(
        Object.assign(new Error("400"), { serverMessage: "This pairing code has expired." }),
      );
      const localChoice = host.querySelector(
        `input[value="${local.gatewayUrl}"]`,
      ) as HTMLInputElement;
      await act(async () => {
        localChoice.dispatchEvent(new window.Event("change"));
      });
      await settle();
      expect(host.querySelector("canvas")).toBeNull();
      expect(host.querySelector(".devices-phone-qr-raw")).toBeNull();
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("This pairing code has expired.");
    });

    test("switching address re-encodes the QR for the chosen one", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [trustedName, local],
        recommendedUrl: trustedName.gatewayUrl,
        awayFromHome: null,
      });
      const localChoice = host.querySelector(
        `input[value="${local.gatewayUrl}"]`,
      ) as HTMLInputElement;
      await act(async () => {
        localChoice.dispatchEvent(new window.Event("change"));
      });
      expect(apiMocks.buildPairQrPayload).toHaveBeenLastCalledWith({
        pairingCode: "FICTION-2486",
        gatewayUrl: local.gatewayUrl,
      });
      expect(host.querySelector(".devices-phone-reach")?.getAttribute("data-reach")).toBe(
        "local-network",
      );
    });

    test("an iPhone limited to the home network gets the away-from-home steps", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [local, refusedIp],
        recommendedUrl: local.gatewayUrl,
        awayFromHome: { onTailnet: true, tailscaleName: "gateway.tail-example.ts.net" },
      });
      const away = host.querySelector(".devices-phone-away")?.textContent ?? "";
      expect(away).toContain("To use this iPhone away from home");
      expect(away).toContain("omnesis tls provision");
      expect(away.replace(/\s+/g, " ")).toContain("for gateway.tail-example.ts.net from Tailscale.");
      expect(away).not.toMatch(/install tailscale/i);
      expect(host.querySelector('a[href="https://omnesis.dev/docs/setup#away-from-home"]')).not.toBeNull();
      expect(host.querySelector("summary")?.textContent).toBe("Why other addresses aren't offered");
    });

    test("an Android phone off a tailnet is told to install Tailscale, not to get a certificate", async () => {
      await renderPhone("android", {
        platform: "android",
        addresses: [local],
        recommendedUrl: local.gatewayUrl,
        awayFromHome: { onTailnet: false, tailscaleName: null },
      });
      const away = host.querySelector(".devices-phone-away")?.textContent ?? "";
      expect(away).toContain("To use this Android phone away from home");
      expect(away).toMatch(/install tailscale/i);
      expect(away).not.toContain("omnesis tls provision");
      expect(host.querySelector(".devices-phone-alternatives")).toBeNull();
    });

    test("with no usable address there is no QR code, only the reasons and the way forward", async () => {
      await renderPhone("ios", {
        platform: "ios",
        addresses: [refusedIp],
        recommendedUrl: null,
        awayFromHome: { onTailnet: true, tailscaleName: null },
      });
      expect(host.querySelector("canvas")).toBeNull();
      expect(apiMocks.buildPairQrPayload).not.toHaveBeenCalled();
      expect(host.textContent).toContain("there is no QR code to scan");
      expect(host.textContent).toContain(refusedIp.reason);
      const away = host.querySelector(".devices-phone-away")?.textContent ?? "";
      expect(away).toContain("Turn on MagicDNS");
      expect(away).toContain("omnesis tls provision");
      expect(away).not.toMatch(/install tailscale/i);
    });

    test("a gateway error is shown in plain words", async () => {
      apiMocks.getPairAddresses.mockRejectedValue(
        Object.assign(new Error("400"), {
          serverMessage: "This pairing code has expired or was already used. Create a new one.",
        }),
      );
      await act(async () => {
        render(
          h(PairInstructions, {
            pairResult: { kind: "ios", pairingCode: "FICTION-2486" },
          }),
          host,
        );
      });
      await settle();
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("expired or was already used");
    });
  });
});

describe("device revocation impact", () => {
  let host: HTMLElement;

  beforeEach(() => {
    const { document, window } = parseHTML("<div id='root'></div>");
    Object.assign(globalThis, { document, window });
    host = document.getElementById("root") as unknown as HTMLElement;
  });

  afterEach(async () => await act(() => render(null, host)));

  test("names each connection the revocation stops, with its sign-in when it is named differently", async () => {
    await act(async () => {
      render(
        h(DeviceRevocationImpact, {
          device: {
            kind: "agent",
            revocationImpact: {
              fingerprint: "a".repeat(64),
              corpusCredentials: [
                {
                  credentialLabel: "Lab runtime",
                  principalName: "Fictional assistant",
                },
                {
                  credentialLabel: "Studio helper",
                  principalName: "Studio helper",
                },
              ],
              corpusAccess: [],
            },
          },
        }),
        host,
      );
    });

    const rows = [...host.querySelectorAll(".devices-revocation-grant")];
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => [...row.children].map((child) => child.textContent))).toEqual([
      ["Fictional assistant", "Lab runtime"],
      ["Studio helper"],
    ]);
    expect(host.textContent).toContain("stops the connections signed in from this agent installation");
    expect(host.textContent).toContain("Connections signed in from other installations are not affected.");
    expect(host.textContent).not.toMatch(/grant|credential|principal/i);
  });

  test("does not list connections when nothing is signed in from the agent", async () => {
    await act(async () => {
      render(
        h(DeviceRevocationImpact, {
          device: {
            kind: "agent",
            revocationImpact: {
              fingerprint: "b".repeat(64),
              corpusCredentials: [],
              corpusAccess: [],
            },
          },
        }),
        host,
      );
    });
    expect(host.querySelectorAll(".devices-revocation-grant")).toHaveLength(0);
    expect(host.textContent).not.toContain("other installations");
  });

  test("never attributes delegated corpus authority to a collector", async () => {
    await act(async () => {
      render(
        h(DeviceRevocationImpact, {
          device: {
            kind: "collector",
            revocationImpact: {
              corpusCredentials: [
                { principalName: "Fictional assistant", credentialLabel: "Lab runtime" },
              ],
              corpusAccess: [],
            },
          },
        }),
        host,
      );
    });
    expect(host.querySelectorAll(".devices-revocation-grant")).toHaveLength(0);
    expect(host.textContent).not.toContain("Fictional assistant");
    expect(host.textContent).not.toContain("other installations");
  });

  test("renders the live-authority fallback from a cached older response", async () => {
    await act(async () => {
      render(
        h(DeviceRevocationImpact, {
          device: {
            kind: "agent",
            revocationImpact: {
              corpusAccess: [
                { principalName: "Fictional assistant", credentialLabel: "Lab runtime" },
              ],
            },
          },
        }),
        host,
      );
    });
    expect(host.querySelector(".devices-revocation-grant")?.textContent).toContain(
      "Fictional assistant",
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "cannot report every connection signed in from this agent",
    );
  });

  test("requires a valid fingerprint before treating a preview as complete", () => {
    expect(
      deviceCorpusCredentialImpact({
        kind: "agent",
        revocationImpact: { corpusCredentials: [], corpusAccess: [] },
      }),
    ).toEqual({ credentials: [], complete: false });
  });
});

describe("the version chip", () => {
  /**
   * The chip is only a rendering of the gateway's verdict. What matters is
   * which verdicts are allowed to look alarming: only `unsupported`, since a
   * lagging app build is the normal consequence of a store release trailing
   * the tag it was cut from.
   */
  const chipClass = (device: Record<string, unknown>): string | null => {
    const node = versionChip(device) as { props?: { class?: string } } | null;
    return node?.props?.class ?? null;
  };

  test("shows nothing for a device that never reported a version", () => {
    expect(versionChip({ versionState: "unknown", version: null })).toBeNull();
    // Nothing to say about a device that is fine and reported no number.
    expect(versionChip({ versionState: "current" })).toBeNull();
    expect(versionChip({ versionState: "behind" })).toBeNull();
  });

  test("still flags an unsupported device that reported no version", () => {
    // Reachable: a pre-ledger build reports no version, and a later protocol
    // bump strands it. Silence here would hide the one row that needs action.
    const node = versionChip({ versionState: "unsupported", version: null }) as {
      props?: { class?: string; children?: string };
    };
    expect(node?.props?.class).toContain("unsupported");
    expect(node?.props?.children).toBe("unsupported");
  });

  test("marks only an unsupported device", () => {
    expect(chipClass({ versionState: "current", version: "1.4.0" })).toContain("current");
    expect(chipClass({ versionState: "current", version: "1.4.0" })).not.toContain("unsupported");
    expect(chipClass({ versionState: "behind", version: "1.3.0" })).toContain("behind");
    expect(chipClass({ versionState: "unsupported", version: "0.9.0" })).toContain("unsupported");
  });

  test("spells out why an unsupported device is flagged", () => {
    const node = versionChip({ versionState: "unsupported", version: "0.9.0" }) as {
      props?: { children?: string; title?: string };
    };
    expect(node.props?.children).toContain("0.9.0");
    expect(node.props?.children).toContain("unsupported");
    expect(node.props?.title).toMatch(/update/i);
  });
});

describe("which devices are offered an update", () => {
  const device = (id: string, updateDisposition: unknown): unknown => ({
    id,
    name: id,
    kind: "collector",
    version: "0.4.0",
    updateDisposition,
  });

  test("only the devices the gateway itself says it would command", () => {
    // The refusals behind the disposition are safety rules, not UI hints: a
    // phone updates through its store, and a device of unknown or unsupported
    // version is never commanded at all.
    const devices = [
      device("behind", { kind: "update" }),
      device("current", { kind: "current" }),
      device("phone", { kind: "refused", code: "store-managed", reason: "Update the app." }),
      device("unknown", { kind: "refused", code: "version-unknown", reason: "Update by hand." }),
      device("no-disposition", undefined),
    ];
    expect(updatableDevices(devices, "0.5.0").map((d) => (d as { id: string }).id)).toEqual([
      "behind",
    ]);
  });

  test("nothing is offered before the target version is known", () => {
    // The prompt names the version it moves to; without one there is nothing
    // honest to ask.
    expect(updatableDevices([device("behind", { kind: "update" })], null)).toEqual([]);
  });
});

describe("the update chip", () => {
  const chipOf = (device: unknown): string | null => {
    const node = updateChip(device) as { props?: { children?: unknown } } | null;
    return node ? String(node.props?.children) : null;
  };

  test("says nothing when no update is outstanding", () => {
    expect(chipOf({ updateState: null })).toBeNull();
    // `installed` is still owed a reconnect, but the version chip beside it
    // is what reports that; two chips saying the same thing is noise.
    expect(chipOf({ updateState: "installed", desiredVersion: "0.5.0" })).toBeNull();
  });

  test("names the version a parked or running update is heading for", () => {
    expect(chipOf({ updateState: "pending", desiredVersion: "0.5.0" })).toContain("0.5.0");
    expect(chipOf({ updateState: "dispatched", desiredVersion: "0.5.0" })).toContain("updating");
  });

  test("does not expose a CLI-only exact commit target", () => {
    const target = `commit:${"a".repeat(40)}`;
    expect(chipOf({ updateState: "pending", desiredVersion: target })).toBe("update pending");
    expect(chipOf({ updateState: "dispatched", desiredVersion: target })).toBe("updating");
  });

  test("the states that need the operator say what they need", () => {
    expect(chipOf({ updateState: "restart-pending" })).toContain("restart");
    expect(chipOf({ updateState: "failed" })).toContain("failed");
    expect(chipOf({ updateState: "unsupported" })).toContain("update on its machine");
    expect(chipOf({ updateState: "unsupported" })).not.toContain("failed");
  });

  test("an unsupported chip carries the gateway's refusal, which names the commands", () => {
    const reason =
      "This build cannot be updated remotely: it does not accept update commands. On that machine run `omnesis update`.";
    const node = updateChip({
      updateState: "unsupported",
      updateDetail: "This build does not accept update commands.",
      updateDisposition: { kind: "refused", code: "command-unsupported", reason },
    }) as { props?: { title?: string } } | null;
    expect(node?.props?.title).toBe(reason);
  });
});

describe("the collector pairing instructions", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;
  let originalLocation: typeof globalThis.location | undefined;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    originalLocation = globalThis.location;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    Object.defineProperty(globalThis, "location", {
      value: { origin: "https://gateway.example.org:7600" },
      configurable: true,
      writable: true,
    });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
    Object.defineProperty(globalThis, "location", {
      value: originalLocation,
      configurable: true,
      writable: true,
    });
  });

  // The portal is where an operator mints a collector code, so it is also
  // where they decide what to run on the other machine. Offering only the
  // three-command sequence is what sends a reader back to a bare installer,
  // which installs a second gateway.
  test("lead with the one-line install and keep the manual redeem below it", async () => {
    await act(async () => {
      render(
        h(PairInstructions, {
          pairResult: { kind: "collector", pairingCode: "FICTION-2486" },
        }),
        host,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve));
    });
    const text = host.textContent ?? "";
    expect(text).toContain(
      "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector " +
        "--gateway-url https://gateway.example.org:7600",
    );
    expect(text).toContain("It asks for the code above.");
    expect(text).toContain(
      "omnesis pair FICTION-2486 --gateway-url https://gateway.example.org:7600 " +
        "--save ~/.config/omnesis/collector-token",
    );
    // The claim that made the code look optional: it is not, for a machine
    // that is not the gateway host.
    expect(text).not.toContain("pairs itself on first run");
  });
});

describe("expanded device cards", () => {
  let host: HTMLElement;
  let originalDocument: typeof globalThis.document | undefined;
  let originalWindow: typeof globalThis.window | undefined;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = originalWindow;
  });

  test("passes the whole device into the revoke confirmation", async () => {
    const device = {
      id: "device-agent",
      name: "Studio agent",
      kind: "agent",
      pairedAt: 1,
      lastSeenAt: 2,
      online: true,
      capabilities: {},
      revocationImpact: {
        fingerprint: "c".repeat(64),
        corpusCredentials: [
          {
            credentialLabel: "Lab runtime",
            principalName: "Fictional assistant",
          },
        ],
        corpusAccess: [],
      },
    };
    const onRevokeDevice = vi.fn();
    const win = globalThis.window as unknown as { innerHeight: number; innerWidth: number };
    win.innerHeight = 800;
    win.innerWidth = 1200;
    await act(async () => {
      render(
        h(DeviceCard, {
          device,
          isThis: false,
          tokens: [],
          expanded: false,
          onToggle: vi.fn(),
          onRevokeDevice,
          onForgetDevice: vi.fn(),
          onRevokeToken: vi.fn(),
        }),
        host,
      );
    });
    const trigger = host.querySelector(".source-action-trigger") as HTMLElement;
    trigger.getBoundingClientRect = () =>
      ({ top: 100, bottom: 120, right: 400 }) as DOMRect;
    await act(async () => {
      (trigger as unknown as { click(): void }).click();
    });
    const revoke = [...host.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent?.includes("Revoke device"),
    ) as HTMLElement;
    await act(async () => {
      (revoke as unknown as { click(): void }).click();
    });

    expect(onRevokeDevice).toHaveBeenCalledWith(device);
  });

  // A revoked device that still hosts sources is the most actionable card in
  // the list: it earns a distinct badge, keeps full opacity, and carries the
  // exact command that brings it back.
  test("a needs-pairing card names the repair command and is not dimmed", async () => {
    await act(async () => {
      render(
        h(DeviceCard, {
          device: {
            id: "device_dormant",
            name: "studio-collector",
            kind: "collector",
            pairedAt: 1,
            lastSeenAt: null,
            online: false,
            revokedAt: 2,
            needsPairing: true,
            capabilities: {},
          },
          isThis: false,
          tokens: [],
          expanded: true,
          onToggle: vi.fn(),
          onRevokeDevice: vi.fn(),
          onForgetDevice: vi.fn(),
          onRevokeToken: vi.fn(),
        }),
        host,
      );
    });
    const card = host.querySelector(".devices-card") as HTMLElement;
    expect(card.className).toContain("revoked");
    expect(card.className).toContain("needs-pairing");
    expect(host.querySelector(".devices-card-badge.needs-pairing")?.textContent).toBe(
      "Needs re-pairing",
    );
    expect(host.querySelector(".devices-card-repair")?.textContent).toContain(
      "omnesis devices repair studio-collector",
    );
  });

  /**
   * The card offers the action only when it is given a handler; which cards
   * get one is `DevicesView`'s decision, driven by the gateway's own
   * disposition. Both halves matter, so both are covered — this one and
   * "offers no update action for a device the gateway will not command"
   * below.
   */
  test("the actions menu offers the update action only when it is given a handler", async () => {
    const device = {
      id: "device_behind",
      name: "studio-collector",
      kind: "collector",
      version: "0.4.0",
      versionState: "behind",
      pairedAt: 1,
      lastSeenAt: 2,
      online: true,
      revokedAt: null,
      capabilities: {},
    };
    // The menu positions itself against the viewport before it opens, and
    // linkedom models neither measurement; supply the two it reads.
    const win = globalThis.window as unknown as { innerHeight: number; innerWidth: number };
    win.innerHeight = 800;
    win.innerWidth = 1200;
    const renderCard = async (onUpdateDevice: (() => void) | null): Promise<void> => {
      await act(async () => {
        render(
          h(DeviceCard, {
            device,
            isThis: false,
            tokens: [],
            expanded: false,
            onToggle: vi.fn(),
            onRevokeDevice: vi.fn(),
            onForgetDevice: vi.fn(),
            onUpdateDevice,
            onRevokeToken: vi.fn(),
          }),
          host,
        );
      });
      const trigger = host.querySelector(".source-action-trigger") as HTMLElement;
      trigger.getBoundingClientRect = () =>
        ({ top: 100, bottom: 120, right: 400 }) as DOMRect;
      await act(async () => {
        (trigger as unknown as { click(): void }).click();
      });
    };

    await renderCard(vi.fn());
    const items = [...host.querySelectorAll(".source-action-item")].map((el) => el.textContent);
    expect(items.some((text) => text?.includes("Update device"))).toBe(true);

    render(null, host);
    await renderCard(null);
    const withoutUpdate = [...host.querySelectorAll(".source-action-item")].map(
      (el) => el.textContent,
    );
    expect(withoutUpdate.some((text) => text?.includes("Update device"))).toBe(false);
    expect(withoutUpdate.some((text) => text?.includes("Revoke device"))).toBe(true);
  });

  test("a revoked card with nothing to bring back stays a plain revoked card", async () => {
    await act(async () => {
      render(
        h(DeviceCard, {
          device: {
            id: "device_retired",
            name: "retired-collector",
            kind: "collector",
            pairedAt: 1,
            lastSeenAt: null,
            online: false,
            revokedAt: 2,
            capabilities: {},
          },
          isThis: false,
          tokens: [],
          expanded: true,
          onToggle: vi.fn(),
          onRevokeDevice: vi.fn(),
          onForgetDevice: vi.fn(),
          onRevokeToken: vi.fn(),
        }),
        host,
      );
    });
    const card = host.querySelector(".devices-card") as HTMLElement;
    expect(card.className).not.toContain("needs-pairing");
    expect(host.querySelector(".devices-card-badge.revoked")?.textContent).toBe("Revoked");
    expect(host.querySelector(".devices-card-repair")).toBeNull();
  });

  test("credentials list points at the CLI and the menu offers repair and revoke", async () => {
    await act(async () => {
      render(
        h(DeviceCard, {
          device: {
            id: "device_collector",
            name: "Fictional collector",
            kind: "collector",
            pairedAt: 1,
            lastSeenAt: null,
            online: false,
            capabilities: {},
          },
          isThis: false,
          tokens: [{ id: "tok_1", deviceId: "device_collector", scopes: ["read", "write:*"], createdAt: 1 }],
          expanded: true,
          onToggle: vi.fn(),
          onRevokeDevice: vi.fn(),
          onRevokeToken: vi.fn(),
        }),
        host,
      );
    });
    const hint = host.querySelector(".devices-card-creds-hint");
    expect(hint?.textContent).toContain("omnesis tokens create --device <device> --scopes");
    expect(host.querySelectorAll(".devices-token-row, .devices-scope").length).toBeGreaterThan(0);

    await act(async () => {
      (host.querySelector(".devices-card-menu button") as HTMLButtonElement).click();
    });
    const items = Array.from(host.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent?.trim());
    expect(items).toEqual(["Repair device", "Revoke device"]);
  });

  test("repair is bound to a non-portal device and excluded from portal sessions", async () => {
    const onRepairDevice = vi.fn();
    const base = {
      id: "device_phone",
      name: "Fictional phone",
      kind: "android",
      pairedAt: 1,
      lastSeenAt: null,
      online: false,
      capabilities: {},
    };
    const props = {
      isThis: false,
      tokens: [],
      expanded: false,
      onToggle: vi.fn(),
      onRepairDevice,
      onRevokeDevice: vi.fn(),
      onForgetDevice: vi.fn(),
      onRevokeToken: vi.fn(),
    };
    await act(async () => render(h(DeviceCard, { ...props, device: base }), host));
    await act(async () => {
      (host.querySelector(".devices-card-menu button") as HTMLButtonElement).click();
    });
    const repair = [...host.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent?.includes("Repair device"),
    ) as HTMLButtonElement;
    await act(async () => repair.click());
    expect(onRepairDevice).toHaveBeenCalledWith(base);

    await act(async () =>
      render(h(DeviceCard, { ...props, device: { ...base, kind: "portal" } }), host),
    );
    await act(async () => {
      (host.querySelector(".devices-card-menu button") as HTMLButtonElement).click();
    });
    expect(host.textContent).not.toContain("Repair device");
  });

  test("a device a managing program depends on keeps its revoke and token removal greyed out with the reason", async () => {
    const managed = {
      by: "the example app",
      owns: [{ kind: "device", id: "device_app" }, { kind: "account-link" }],
    };
    const device = (id: string) => ({
      id,
      name: `Fictional ${id}`,
      kind: "cli",
      pairedAt: 1,
      lastSeenAt: null,
      online: false,
      capabilities: {},
    });
    const token = { id: "token_1", name: null, scopes: ["admin"], createdAt: 1, lastUsedAt: null };
    const onRevokeDevice = vi.fn();
    const props = {
      isThis: false,
      tokens: [token],
      expanded: true,
      onToggle: vi.fn(),
      onRepairDevice: vi.fn(),
      onRevokeDevice,
      onForgetDevice: vi.fn(),
      onRevokeToken: vi.fn(),
      managed,
    };
    await act(async () => render(h(DeviceCard, { ...props, device: device("device_app") }), host));
    expect(host.querySelector(".devices-card-managed")?.textContent).toBe(
      "Managed by the example app — change it there.",
    );
    const tokenRevoke = host.querySelector(".devices-token-revoke") as HTMLButtonElement;
    expect(tokenRevoke.disabled).toBe(true);
    expect(tokenRevoke.getAttribute("title")).toBe("Managed by the example app — change it there.");
    await act(async () => {
      (host.querySelector(".devices-card-menu button") as HTMLButtonElement).click();
    });
    const revoke = [...host.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent?.includes("Revoke device"),
    ) as HTMLButtonElement;
    expect(revoke.getAttribute("aria-disabled")).toBe("true");
    expect(revoke.textContent).toContain("Managed by the example app — change it there.");
    await act(async () => revoke.click());
    expect(onRevokeDevice).not.toHaveBeenCalled();
    // Repair stays available.
    const repair = [...host.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent?.includes("Repair device"),
    ) as HTMLButtonElement;
    expect(repair.getAttribute("aria-disabled")).toBeNull();

    // Any other device stays fully manageable.
    await act(async () => render(null, host));
    await act(async () => render(h(DeviceCard, { ...props, device: device("device_phone") }), host));
    expect(host.querySelector(".devices-card-managed")).toBeNull();
    expect((host.querySelector(".devices-token-revoke") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      (host.querySelector(".devices-card-menu button") as HTMLButtonElement).click();
    });
    const otherRevoke = [...host.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent?.includes("Revoke device"),
    ) as HTMLButtonElement;
    expect(otherRevoke.getAttribute("aria-disabled")).toBeNull();

    // Once revoked, the owned device can be forgotten, as the gateway allows.
    const onForgetDevice = vi.fn();
    await act(async () => render(null, host));
    await act(async () =>
      render(
        h(DeviceCard, {
          ...props,
          onForgetDevice,
          device: { ...device("device_app"), revokedAt: 2 },
        }),
        host,
      ),
    );
    await act(async () => {
      (host.querySelector(".devices-card-menu button") as HTMLButtonElement).click();
    });
    const forget = [...host.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent?.includes("Forget device"),
    ) as HTMLButtonElement;
    expect(forget.getAttribute("aria-disabled")).toBeNull();
    expect(forget.textContent).not.toContain("Managed by the example app");
    await act(async () => forget.click());
    expect(onForgetDevice).toHaveBeenCalledWith("device_app", "Fictional device_app");
    await act(async () => otherRevoke.click());
    expect(onRevokeDevice).toHaveBeenCalled();
  });

  test("renders an expanded agent card", () => {
    const kind = "agent";
    expect(() =>
      DeviceCard({
        device: {
          id: `device_${kind}`,
          name: "Fictional agent",
          kind,
          pairedAt: 1,
          lastSeenAt: null,
          online: false,
          capabilities: { agentIntegration: { harness: "openclaw" } },
        },
        isThis: false,
        tokens: [],
        expanded: true,
        onToggle: vi.fn(),
        onRevokeDevice: vi.fn(),
        onRevokeToken: vi.fn(),
      }),
    ).not.toThrow();
  });

  test("badges an agent whose corpus access has lapsed", async () => {
    // A managed harness can be paired, online and ingesting transcripts while
    // being unable to read the corpus — that authority is a separate grant
    // whose ticket expires from disuse. Nothing else on the card says so.
    const device = {
      id: "device_agent",
      name: "Fictional agent",
      kind: "agent",
      pairedAt: 1,
      lastSeenAt: null,
      online: true,
      capabilities: { agentIntegration: { harness: "openclaw" } },
      agentAuthorization: {
        status: "needs-reauthorization",
        remedy: "omnesis connect openclaw --refresh",
      },
    };
    const props = {
      isThis: false,
      tokens: [],
      expanded: false,
      onToggle: vi.fn(),
      onRevokeDevice: vi.fn(),
      onForgetDevice: vi.fn(),
      onRevokeToken: vi.fn(),
    };

    await act(async () => {
      render(h(DeviceCard, { ...props, device }), host);
    });
    expect(host.textContent).toContain("Needs re-authorization");

    await act(async () => {
      render(
        h(DeviceCard, { ...props, device: { ...device, agentAuthorization: { status: "authorized" } } }),
        host,
      );
    });
    expect(host.textContent).not.toContain("Needs re-authorization");
  });

  test("names a device stranded by a certificate change, and one that will be, with its fix", async () => {
    const device = {
      id: "device_agent",
      name: "Fictional agent",
      kind: "agent",
      pairedAt: 1,
      lastSeenAt: null,
      online: false,
      capabilities: { agentIntegration: { harness: "hermes" } },
      tlsTrust: {
        status: "stranded",
        rotatedAt: "2026-09-10T12:00:00.000Z",
        remedy: "On the machine running it: `omnesis connect hermes --refresh`.",
      },
    };
    const props = {
      isThis: false,
      tokens: [],
      expanded: true,
      onToggle: vi.fn(),
      onRevokeDevice: vi.fn(),
      onForgetDevice: vi.fn(),
      onRevokeToken: vi.fn(),
    };

    await act(async () => {
      render(h(DeviceCard, { ...props, device }), host);
    });
    expect(host.textContent).toContain("Certificate changed");
    expect(host.textContent).toContain("replaced its certificate on Sep 10, 2026");
    expect(host.querySelector(".devices-card-repair code")?.textContent).toBe(
      "omnesis connect hermes --refresh",
    );

    await act(async () => {
      render(
        h(DeviceCard, {
          ...props,
          device: {
            ...device,
            tlsTrust: {
              status: "pinned-renews",
              renewsAt: "2026-12-10T12:00:00.000Z",
              remedy: "On the machine running it: `omnesis connect hermes --refresh`.",
            },
          },
        }),
        host,
      );
    });
    expect(host.textContent).toContain("Pinned certificate");
    expect(host.textContent).toContain(
      "loses its connection when the gateway renews it on Dec 10, 2026",
    );
    // Only an integration that an update lets follow the renewal is offered one.
    expect(host.textContent).not.toContain("Update now");

    await act(async () => {
      render(h(DeviceCard, { ...props, device: { ...device, tlsTrust: undefined } }), host);
    });
    expect(host.textContent).not.toContain("Certificate changed");
    expect(host.textContent).not.toContain("Pinned certificate");
  });

  test("offers the fleet update in the warning for an integration an update lets follow the renewal", async () => {
    const onUpdateDevice = vi.fn();
    const device = {
      id: "device_agent",
      name: "Fictional agent",
      kind: "agent",
      pairedAt: 1,
      lastSeenAt: 2,
      online: true,
      capabilities: { agentIntegration: { harness: "openclaw" } },
      tlsTrust: {
        status: "pinned-renews",
        renewsAt: "2026-12-10T12:00:00.000Z",
        updateFollows: true,
        remedy:
          "Update it before then (Update device on its card, or `omnesis update --fleet`): an updated integration that reaches the gateway by its Tailscale name follows the renewal. Otherwise, after the renewal, on the machine running it: `omnesis connect openclaw --refresh`.",
      },
    };
    const props = {
      isThis: false,
      tokens: [],
      expanded: true,
      onToggle: vi.fn(),
      onRevokeDevice: vi.fn(),
      onForgetDevice: vi.fn(),
      onRevokeToken: vi.fn(),
    };

    await act(async () => {
      render(h(DeviceCard, { ...props, device, onUpdateDevice }), host);
    });
    const button = [...host.querySelectorAll(".devices-card-repair button")].find(
      (b) => b.textContent === "Update now",
    ) as HTMLButtonElement | undefined;
    expect(button).toBeDefined();
    await act(async () => {
      button!.click();
    });
    expect(onUpdateDevice).toHaveBeenCalledWith(device);

    // The gateway's disposition decides: with no update to offer, no button.
    await act(async () => {
      render(h(DeviceCard, { ...props, device, onUpdateDevice: null }), host);
    });
    expect(host.textContent).toContain("Pinned certificate");
    expect(host.textContent).not.toContain("Update now");
  });

  test("shows a phone's transport and lets the operator withdraw relay consent", async () => {
    const onWithdrawRelayConsent = vi.fn();
    const phone = {
      id: "device_phone",
      name: "Fictional phone",
      kind: "android",
      pairedAt: 1,
      lastSeenAt: 2,
      online: false,
      revokedAt: null,
      capabilities: { pushAppId: "dev.omnesis.android" },
      pushTransport: "relay",
      relayConsent: { appId: "dev.omnesis.android", grantedAt: 3 },
      relayCredential: "opaque-secret-must-not-render",
    };
    await act(async () => {
      render(h(DeviceCard, {
        device: phone,
        isThis: false,
        tokens: [],
        expanded: true,
        onToggle: vi.fn(),
        onRevokeDevice: vi.fn(),
        onForgetDevice: vi.fn(),
        onWithdrawRelayConsent,
        onRevokeToken: vi.fn(),
      }), host);
    });

    expect(host.textContent).toContain("Notifications: Relay");
    expect(host.textContent).toContain("Relay allowed");
    expect(host.textContent).toContain("dev.omnesis.android");
    await act(async () => {
      (host.querySelector(".devices-relay-consent button") as HTMLButtonElement).click();
    });
    expect(onWithdrawRelayConsent).toHaveBeenCalledWith(phone);
    expect(host.textContent).not.toContain("opaque-secret-must-not-render");
  });
});

const DEFAULT_POLICY_ID = "00000000-0000-4000-8000-000000000001";

/** An access overview with two levels that can answer and one that cannot. */
function accessOverview() {
  const answer = (sources, release) => ({ capability: "answer", sources, release });
  return {
    defaultPolicyFamilyId: DEFAULT_POLICY_ID,
    policyFamilies: [
      { id: DEFAULT_POLICY_ID, name: "Default policy" },
      { id: "fam-open", name: "Open" },
    ],
    sources: [
      { id: "src-notes", name: "Notes" },
      { id: "src-mail", name: "Mail" },
    ],
    levels: [
      {
        id: "level-voice",
        name: "Voice answers",
        revision: 4,
        connectionCount: 0,
        devices: [],
        rules: [answer({ mode: "allowlist", sourceIds: ["src-notes"] }, { mode: "reviewed", policyFamilyId: "fam-open" })],
      },
      {
        id: "level-wide",
        name: "Assistant",
        revision: 1,
        connectionCount: 2,
        devices: [],
        rules: [answer({ mode: "all", sourceIds: [] }, { mode: "unreviewed" })],
      },
      {
        id: "level-reading",
        name: "Reading only",
        revision: 1,
        connectionCount: 1,
        devices: [],
        rules: [{ capability: "direct", sources: { mode: "all", sourceIds: [] } }],
      },
    ],
  };
}

describe("device access level picker", () => {
  let host;
  let originalDocument;
  let originalWindow;

  const base = {
    id: "device-voice",
    name: "Studio voice",
    kind: "integration",
    pairedAt: 1,
    lastSeenAt: 2,
    online: true,
    capabilities: {},
    accessLevelId: null,
  };

  const answerToken = { id: "tok_voice", deviceId: "device-voice", scopes: ["answer"], createdAt: 1 };

  const cardProps = (overrides = {}) => ({
    device: { ...base },
    isThis: false,
    tokens: [answerToken],
    expanded: true,
    onToggle: vi.fn(),
    onRevokeDevice: vi.fn(),
    onForgetDevice: vi.fn(),
    onRevokeToken: vi.fn(),
    accessOverview: accessOverview(),
    onSetDeviceLevel: vi.fn(async () => {}),
    ...overrides,
  });

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root");
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });

  async function renderCard(overrides = {}) {
    await act(async () => {
      render(h(DeviceCard, cardProps(overrides)), host);
    });
    return host.querySelector(".devices-card-access select");
  }

  // linkedom's select.value is getter-only, so tests drive a change by
  // defining the value on the element and read the selection from the
  // rendered attribute.
  async function pick(picker, value) {
    Object.defineProperty(picker, "value", { value, configurable: true });
    await act(async () => {
      picker.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
  }

  function selectedValue() {
    return host.querySelector(".devices-card-access select").getAttribute("value");
  }

  function optionLabels(picker) {
    return [...picker.querySelectorAll("option")].map((o) => o.textContent);
  }

  function terms() {
    return host.querySelector(".devices-card-access > .devices-muted").textContent;
  }

  test("offers every level that can answer, by name, and says none refuses questions", async () => {
    const picker = await renderCard();
    expect(optionLabels(picker)).toEqual([
      "No access level — questions refused",
      "Assistant",
      "Voice answers",
    ]);
    expect(selectedValue()).toBe("");
    expect(terms()).toContain("This integration's questions are refused until you choose an access level.");
  });

  test("names what the chosen level lets answers use", async () => {
    await renderCard({ device: { ...base, accessLevelId: "level-voice" } });
    expect(selectedValue()).toBe("level-voice");
    expect(terms()).toContain("Answers use 1 of 2 sources, reviewed under “Open”.");
    await renderCard({ device: { ...base, accessLevelId: "level-wide" } });
    expect(terms()).toContain("Answers use all sources, released without privacy review.");
  });

  test("saves a chosen level with the revision it was shown at, and no level as null", async () => {
    const onSetDeviceLevel = vi.fn(async () => {});
    await pick(await renderCard({ onSetDeviceLevel }), "level-voice");
    expect(onSetDeviceLevel).toHaveBeenCalledWith("device-voice", "level-voice", 4);

    await pick(
      await renderCard({ device: { ...base, accessLevelId: "level-voice" }, onSetDeviceLevel }),
      "",
    );
    expect(onSetDeviceLevel).toHaveBeenLastCalledWith("device-voice", null, undefined);
  });

  test("locks the picker and announces the save while it is in flight", async () => {
    const onSetDeviceLevel = vi.fn(() => new Promise(() => {}));
    await pick(await renderCard({ onSetDeviceLevel }), "level-wide");
    expect(host.querySelector(".devices-card-access select").hasAttribute("disabled")).toBe(true);
    expect(host.querySelector(".devices-card-access [aria-live]").textContent).toBe("Saving…");
  });

  test("a refused save says why and keeps the stored level selected", async () => {
    const onSetDeviceLevel = vi.fn(async () => {
      throw Object.assign(new Error("Conflict"), { status: 409, serverMessage: "stale-revision" });
    });
    await pick(
      await renderCard({ device: { ...base, accessLevelId: "level-voice" }, onSetDeviceLevel }),
      "level-wide",
    );
    await act(async () => {});
    expect(host.querySelector(".devices-card-access [role=alert]")?.textContent).toContain(
      "That access level just changed",
    );
    expect(selectedValue()).toBe("level-voice");
  });

  test("names a level the device is on that can no longer answer", async () => {
    for (const accessLevelId of ["level-gone", "level-reading"]) {
      const picker = await renderCard({ device: { ...base, accessLevelId } });
      expect(selectedValue()).toBe(accessLevelId);
      expect(optionLabels(picker)[0]).toBe("Unavailable access level — questions refused");
      expect(terms()).toContain("this integration's questions are refused");
    }
  });

  test("shows only on integrations: live ones, or revoked ones still on a level", async () => {
    expect(await renderCard({ accessOverview: null })).toBeNull();
    // The operator's own devices read the corpus directly; a level would bound nothing.
    expect(await renderCard({ device: { ...base, kind: "cli" } })).toBeNull();
    expect(await renderCard({ device: { ...base, revokedAt: 3 } })).toBeNull();
    await renderCard({ device: { ...base, revokedAt: 3, accessLevelId: "level-voice" } });
    expect(host.querySelector(".devices-card-access")).not.toBeNull();
  });

  test("a revoked integration shows its kept level as text, and can only be taken off it", async () => {
    const onSetDeviceLevel = vi.fn(async () => {});
    const picker = await renderCard({
      device: { ...base, revokedAt: 3, accessLevelId: "level-voice" },
      onSetDeviceLevel,
    });
    // It cannot be put on another level, so it is offered none.
    expect(picker).toBeNull();
    expect(host.querySelector(".devices-access-level-name")?.textContent).toBe("Voice answers");
    expect(terms()).toContain("A repair brings this integration back on this level");
    const remove = [...host.querySelectorAll(".devices-card-access button")].find(
      (button) => button.textContent === "Remove",
    );
    await act(async () => {
      remove.dispatchEvent(new window.Event("click", { bubbles: true }));
    });
    expect(onSetDeviceLevel).toHaveBeenCalledWith("device-voice", null, undefined);

    await renderCard({ device: { ...base, revokedAt: 3, accessLevelId: "level-gone" } });
    expect(host.querySelector(".devices-access-level-name")?.textContent).toBe("Unavailable access level");
  });
});

describe("devices view access level save", () => {
  let host;
  let originalDocument;
  let originalWindow;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalWindow = globalThis.window;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root");
    apiMocks.listDevices.mockResolvedValue({
      items: [
        {
          id: "device-voice",
          name: "Studio voice",
          kind: "integration",
          pairedAt: Date.now(),
          lastSeenAt: Date.now(),
          online: true,
          capabilities: {},
          accessLevelId: null,
        },
      ],
    });
    apiMocks.getAccessOverview.mockResolvedValue(accessOverview());
    apiMocks.listTokens.mockResolvedValue({
      items: [{ id: "tok_voice", deviceId: "device-voice", scopes: ["answer"], createdAt: 1 }],
    });
    apiMocks.getFleetDoctor.mockResolvedValue({ devices: [] });
    apiMocks.setDeviceAccessLevel.mockReset();
    apiMocks.setDeviceAccessLevel.mockResolvedValue({ deviceId: "device-voice", level: null });
  });

  afterEach(async () => {
    await act(() => render(null, host));
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    apiMocks.listTokens.mockResolvedValue({ items: [] });
    apiMocks.getAccessOverview.mockResolvedValue({ levels: [] });
  });

  async function openCard() {
    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    await vi.waitFor(() => {
      expect(host.querySelector(".devices-card-toggle")).not.toBeNull();
    });
    await act(async () => host.querySelector(".devices-card-toggle").click());
  }

  async function pickInView(value) {
    const picker = host.querySelector(".devices-card-access select");
    Object.defineProperty(picker, "value", { value, configurable: true });
    await act(async () => {
      picker.dispatchEvent(new window.Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  test("a link naming a device opens that device's card", async () => {
    await act(async () => {
      render(h(DevicesView, { focusDeviceId: "device-voice" }), host);
    });
    await vi.waitFor(() => {
      expect(host.querySelector("#device-device-voice.expanded")).not.toBeNull();
    });
    expect(host.querySelector("#device-device-voice .devices-card-access")).not.toBeNull();
  });

  test("a save re-renders the card from what the gateway now says", async () => {
    await openCard();
    apiMocks.listDevices.mockResolvedValue({
      items: [
        {
          id: "device-voice",
          name: "Studio voice",
          kind: "integration",
          pairedAt: Date.now(),
          lastSeenAt: Date.now(),
          online: true,
          capabilities: {},
          accessLevelId: "level-voice",
        },
      ],
    });
    await pickInView("level-voice");
    // The terms line is rendered from the refreshed device, not the pick.
    await vi.waitFor(() => {
      expect(host.querySelector(".devices-card-access > .devices-muted").textContent).toContain(
        "1 of 2 sources, reviewed under “Open”",
      );
    });
  });

  test("a stale revision re-reads the levels, so choosing again sends the new one", async () => {
    await openCard();
    apiMocks.setDeviceAccessLevel.mockRejectedValueOnce(
      Object.assign(new Error("Conflict"), { status: 409, serverMessage: "stale-revision" }),
    );
    const moved = accessOverview();
    moved.levels[0].revision = 5;
    apiMocks.getAccessOverview.mockResolvedValue(moved);
    await pickInView("level-voice");
    expect(host.querySelector(".devices-card-access [role=alert]")?.textContent).toContain(
      "just changed",
    );
    await pickInView("level-voice");
    expect(apiMocks.setDeviceAccessLevel).toHaveBeenLastCalledWith("device-voice", "level-voice", 5);
  });

  test("a device on a level the page has not seen re-reads the levels instead of calling it unavailable", async () => {
    const withNew = accessOverview();
    withNew.levels.push({
      id: "level-new",
      name: "Newer answers",
      revision: 1,
      connectionCount: 0,
      devices: [],
      rules: [{ capability: "answer", sources: { mode: "all", sourceIds: [] }, release: { mode: "unreviewed" } }],
    });
    apiMocks.listDevices.mockResolvedValue({
      items: [
        {
          id: "device-voice",
          name: "Studio voice",
          kind: "integration",
          pairedAt: Date.now(),
          lastSeenAt: Date.now(),
          online: true,
          capabilities: {},
          accessLevelId: "level-new",
        },
      ],
    });
    apiMocks.getAccessOverview
      .mockResolvedValueOnce(accessOverview())
      .mockResolvedValue(withNew);
    await openCard();
    await vi.waitFor(() => {
      expect(
        [...host.querySelectorAll(".devices-card-access option")].map((o) => o.textContent),
      ).toContain("Newer answers");
    });
    expect(host.querySelector(".devices-card-access select").getAttribute("value")).toBe("level-new");
  });

  test("without the access overview the picker stays hidden and the page still renders", async () => {
    apiMocks.getAccessOverview.mockRejectedValue(new Error("unavailable"));
    await openCard();
    expect(host.querySelector(".devices-card-access")).toBeNull();
    expect(host.textContent).toContain("Studio voice");
  });

  test("a save finishing after navigation starts no new roster or access reads", async () => {
    let finish: (value: unknown) => void = () => {};
    apiMocks.setDeviceAccessLevel.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await openCard();
    await pickInView("level-voice");
    expect(apiMocks.setDeviceAccessLevel).toHaveBeenCalledTimes(1);
    await act(async () => { render(h("p", null, "Another page"), host); });
    const devicesBefore = apiMocks.listDevices.mock.calls.length;
    const overviewsBefore = apiMocks.getAccessOverview.mock.calls.length;
    await act(async () => { finish({ deviceId: "device-voice", level: null }); });
    expect(apiMocks.listDevices).toHaveBeenCalledTimes(devicesBefore);
    expect(apiMocks.getAccessOverview).toHaveBeenCalledTimes(overviewsBefore);
    expect(host.textContent).toBe("Another page");
  });

  test("picking a level saves it and refreshes both the devices and the levels", async () => {
    await act(async () => {
      render(h(DevicesView, {}), host);
    });
    await vi.waitFor(() => {
      expect(host.querySelector(".devices-card-toggle")).not.toBeNull();
    });
    const devicesBefore = apiMocks.listDevices.mock.calls.length;
    const overviewsBefore = apiMocks.getAccessOverview.mock.calls.length;

    const toggle = host.querySelector(".devices-card-toggle");
    await act(async () => toggle.click());
    const picker = host.querySelector(".devices-card-access select");
    Object.defineProperty(picker, "value", { value: "level-voice", configurable: true });
    await act(async () => {
      picker.dispatchEvent(new window.Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(apiMocks.setDeviceAccessLevel).toHaveBeenCalledWith("device-voice", "level-voice", 4);
    expect(apiMocks.listDevices.mock.calls.length).toBeGreaterThan(devicesBefore);
    expect(apiMocks.getAccessOverview.mock.calls.length).toBeGreaterThan(overviewsBefore);
  });
});

describe("device roster read lifecycle", () => {
  let host: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    const { document, window } = parseHTML("<html><body><main></main></body></html>");
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", window);
    host = document.querySelector("main") as unknown as HTMLElement;
    apiMocks.listDevices.mockReset().mockResolvedValue({ items: [] });
    apiMocks.listTokens.mockReset().mockResolvedValue({ items: [] });
    apiMocks.getFleetDoctor.mockReset().mockResolvedValue({ devices: [] });
  });
  afterEach(async () => {
    await act(() => render(null, host));
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("a stalled read expires, cancels sibling reads and allows the next poll", async () => {
    let signal: AbortSignal | undefined;
    apiMocks.listDevices.mockImplementationOnce((...args: unknown[]) => {
      signal = args[0] as AbortSignal;
      return new Promise((_resolve, reject) => signal!.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    await act(async () => { render(h(DevicesView, {}), host); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    expect(apiMocks.listDevices).toHaveBeenCalledTimes(1);
    expect(host.querySelector(".skeleton-cards .sr-only")?.textContent).toContain("Loading");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(signal?.aborted).toBe(true);
    expect(apiMocks.listTokens.mock.calls[0]).toEqual([undefined, signal]);
    expect(apiMocks.getFleetDoctor.mock.calls[0]).toEqual([signal]);
    expect(host.textContent).toContain("The gateway didn't answer in time");
    expect(host.querySelector(".skeleton-cards")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(apiMocks.listDevices).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain("The gateway didn't answer in time");
  });

  test("a roster failure cancels sibling reads instead of leaving connections open", async () => {
    let sibling: AbortSignal | undefined;
    apiMocks.listDevices.mockRejectedValueOnce(new Error("Connection closed"));
    apiMocks.listTokens.mockImplementationOnce((...args: unknown[]) => {
      sibling = args[1] as AbortSignal;
      return new Promise((_resolve, reject) => sibling!.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    await act(async () => { render(h(DevicesView, {}), host); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(sibling?.aborted).toBe(true);
    expect(host.textContent).toContain("Connection closed");
    await act(async () => {
      (host.querySelector('[role="alert"] button') as HTMLButtonElement).click();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(host.textContent).not.toContain("Connection closed");
    expect(apiMocks.listDevices).toHaveBeenCalledTimes(2);
  });

  test("navigation cancels a pending roster and ignores a late reply", async () => {
    let signal: AbortSignal | undefined;
    let finish: (value: { items: never[] }) => void = () => {};
    apiMocks.listDevices.mockImplementationOnce((...args: unknown[]) => {
      signal = args[0] as AbortSignal;
      return new Promise((resolve) => { finish = resolve; });
    });
    await act(async () => { render(h(DevicesView, {}), host); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { render(h("p", null, "Another page"), host); });
    expect(signal?.aborted).toBe(true);
    await act(async () => { finish({ items: [] }); });
    expect(host.textContent).toBe("Another page");
  });
});
