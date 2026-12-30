// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { relayAddress, type RelayAddressStatus } from "./relay-address.js";

const ORIGIN = "https://g-fictional1.relay.example.test";

type CertificateState = RelayAddressStatus["certificate"]["state"];

function status(
  over: {
    enabled?: boolean;
    publicOrigin?: string | null;
    enrollment?: RelayAddressStatus["enrollment"]["state"];
    certificate?: CertificateState;
    lastError?: RelayAddressStatus["certificate"]["lastError"];
    answers?: boolean;
  } = {},
): RelayAddressStatus {
  return {
    enabled: over.enabled ?? true,
    ...(over.publicOrigin === null ? {} : { publicOrigin: over.publicOrigin ?? ORIGIN }),
    enrollment: { state: over.enrollment ?? "enrolled" },
    certificate: {
      state: over.certificate ?? "valid",
      ...(over.lastError ? { lastError: over.lastError } : {}),
    },
    publicMcp: { ready: over.answers ?? true },
  };
}

describe("relayAddress", () => {
  test("a connected gateway with an issued certificate is ready", () => {
    expect(relayAddress(status())).toEqual({
      origin: ORIGIN,
      serving: true,
      certificateTrusted: true,
      certificatePending: false,
      ready: true,
    });
  });

  test("has no origin until the relay assigned one", () => {
    expect(relayAddress(status({ publicOrigin: null })).origin).toBeUndefined();
  });

  test("is ready only while connected, with remote access on, reachable and publicly certified", () => {
    expect(relayAddress(status({ certificate: "expiring" })).ready).toBe(true);
    for (const off of [
      { enabled: false },
      { enrollment: "pending" },
      { answers: false },
      { certificate: "bootstrap" },
      { certificate: "expired" },
    ] as const) {
      expect(relayAddress(status(off)).ready).toBe(false);
    }
  });

  test("serves the gateway while on and enrolled, whether or not anything answers there yet", () => {
    expect(relayAddress(status({ answers: false, certificate: "bootstrap" })).serving).toBe(true);
    expect(relayAddress(status({ enabled: false })).serving).toBe(false);
    for (const enrollment of ["unconfigured", "pending", "failed"] as const)
      expect(relayAddress(status({ enrollment })).serving).toBe(false);
  });

  test("its certificate is trusted from being issued until it expires, on or off", () => {
    const trusted = (certificate: CertificateState) =>
      relayAddress(status({ certificate, enabled: false })).certificateTrusted;
    expect(
      (["unconfigured", "bootstrap", "valid", "expiring", "expired", "failed"] as const).filter(
        trusted,
      ),
    ).toEqual(["valid", "expiring"]);
  });

  test("its certificate is pending while the relay enrolls or before one is issued", () => {
    for (const waiting of [
      { enrollment: "pending", certificate: "unconfigured" },
      { certificate: "unconfigured" },
      { certificate: "bootstrap" },
    ] as const)
      expect(relayAddress(status(waiting)).certificatePending).toBe(true);
  });

  test("its certificate is not pending once issued, when off, refused or failed", () => {
    for (const settled of [
      { certificate: "valid" },
      { certificate: "expiring" },
      { enabled: false, certificate: "unconfigured" },
      { enrollment: "failed", certificate: "unconfigured" },
      { certificate: "bootstrap", lastError: "certificate-renewal-failed" },
    ] as const)
      expect(relayAddress(status(settled)).certificatePending).toBe(false);
  });
});
