// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// How the page keeps up with the relay and the Tailscale device: often while
// the dialog is open, rarely otherwise, and not at all in a hidden tab.

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { parseHTML } from "linkedom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const relay = vi.hoisted(() => ({ relayManagement: vi.fn() }));
const tailscale = vi.hoisted(() => ({ getTailscale: vi.fn() }));
vi.mock("../../lib/cloud-relay-api.js", () => relay);
vi.mock("../../lib/tailscale-api.js", () => tailscale);

// @ts-expect-error — portal modules are plain JS.
import { useRelayStatus, useTailscaleState } from "./public-address.js";

describe.each([
  ["the relay", relay.relayManagement, (watching: boolean) => useRelayStatus(watching)],
  ["the Tailscale device", tailscale.getTailscale, (watching: boolean) => useTailscaleState(true, watching)],
])("following %s", (_what, read, useState) => {
  let host: HTMLElement;
  let shown: unknown[];
  const originals = { document: globalThis.document, window: globalThis.window };

  beforeEach(() => {
    vi.useFakeTimers();
    read.mockReset().mockResolvedValue({ answer: 1 });
    shown = [];
    const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
    Object.assign(globalThis, { document: parsed.document, window: parsed.window });
    host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  });
  afterEach(async () => {
    await act(() => render(null, host));
    vi.useRealTimers();
    Object.assign(globalThis, originals);
  });

  function Probe({ watching }: { watching: boolean }) {
    shown.push(useState(watching));
    return null;
  }
  const mount = (watching: boolean) =>
    act(async () => {
      render(h(Probe, { watching }), host);
      await vi.advanceTimersByTimeAsync(0);
    });
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  test("nothing is known before the first answer", async () => {
    await mount(false);
    expect(shown[0]).toBeNull();
    await pass(0);
    expect(shown.at(-1)).toEqual({ answer: 1 });
  });

  test("it is read every five seconds while watched, every thirty otherwise", async () => {
    await mount(true);
    await pass(5_000);
    expect(read).toHaveBeenCalledTimes(2);
    await mount(false);
    expect(read).toHaveBeenCalledTimes(3);
    await pass(29_999);
    expect(read).toHaveBeenCalledTimes(3);
    await pass(1);
    expect(read).toHaveBeenCalledTimes(4);
  });

  test("a hidden tab does not read", async () => {
    await mount(true);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await pass(15_000);
    expect(read).toHaveBeenCalledTimes(1);
  });

  test("a failed read keeps the last answer", async () => {
    await mount(true);
    read.mockRejectedValue(new Error("offline"));
    await pass(5_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(shown.at(-1)).toEqual({ answer: 1 });
  });

  test("an answer after the page is gone changes nothing, and nothing more is read", async () => {
    let answer!: (value: unknown) => void;
    read.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await mount(true);
    await act(() => render(null, host));
    const before = shown.length;
    answer({ answer: 2 });
    await pass(60_000);
    expect(shown).toHaveLength(before);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

test("a gateway without the device is never asked about it", async () => {
  tailscale.getTailscale.mockReset();
  const parsed = parseHTML("<html><body><main id='root'></main></body></html>");
  const originals = { document: globalThis.document, window: globalThis.window };
  Object.assign(globalThis, { document: parsed.document, window: parsed.window });
  const host = parsed.document.querySelector("#root") as unknown as HTMLElement;
  let state: unknown = "unset";
  await act(() => render(h(() => ((state = useTailscaleState(false)), null), {}), host));
  expect(state).toBeNull();
  expect(tailscale.getTailscale).not.toHaveBeenCalled();
  await act(() => render(null, host));
  Object.assign(globalThis, originals);
});
