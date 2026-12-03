// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
// @ts-expect-error portal JS
import { StepUpView, stepUpCeremony } from "./step-up.js";
// @ts-expect-error portal JS
import { confirmAppStepUp, GatewayPasskeyError } from "../lib/gateway-passkey.js";

const CEREMONY = "Y2VyZW1vbnljZXJlbW9ueWNlcmVtb255Y2VyZW1vbnk";
const CALLBACK = `omnesis-step-up://done?ceremony=${CEREMONY}`;
const waiting = {
  action: "Create an access token",
  device: "Fictional iPhone",
  confirmed: false,
  expiresAt: Date.UTC(2028, 0, 1, 9, 35),
  callback: CALLBACK,
};
let host: HTMLElement;
const transport = vi.fn();
beforeEach(() => {
  const dom = parseHTML("<html><body><main></main></body></html>");
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("fetch", transport);
  host = dom.document.querySelector("main") as unknown as HTMLElement;
  transport.mockReset();
});
afterEach(async () => {
  await act(() => render(null, host));
  vi.unstubAllGlobals();
});
const text = () => (host.textContent ?? "").replace(/\s+/g, " ");
const button = () => host.querySelector("button") as HTMLButtonElement | null;
async function show(props: Record<string, unknown>) {
  await act(async () => render(h(StepUpView, props), host));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}
async function click() {
  await act(async () => {
    button()!.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

test("the link names the ceremony in its fragment, and anything else names none", () => {
  expect(stepUpCeremony({ hash: `#${CEREMONY}` })).toBe(CEREMONY);
  for (const hash of ["", "#", "#short", `#${CEREMONY}x`, "#../admin"])
    expect(stepUpCeremony({ hash })).toBeNull();
  expect(stepUpCeremony(undefined)).toBeNull();
});

test("the page names the device and the change, confirms with a passkey and returns to the app", async () => {
  transport.mockResolvedValue(new Response(JSON.stringify(waiting)));
  const confirm = vi.fn().mockResolvedValue(CALLBACK);
  const leave = vi.fn();
  await show({ ceremony: CEREMONY, confirm, leave });
  expect(transport.mock.calls[0]![0]).toBe(`/devices/step-up/${CEREMONY}`);
  expect(text()).toContain("Confirm it's you");
  expect(text()).toContain("Fictional iPhone asks to:");
  expect(host.querySelector(".step-up-action")?.textContent).toBe("Create an access token");
  expect(text()).toContain("Confirm only if you just asked for this in the Omnesis app.");
  await click();
  expect(confirm).toHaveBeenCalledExactlyOnceWith({ ceremony: CEREMONY });
  expect(leave).toHaveBeenCalledExactlyOnceWith(CALLBACK);
  expect(text()).toContain("Confirmed. Return to the app to finish.");
  expect(host.querySelector("a.login-button")?.getAttribute("href")).toBe(CALLBACK);
});

test("a device the gateway can't name is still not named by the app", async () => {
  const { device: _device, ...unnamed } = waiting;
  transport.mockResolvedValue(new Response(JSON.stringify(unnamed)));
  await show({ ceremony: CEREMONY, confirm: vi.fn() });
  expect(text()).toContain("An app on one of your devices asks to:");
});

test("while the prompt is open it can't be pressed again, and a refusal is said in place", async () => {
  transport.mockResolvedValue(new Response(JSON.stringify(waiting)));
  let refuse!: (error: Error) => void;
  const confirm = vi.fn().mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
  const leave = vi.fn();
  await show({ ceremony: CEREMONY, confirm, leave });
  await click();
  expect(button()!.textContent?.trim()).toBe("Waiting for your passkey…");
  expect(button()!.disabled).toBe(true);
  await act(async () => refuse(new GatewayPasskeyError("Choose another passkey.")));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Choose another passkey.");
  confirm.mockRejectedValueOnce(new Error("network"));
  await click();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't confirm. Try again.");
  expect(leave).not.toHaveBeenCalled();
});

test("a ceremony confirmed already offers only the way back; none, gone or unreachable shows nothing waiting", async () => {
  transport.mockResolvedValue(new Response(JSON.stringify({ ...waiting, confirmed: true })));
  await show({ ceremony: CEREMONY, confirm: vi.fn() });
  expect(button()).toBeNull();
  expect(host.querySelector("a.login-button")?.getAttribute("href")).toBe(CALLBACK);
  render(null, host);
  await show({ ceremony: null });
  expect(text()).toContain("Nothing is waiting for your confirmation at this link.");
  for (const outcome of [
    () => transport.mockResolvedValueOnce(new Response("{}", { status: 404 })),
    () => transport.mockRejectedValueOnce(new Error("offline")),
  ]) {
    render(null, host);
    outcome();
    await show({ ceremony: CEREMONY });
    expect(text()).toContain("Nothing is waiting for your confirmation at this link.");
  }
});

test("the page never offers a way back anywhere but the app's own return address", async () => {
  transport.mockResolvedValue(
    new Response(JSON.stringify({ ...waiting, confirmed: true, callback: "https://example.com/" })),
  );
  await show({ ceremony: CEREMONY, confirm: vi.fn() });
  expect(host.querySelector("a")).toBeNull();
});

test("confirming runs the gateway's ceremony and sends the assertion for this ceremony only", async () => {
  const ceremony = { purpose: "step-up", challenge: "c", webauthnChallenge: "w" };
  const proof = { type: "gateway-passkey", challenge: "c" };
  transport
    .mockResolvedValueOnce(new Response(JSON.stringify(ceremony)))
    .mockResolvedValueOnce(new Response(JSON.stringify({ confirmed: true, callback: CALLBACK })));
  const prove = vi.fn().mockResolvedValue(proof);
  expect(await confirmAppStepUp({ ceremony: CEREMONY }, { prove })).toBe(CALLBACK);
  expect(prove).toHaveBeenCalledWith(ceremony, {});
  expect(transport.mock.calls.map(([path]) => path)).toEqual([
    "/devices/step-up/options",
    "/devices/step-up",
  ]);
  expect(JSON.parse(transport.mock.calls[1]![1].body)).toEqual({ ceremony: CEREMONY, proof });
  // A refused passkey and a gone ceremony each say what to do.
  transport.mockResolvedValueOnce(new Response(JSON.stringify(ceremony))).mockResolvedValueOnce(
    new Response("{}", { status: 403 }),
  );
  await expect(confirmAppStepUp({ ceremony: CEREMONY }, { prove })).rejects.toThrow(
    "That passkey is for a different Omnesis account.",
  );
  transport.mockResolvedValueOnce(new Response("{}", { status: 404 }));
  await expect(confirmAppStepUp({ ceremony: CEREMONY }, { prove })).rejects.toThrow(
    "Start again from the app.",
  );
});
