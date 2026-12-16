// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  enrollmentNonce,
  enrollmentSignatureTranscript,
  hostedGatewayHostname,
  pairingCodeCommitment,
  pairingComparisonCode,
  verifyDeviceSignature,
} from "@omnesis/cloud-relay";
import { BrowserAccountSignIn } from "./account-signin.js";
import type { EnrollmentRequest } from "../push/account-signin-contract.js";

const RELAY = "https://relay.example.test:7443";
const ID = "a".repeat(32);
const CALLBACK = `https://${ID}.chromiumapp.org/omnesis/callback`;
const OPERATION = "11111111-1111-4111-8111-111111111111";
const GATEWAY = "22222222-2222-4222-8222-222222222222";
const ticket = "t".repeat(43);
const launchTicket = "l".repeat(43);
const completion = "c".repeat(43);
const codeNonce = "n".repeat(43);
const fingerprint = "a".repeat(64);
const spki = "b".repeat(64);
const sha = (value: string) => createHash("sha256").update(value).digest("base64url");
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

function fixture(
  options: {
    callback?: string;
    beforeStartResponse?: () => void;
    startLifetimeSeconds?: number;
    directoryOrigin?: string;
    deny?: boolean;
    alterCode?: boolean;
    alterNonce?: boolean;
    launch?: (details: { url: string; interactive: boolean }) => Promise<string | undefined>;
  } = {},
) {
  // The server and browser derive the same hosted DNS name; a separate HTTPS data port is valid.
  const gatewayUrl = `https://${hostedGatewayHostname(GATEWAY, "relay.example.test")}:8443`;
  let start: Record<string, unknown> = {};
  let request: EnrollmentRequest | undefined;
  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("error");
    if (url.pathname === "/_relay/v3/desktop/start") {
      options.beforeStartResponse?.();
      start = body!;
      expect(start.kind).toBe("browser");
      expect(start.redirectUrl).toBe(CALLBACK);
      return json({
        operationId: OPERATION,
        ticket,
        authorizeUrl: `${RELAY}/_relay/v3/desktop/begin?operationId=${OPERATION}&ticket=${launchTicket}`,
        expiresAt: Math.floor(Date.now() / 1000) + (options.startLifetimeSeconds ?? 300),
      });
    }
    if (url.pathname === "/_relay/v3/desktop/redeem") {
      expect(sha(String(body!.verifier))).toBe(start.challenge);
      expect(body).toMatchObject({ operationId: OPERATION, ticket, completion });
      return json({
        status: "approved",
        accountId: "d".repeat(64),
        discoveryToken: "discovery-fixture",
        expiresAt: Math.floor(Date.now() / 1000) + 280,
      });
    }
    if (url.pathname === "/_relay/v3/desktop/cancel") return json({ ok: true });
    if (url.pathname === "/_relay/v3/gateways") {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer discovery-fixture");
      return json({
        gateways: [
          {
            gatewayId: GATEWAY,
            publicOrigin: options.directoryOrigin ?? gatewayUrl,
            displayName: "Example gateway",
            online: true,
          },
        ],
      });
    }
    if (url.pathname === "/_relay/v3/gateway")
      return json({
        binding: { gatewayId: GATEWAY, publicOrigin: gatewayUrl },
        identityToken: "enrollment-fixture",
      });
    if (url.pathname === "/devices/account/config")
      return json({
        accountSignIn: true,
        automaticEnrollment: true,
        gatewayFingerprint: fingerprint,
        gatewaySpkiFingerprint: spki,
      });
    if (url.pathname === "/devices/account/challenge")
      return json({ challenge: pairingCodeCommitment(codeNonce), expiresAt: Date.now() + 120_000 });
    if (url.pathname === "/devices/account/request") {
      request = {
        ...body!,
        devicePublicKey: (body!.deviceKey as { publicKey: string }).publicKey,
      } as unknown as EnrollmentRequest;
      const key = body!.deviceKey as { publicKey: string; challenge: string; signature: string };
      expect(enrollmentNonce(request)).toBe(start.nonce);
      expect(
        verifyDeviceSignature(
          key.publicKey,
          enrollmentSignatureTranscript({
            requestId: request.requestId,
            kind: "browser",
            name: request.name,
            gatewaySpkiFingerprint: spki,
            challenge: key.challenge,
            devicePublicKey: key.publicKey,
          }),
          key.signature,
        ),
      ).toBe(true);
      expect(body!.requireApproval).toBe(true);
      return json({
        status: "pending",
        verificationCode: options.alterCode
          ? "000 000"
          : pairingComparisonCode({ ...request, gatewayFingerprint: fingerprint, codeNonce }),
        codeNonce: options.alterNonce ? "x".repeat(43) : codeNonce,
        expiresAt: Date.now() + 300_000,
      });
    }
    if (url.pathname === "/devices/account/poll") {
      expect(body).toEqual({ requestId: request!.requestId, secret: request!.secret });
      return json({
        status: options.deny ? "denied" : "approved",
        verificationCode: pairingComparisonCode({
          ...request!,
          gatewayFingerprint: fingerprint,
          codeNonce,
        }),
        codeNonce,
        expiresAt: Date.now() + 300_000,
        ...(options.deny ? {} : { pairingCode: "ABCDEF0123" }),
      });
    }
    throw new Error(`Unexpected fixture route ${url.pathname}`);
  });
  const launch = vi.fn(
    options.launch ??
      (async () =>
        options.callback ?? `${CALLBACK}?operationId=${OPERATION}&completion=${completion}`),
  );
  const client = new BrowserAccountSignIn({
    relayUrl: RELAY,
    fetch: transport,
    getRedirectURL: () => CALLBACK,
    launchWebAuthFlow: launch,
    wait: async (signal) => signal.throwIfAborted(),
  });
  return { client, transport, launch, gatewayUrl };
}

