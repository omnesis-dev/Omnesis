// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ServeAddress } from "./serve-address.js";
import type { HostTailscale } from "./host-tailscale.js";

const URL_ = "https://studio.example-net.ts.net:8443";

const SERVED = { origin: URL_, funnel: false };

function available(servesGateway: boolean, funnel = false): HostTailscale {
  return {
    state: "available",
    dnsName: "studio.example-net.ts.net",
    version: "1.104.6",
    port: 8443,
    url: URL_,
    servesGateway,
    publicGateway: funnel,
    publicUrls: funnel ? [URL_] : [],
    taken: [],
  };
}

const never = () => new Promise<HostTailscale>(() => {});

describe("ServeAddress", () => {
  const status = vi.fn<() => Promise<HostTailscale>>();
  let address: ServeAddress;

  beforeEach(() => {
    vi.useFakeTimers();
    status.mockReset();
    address = new ServeAddress({ status });
  });
  afterEach(() => vi.useRealTimers());

  test("gives the exact origin, port included, that forwards to this gateway", async () => {
    status.mockResolvedValue(available(true));
    expect(await address.current()).toEqual(SERVED);
  });

  test("says when Funnel opens it to the Internet", async () => {
    status.mockResolvedValue(available(true, true));
    expect(await address.current()).toEqual({ origin: URL_, funnel: true });
  });

  test("gives nothing while Tailscale forwards that name somewhere else, or is not there", async () => {
    status.mockResolvedValue(available(false));
    expect(await address.current()).toBeNull();
    status.mockResolvedValue({ state: "missing", reason: "not installed" });
    expect(await address.current()).toBeNull();
  });

  test("a lookup that never answers is given up on, and requests behind it share its wait", async () => {
    status.mockImplementation(never);
    const first = address.current();
    await vi.advanceTimersByTimeAsync(2_900);
    const second = address.current();
    await vi.advanceTimersByTimeAsync(100);
    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(status).toHaveBeenCalledTimes(1);
  });

  test("the address given moments ago stands in for a failed or slow lookup, then expires", async () => {
    status.mockResolvedValueOnce(available(true)).mockRejectedValue(new Error("tailscale failed"));
    expect(await address.current()).toEqual(SERVED);
    expect(await address.current()).toEqual(SERVED);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await address.current()).toBeNull();
  });

  test("an answer that the address is gone is believed at once", async () => {
    status.mockResolvedValueOnce(available(true)).mockResolvedValueOnce(available(false));
    expect(await address.current()).toEqual(SERVED);
    expect(await address.current()).toBeNull();
  });

  test("a lookup that answers late serves the next request", async () => {
    let answer!: (host: HostTailscale) => void;
    status.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const first = address.current();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await first).toBeNull();
    answer(available(true));
    await vi.advanceTimersByTimeAsync(0);
    status.mockRejectedValueOnce(new Error("tailscale failed"));
    expect(await address.current()).toEqual(SERVED);
  });

  test("a lookup that fails without an Error is a failure like any other", async () => {
    status.mockRejectedValueOnce("tailscale vanished");
    expect(await address.current()).toBeNull();
  });
});
