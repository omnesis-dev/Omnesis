// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const api = vi.hoisted(() => ({ getTelemetryStatus: vi.fn(), patchAdminConfig: vi.fn() }));
vi.mock("../api.js", () => api);
// @ts-expect-error — portal modules are plain JS without sibling declarations.
import { TelemetryNotice } from "./telemetry.js";

describe("installation telemetry notice", () => {
  let host: HTMLElement;
  let mounted = false;
  const enabled = { enabled: true, configuredEnabled: true, acknowledged: false, forcedDisabled: false, runtimeAllowed: true };

  beforeEach(() => {
    vi.clearAllMocks();
    mounted = false;
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    vi.stubGlobal("document", parsed.document);
    vi.stubGlobal("window", parsed.window);
    vi.stubGlobal("EventSource", undefined);
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
    let saved = { ...enabled };
    api.getTelemetryStatus.mockImplementation(async () => saved);
    api.patchAdminConfig.mockImplementation(async ({ telemetry }) => {
      saved = {
        ...saved,
        ...telemetry,
        ...(telemetry.enabled === undefined ? {} : {
          configuredEnabled: telemetry.enabled,
          enabled: telemetry.enabled && saved.runtimeAllowed && !saved.forcedDisabled,
        }),
      };
      return { ok: true };
    });
  });

  async function unmountFixture() {
    if (!mounted) return;
    mounted = false;
    await act(() => render(null, host));
  }

  afterEach(async () => {
    await unmountFixture();
    vi.unstubAllGlobals();
  });

  async function mount(component = TelemetryNotice) {
    mounted = true;
    await act(async () => { render(h(component, {}), host); });
    await vi.waitFor(() => expect(api.getTelemetryStatus).toHaveBeenCalled());
  }

  test("unmount finishes passive cleanup before its browser globals are restored", async () => {
    await mount();
    const removeListener = vi.spyOn(document, "removeEventListener");
    await unmountFixture();
    expect(removeListener).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    vi.unstubAllGlobals();
  });

  test("unmount reports a cleanup failure instead of swallowing it", async () => {
    await mount();
    const failure = new Error("Synthetic cleanup failure");
    const removeListener = vi.spyOn(document, "removeEventListener").mockImplementationOnce(() => {
      throw failure;
    });
    try {
      await expect(unmountFixture()).rejects.toBe(failure);
    } finally {
      removeListener.mockRestore();
    }
  });

  test("shows a non-modal notice with both choices and exact collection limits", async () => {
    await mount();
    expect(host.querySelector('[role="region"]')).not.toBeNull();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain("Help us improve Omnesis");
    expect(host.textContent).toContain("identifier that changes every month");
    expect(host.textContent).toContain("IP addresses are not retained for analytics");
    expect(host.querySelectorAll("button")).toHaveLength(2);
    expect(host.querySelector('a[href="/portal/settings/config"]')).not.toBeNull();
    await vi.waitFor(() => expect(api.patchAdminConfig).toHaveBeenCalledWith({ telemetry: { noticeShown: true } }));
    expect(api.patchAdminConfig).not.toHaveBeenCalledWith({ telemetry: { enabled: true } });
  });

  test("Agree persists only gateway acknowledgement and does not re-enable telemetry", async () => {
    await mount();
    await act(async () => { (host.querySelector(".btn-primary") as HTMLButtonElement).click(); });
    expect(api.patchAdminConfig).toHaveBeenCalledWith({ telemetry: { acknowledged: true } });
    expect(host.querySelector(".telemetry-notice")).toBeNull();
    // A different browser reads the persisted acknowledgement from the gateway.
    render(null, host);
    api.patchAdminConfig.mockClear();
    api.getTelemetryStatus.mockResolvedValue({ ...enabled, acknowledged: true });
    await mount();
    expect(host.querySelector(".telemetry-notice")).toBeNull();
    expect(api.patchAdminConfig).not.toHaveBeenCalled();
  });

  test("Disable persists disabled preference and acknowledgement before dismissing", async () => {
    await mount();
    await act(async () => { (host.querySelector(".btn-secondary") as HTMLButtonElement).click(); });
    expect(api.patchAdminConfig).toHaveBeenCalledWith({ telemetry: { enabled: false, acknowledged: true } });
    expect(host.querySelector(".telemetry-notice")).toBeNull();
  });

  test.each([
    { ...enabled, enabled: false, configuredEnabled: false },
    { ...enabled, enabled: false, forcedDisabled: true },
    { ...enabled, enabled: false, runtimeAllowed: false },
    { ...enabled, acknowledged: true },
  ])("never prompts when already acknowledged or disabled: %j", async (status) => {
    api.getTelemetryStatus.mockResolvedValue(status);
    await mount();
    expect(host.querySelector(".telemetry-notice")).toBeNull();
  });

  test("does not hide a failed opt-out as if it had been saved", async () => {
    api.patchAdminConfig.mockResolvedValue({ ok: false, status: 500 });
    await mount();
    await act(async () => { (host.querySelector(".btn-secondary") as HTMLButtonElement).click(); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not be saved");
    expect(host.querySelector(".telemetry-notice")).not.toBeNull();
    expect((host.querySelector(".btn-secondary") as HTMLButtonElement).disabled).toBe(false);
  });

  test("refreshes another browser's opt-out when this browser becomes visible", async () => {
    await mount();
    api.getTelemetryStatus.mockResolvedValue({ ...enabled, enabled: false });
    await act(async () => { document.dispatchEvent(new window.Event("visibilitychange")); });
    expect(host.querySelector(".telemetry-notice")).toBeNull();
  });

  test("unavailable telemetry status does not interrupt the portal", async () => {
    api.getTelemetryStatus.mockRejectedValue(new Error("Unavailable"));
    await mount();
    expect(host.textContent).toBe("");
  });

  test("a minimal EventSource shim does not interrupt a gateway with telemetry unavailable", async () => {
    vi.stubGlobal("EventSource", class { close() {} });
    api.getTelemetryStatus.mockResolvedValue({ ...enabled, enabled: false, runtimeAllowed: false });
    await mount();
    expect(host.textContent).toBe("");
  });

  test("an unavailable EventSource does not prevent displaying or acknowledging the notice", async () => {
    vi.stubGlobal("EventSource", class { constructor() { throw new Error("Unavailable"); } });
    await mount();
    expect(host.querySelector(".telemetry-notice")).not.toBeNull();
    await act(async () => { (host.querySelector(".btn-primary") as HTMLButtonElement).click(); });
    expect(host.querySelector(".telemetry-notice")).toBeNull();
  });
});
