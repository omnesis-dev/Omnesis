// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test, vi } from "vitest";
import { browserPairingTrust } from "./BrowserPairingTrust.js";
import type { TlsLifecycleSnapshot, TlsOwnership } from "@omnesis/core";
import type { ServedResource } from "../../access/served-by-gateway.js";

const DOMAIN = "https://omnesis.example.org";
const PROXY = "https://proxy.example.org:8443";

function snapshot(ownership: TlsOwnership, selfSigned = false): TlsLifecycleSnapshot {
  return {
    ownership,
    served: {
      state: "valid",
      selfSigned,
      names: ["gateway.example.ts.net"],
      notBefore: "2026-09-01T00:00:00.000Z",
      notAfter: "2026-12-01T00:00:00.000Z",
    },
  } as TlsLifecycleSnapshot;
}

function addresses(declared: string[], met: Record<string, Partial<ServedResource>> = {}) {
  const presented = vi.fn(
    async (origins: readonly string[]) =>
      new Map(
        origins.flatMap((origin): Array<[string, ServedResource]> =>
          met[origin]
            ? [
                [
                  origin,
                  { servedByGateway: false, direct: false, publiclyTrusted: false, ...met[origin] },
                ],
              ]
            : [],
        ),
      ),
  );
  return { declared: () => declared, presented };
}

const native = { inContainer: false };

describe("browserPairingTrust", () => {
  test("where Chrome refuses the gateway's certificate, a declared address leading to it is caught", async () => {
    const book = addresses([`${DOMAIN}/omnesis`, PROXY, "not an address"], {
      [DOMAIN]: { servedByGateway: true },
      [PROXY]: { publiclyTrusted: true },
    });
    const { own, trust } = await browserPairingTrust(snapshot("self-signed", true), book, native);
    expect(own).toMatchObject({ status: "untrusted", reason: "self-signed" });
    expect(trust).toEqual({ ownRefused: true, misdeclared: new Set([DOMAIN]) });
    expect(book.presented).toHaveBeenCalledWith([DOMAIN, PROXY]);
  });

  test("the gateway's certificate, publicly trusted at the declared address, is no mistake", async () => {
    const book = addresses([DOMAIN], {
      [DOMAIN]: { servedByGateway: true, publiclyTrusted: true },
    });
    const { trust } = await browserPairingTrust(snapshot("self-signed", true), book, native);
    expect(trust.misdeclared).toEqual(new Set());
  });

  test("a declared address that does not answer from here keeps the owner's word", async () => {
    const { trust } = await browserPairingTrust(
      snapshot("self-signed", true),
      addresses([DOMAIN]),
      native,
    );
    expect(trust.misdeclared).toEqual(new Set());
  });

  test("a Tailscale certificate is trusted at its own name alone, so nothing needs asking", async () => {
    const book = addresses([DOMAIN], { [DOMAIN]: { servedByGateway: true } });
    const { own, trust } = await browserPairingTrust(snapshot("tailscale"), book, native);
    expect(own.status).toBe("trusted");
    expect(trust).toEqual({ ownRefused: true, misdeclared: new Set() });
    expect(book.presented).toHaveBeenCalledWith([]);
  });

  test("a certificate some browsers trust is not called refused", async () => {
    const { own, trust } = await browserPairingTrust(snapshot("mkcert"), addresses([]), native);
    expect(own.reason).toBeNull();
    expect(trust.ownRefused).toBe(false);
  });

  test("in a container the remedy is the one that works there", async () => {
    const { own } = await browserPairingTrust(snapshot("self-signed", true), addresses([]), {
      inContainer: true,
    });
    expect(own.remedy).toContain("mint one on the host");
  });
});