describe("extension account sign-in", () => {
  it("binds sign-in to this browser, independently checks the code and returns only an approved pairing", async () => {
    const f = fixture();
    const choices = await f.client.signIn("Personal", AbortSignal.timeout(5000));
    expect(choices).toEqual([
      {
        gatewayId: GATEWAY,
        publicOrigin: f.gatewayUrl,
        displayName: "Example gateway",
        online: true,
      },
    ]);
    const pending = vi.fn();
    const result = await f.client.connect(choices[0], AbortSignal.timeout(5000), pending);
    expect(result).toMatchObject({ gatewayUrl: f.gatewayUrl, pairingCode: "ABCDEF0123" });
    expect(result.verificationCode).toMatch(/^\d{3} \d{3}$/);
    expect(pending).toHaveBeenCalledExactlyOnceWith(result.verificationCode);
    await expect(f.client.connect(choices[0], AbortSignal.timeout(5000), pending)).rejects.toThrow(
      /Sign in again/,
    );
  });

  it("accepts the relay's full lifetime after a slow start request", async () => {
    const initial = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(initial);
    const f = fixture({
      beforeStartResponse: () => {
        clock.mockReturnValue(initial + 5000);
      },
    });
    try {
      await expect(f.client.signIn("Personal", AbortSignal.timeout(5000))).resolves.toHaveLength(1);
      expect(f.launch).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  // The relay states expiry in whole seconds, so the fixture truncates the clock. A pinned clock
  // keeps that truncation from moving the expiry across the client's millisecond bound.
  it("accepts an operation lifetime exactly at the response receipt bound", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    try {
      const f = fixture({ startLifetimeSeconds: 301 });
      await expect(f.client.signIn("Personal", AbortSignal.timeout(5000))).resolves.toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("rejects an operation lifetime beyond the response receipt bound", async () => {
    // 999 ms past the second is where truncation brings a 302-second expiry closest to the bound.
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_999);
    try {
      const f = fixture({ startLifetimeSeconds: 302 });
      await expect(f.client.signIn("Personal", AbortSignal.timeout(5000))).rejects.toThrow(
        /Invalid/,
      );
      expect(f.launch).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    `${CALLBACK}?operationId=${GATEWAY}&completion=${completion}`,
    `${CALLBACK}?operationId=${OPERATION}&completion=${completion}&completion=${completion}`,
    `https://${"b".repeat(32)}.chromiumapp.org/omnesis/callback?operationId=${OPERATION}&completion=${completion}`,
    `${CALLBACK}?operationId=${OPERATION}&completion=${completion}#unexpected`,
  ])(
    "rejects a substituted authentication callback and cancels the operation",
    async (callback) => {
      const f = fixture({ callback });
      await expect(f.client.signIn("Personal", AbortSignal.timeout(5000))).rejects.toThrow(
        /Invalid/,
      );
      expect(f.transport.mock.calls.some(([url]) => String(url).endsWith("/desktop/redeem"))).toBe(
        false,
      );
      expect(f.transport.mock.calls.some(([url]) => String(url).endsWith("/desktop/cancel"))).toBe(
        true,
      );
    },
  );

  it("never sends discovery credentials to an origin supplied in the directory", async () => {
    const f = fixture({ directoryOrigin: "https://attacker.example.test" });
    await expect(f.client.signIn("Personal", AbortSignal.timeout(5000))).rejects.toThrow(/Invalid/);
    expect(f.transport.mock.calls.every(([url]) => new URL(String(url)).origin === RELAY)).toBe(
      true,
    );
  });

  it.each([{ alterCode: true }, { alterNonce: true }])(
    "rejects a comparison code not bound to the gateway challenge (%j)",
    async (options) => {
      const f = fixture(options);
      const choices = await f.client.signIn("Personal", AbortSignal.timeout(5000));
      const pending = vi.fn();
      await expect(
        f.client.connect(choices[0], AbortSignal.timeout(5000), pending),
      ).rejects.toThrow(/Invalid|codes changed/);
      expect(pending).not.toHaveBeenCalled();
    },
  );

  it("reports declined approval without producing a pairing code", async () => {
    const f = fixture({ deny: true });
    const choices = await f.client.signIn("Personal", AbortSignal.timeout(5000));
    await expect(f.client.connect(choices[0], AbortSignal.timeout(5000), vi.fn())).rejects.toThrow(
      /declined/,
    );
  });

  it("cancels promptly while the authentication window remains open", async () => {
    const f = fixture({ launch: () => new Promise(() => {}) });
    const controller = new AbortController();
    const result = f.client.signIn("Personal", controller.signal);
    const assertion = expect(result).rejects.toThrow(/cancel fixture/);
    await vi.waitFor(() => expect(f.launch).toHaveBeenCalled());
    controller.abort(new Error("cancel fixture"));
    await assertion;
    expect(f.transport.mock.calls.some(([url]) => String(url).endsWith("/desktop/cancel"))).toBe(
      true,
    );
  });

  it("refuses another operation while one authentication window is active", async () => {
    const f = fixture({ launch: () => new Promise(() => {}) });
    const controller = new AbortController();
    const pending = f.client.signIn("Personal", controller.signal).catch(() => undefined);
    await vi.waitFor(() => expect(f.launch).toHaveBeenCalled());
    await expect(f.client.signIn("Other", controller.signal)).rejects.toThrow(
      /already in progress/,
    );
    controller.abort();
    await pending;
  });

  it("requires a listed gateway and never grants capture permission itself", async () => {
    const f = fixture();
    const choices = await f.client.signIn("Personal", AbortSignal.timeout(5000));
    await expect(
      f.client.connect(
        { ...choices[0], publicOrigin: "https://attacker.example.test" },
        AbortSignal.timeout(5000),
        vi.fn(),
      ),
    ).rejects.toThrow(/Choose a gateway/);
    expect(f.transport.mock.calls.some(([url]) => String(url).includes("/devices/"))).toBe(false);
  });
});
