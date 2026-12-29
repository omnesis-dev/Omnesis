// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as desktop from "./account-desktop-client.js";
import * as network from "./network.js";
import { pairAccountDevice, signInAccountDevice } from "./account-device-pairing.js";
import {
  gatewayBindingSchema,
  certificateFingerprint,
  gatewayBindingNonce,
  validateCertificateDates,
} from "./gateway-binding.js";
import { tlsSpkiFingerprint } from "./pinned-key.js";
import {
  companionEnrollmentTranscript,
  enrollmentNonce,
  enrollmentSignatureTranscript,
  pairingCodeCommitment,
  pairingComparisonCode,
  verifyDeviceSignature,
  type DeviceKeyEvidence,
} from "./device-enrollment.js";
import { googlePairingNonce } from "./google-pairing.js";
import type { authorizeAccountDesktop } from "./account-desktop-client.js";
import type { pinnedGatewayJson } from "./device-pairing.js";
const vectors = JSON.parse(
  await readFile(new URL("../test/identity-vectors.json", import.meta.url), "utf8"),
);
const candidate = gatewayBindingSchema.parse(vectors.gateway),
  accountId = "b".repeat(64);
let directory = "";
beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), "account-device-key-")));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function setup(kind: "cli" | "collector" = "cli") {
  vi.useFakeTimers({ toFake: ["Date"], now: vectors.clock * 1000 });
  const identity = {
    status: "approved" as const,
    discoveryToken: "discovery-only",
    clockOffsetMs: 0,
    accountId,
    expiresAt: vectors.clock + 300,
  };
  let nonce = "",
    code = "",
    approved = false,
    immediate = false,
    companions = false,
    refuseCollector = false;
  // The stand-in gateway's nonce, and the challenge that commits to it.
  const codeNonce = randomBytes(32).toString("base64url");
  const challenge = pairingCodeCommitment(codeNonce);
  const requests: Record<string, unknown>[] = [];
  const authorize = vi.fn<typeof authorizeAccountDesktop>(async (options) => {
    nonce = options.nonce;
    return identity;
  });
  const selected = {
    binding: candidate,
    accountId,
    identityToken: "gateway-scoped-proof",
    expiresAt: identity.expiresAt,
  };
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    expect(init?.headers).toEqual({ authorization: "Bearer discovery-only" });
    return Response.json(
      new URL(String(url)).pathname.endsWith("/gateways")
        ? {
            gateways: [
              {
                gatewayId: candidate.gatewayId,
                publicOrigin: candidate.publicOrigin,
                displayName: "Fictional home",
                online: true,
              },
            ],
          }
        : selected,
    );
  });
  const gatewayJson = vi.fn<typeof pinnedGatewayJson>(async (binding, path, body) => {
    expect(binding).toEqual(candidate);
    if (path === "/devices/account/challenge") {
      expect(body).toEqual({});
      return {
        challenge,
        expiresAt: Date.now() + 120_000,
        ...(companions ? { companion: true } : {}),
      };
    } else if (path === "/devices/account/request") {
      const value = body as {
        requestId: string;
        secret: string;
        kind: "cli";
        name: string;
        identityToken: string;
        deviceKey: DeviceKeyEvidence;
      };
      requests.push(body as Record<string, unknown>);
      expect(value.identityToken).toBe(selected.identityToken);
      expect(googlePairingNonce(value)).not.toBe(nonce);
      expect(enrollmentNonce({ ...value, devicePublicKey: value.deviceKey.publicKey })).toBe(nonce);
      expect(value.deviceKey.challenge).toBe(challenge);
      expect(
        verifyDeviceSignature(
          value.deviceKey.publicKey,
          enrollmentSignatureTranscript({
            ...value,
            gatewaySpkiFingerprint: tlsSpkiFingerprint(candidate.certificate),
            challenge,
            devicePublicKey: value.deviceKey.publicKey,
          }),
          value.deviceKey.signature,
        ),
      ).toBe(true);
      // A device key names the challenge; it is not repeated beside it.
      expect(value).not.toHaveProperty("challenge");
      code = pairingComparisonCode({
        ...value,
        gatewayFingerprint: certificateFingerprint(candidate.certificate),
        codeNonce,
      });
      if (immediate) approved = true;
    } else if (path === "/devices/account/poll") approved = true;
    else if (path === "/devices/pair") {
      expect(approved).toBe(true);
      if (refuseCollector && (body as { pairingCode: string }).pairingCode === "collector-code")
        throw new Error("Fictional refusal");
      return {
        token: "stable-device-credential",
        device: { id: randomUUID(), kind },
        scopes: ["read:all"],
        ...((body as { pairingCode: string }).pairingCode === "collector-code"
          ? { token: "collector-credential", device: { id: randomUUID(), kind: "collector" } }
          : {}),
      };
    } else if (path === "/devices/direct-candidates") return { version: 1, candidates: [] };
    else throw new Error("Unexpected endpoint");
    return {
      status: approved ? "approved" : "pending",
      verificationCode: code,
      codeNonce,
      expiresAt: Date.now() + 60_000,
      ...(approved ? { pairingCode: "approved-only-code" } : {}),
      ...(approved && requests.at(-1)?.companion ? { companionPairingCode: "collector-code" } : {}),
    };
  });
  const selectGateway = vi.fn(async () => candidate.gatewayId),
    confirm = vi.fn(async () => true),
    wait = vi.fn(async () => {}),
    deviceKeyFile = join(directory, "device.json.key");
  return {
    requests,
    deviceKeyFile,
    approveImmediately() {
      immediate = true;
    },
    /** A gateway that lets a computer's collector join with it, and may still refuse one. */
    takeCompanions(options: { refuse?: boolean } = {}) {
      companions = true;
      refuseCollector = options.refuse ?? false;
    },
    challenge,
    identity,
    selected,
    authorize,
    transport,
    gatewayJson,
    selectGateway,
    confirm,
    run: (overrides: Partial<Parameters<typeof pairAccountDevice>[0]> = {}) =>
      pairAccountDevice(
        {
          relayUrl: "https://relay.example.test",
          kind,
          name: "Fictional terminal",
          deviceKeyFile,
          confirm,
          selectGateway,
          ...overrides,
        },
        { authorize, fetch: transport, gatewayJson, wait },
      ),
  };
}
test("account sign-in takes a single gateway without asking and preserves trusted approval plus strict TLS pairing", async () => {
  const f = setup();
  const result = await f.run();
  expect(f.selectGateway).not.toHaveBeenCalled();
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(f.requests[0]).toMatchObject({ requireApproval: true });
  expect(f.requests[0]).not.toHaveProperty("proof");
  if (process.platform !== "win32") {
    expect((await stat(f.deviceKeyFile)).mode & 0o777).toBe(0o600);
  }
  expect(result).toMatchObject({
    homeName: "Fictional home",
    token: "stable-device-credential",
    kind: "cli",
    gatewayUrl: candidate.publicOrigin,
    tlsSpkiFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(f.gatewayJson.mock.calls.map(([, path]) => path)).toEqual([
    "/devices/account/challenge",
    "/devices/account/request",
    "/devices/account/poll",
    "/devices/pair",
    "/devices/direct-candidates",
  ]);
});
test("changed account, lifetime, gateway identity or origin is refused before provisional gateway traffic", async () => {
  for (const change of [
    { accountId: "c".repeat(64) },
    { expiresAt: vectors.clock + 301 },
    { expiresAt: vectors.clock - 1 },
    { binding: { ...candidate, gatewayId: randomUUID() } },
    { binding: { ...candidate, publicOrigin: "https://other.example.test" } },
  ]) {
    const f = setup();
    Object.assign(f.selected, change);
    await expect(f.run()).rejects.toThrow();
    expect(f.gatewayJson).not.toHaveBeenCalled();
  }
});
test("empty directories, unlisted choices, denied comparison and missing approval never issue data credentials", async () => {
  const empty = setup();
  empty.transport.mockResolvedValue(Response.json({ gateways: [] }));
  await expect(empty.run()).rejects.toThrow("No gateways");
  expect(empty.gatewayJson).not.toHaveBeenCalled();
  const unlisted = setup();
  unlisted.transport.mockImplementation(async (url) =>
    Response.json(
      new URL(String(url)).pathname.endsWith("/gateways")
        ? {
            gateways: [
              {
                gatewayId: candidate.gatewayId,
                publicOrigin: candidate.publicOrigin,
                online: true,
              },
              {
                gatewayId: randomUUID(),
                publicOrigin: "https://other.example.test",
                online: false,
              },
            ],
          }
        : unlisted.selected,
    ),
  );
  unlisted.selectGateway.mockResolvedValue(randomUUID());
  await expect(unlisted.run()).rejects.toThrow("Choose one");
  expect(unlisted.selectGateway).toHaveBeenCalledOnce();
  expect(unlisted.gatewayJson).not.toHaveBeenCalled();
  const denied = setup();
  denied.confirm.mockResolvedValue(false);
  await expect(denied.run()).rejects.toThrow("cancelled");
  expect(denied.gatewayJson.mock.calls.map(([, path]) => path)).toEqual([
    "/devices/account/challenge",
    "/devices/account/request",
  ]);
});

test("installed account pairing defaults use the native browser client and pinned transport", async () => {
  const f = setup();
  vi.spyOn(desktop, "authorizeAccountDesktop").mockImplementation(f.authorize);

  vi.stubGlobal("fetch", f.transport);
  const result = await pairAccountDevice(
    {
      relayUrl: "https://relay.example.test",
      kind: "cli",
      name: "Fictional terminal",
      deviceKeyFile: f.deviceKeyFile,
      confirm: f.confirm,
      selectGateway: f.selectGateway,
    },
    { gatewayJson: f.gatewayJson, wait: async () => {} },
  );
  expect(result.token).toBe("stable-device-credential");
  vi.spyOn(network, "connectOrigin").mockRejectedValue(new Error("Synthetic TLS peer unavailable"));
  await expect(
    pairAccountDevice({
      relayUrl: "https://relay.example.test",
      kind: "cli",
      name: "Fictional terminal",
      deviceKeyFile: f.deviceKeyFile,
      confirm: f.confirm,
      selectGateway: f.selectGateway,
    }),
  ).rejects.toThrow("Synthetic TLS peer unavailable");
});

test("an approved reply still requires code comparison and forwards the sign-in proof", async () => {
  const f = setup();
  const proof = {
    type: "google" as const,
    idToken: "header.payload.signature",
    salt: randomBytes(32).toString("base64url"),
  };
  const onConnectCode = vi.fn();
  const original = f.authorize.getMockImplementation()!;
  f.authorize.mockImplementation(async (options, dependencies) => {
    expect(options.onConnectCode).toBe(onConnectCode);
    return { ...(await original(options, dependencies)), signInProof: proof };
  });
  f.approveImmediately();
  const result = await pairAccountDevice(
    {
      relayUrl: "https://relay.example.test",
      kind: "cli",
      name: "Fictional terminal",
      deviceKeyFile: f.deviceKeyFile,
      confirm: f.confirm,
      selectGateway: f.selectGateway,
      onConnectCode,
    },
    {
      authorize: f.authorize,
      fetch: f.transport,
      gatewayJson: f.gatewayJson,
      wait: async () => {},
    },
  );
  expect(result.token).toBe("stable-device-credential");
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(f.requests[0]).toMatchObject({ proof });
  expect(f.gatewayJson.mock.calls.map(([, path]) => path)).toEqual([
    "/devices/account/challenge",
    "/devices/account/request",
    "/devices/pair",
    "/devices/direct-candidates",
  ]);
});

test.each(["cli", "collector"] as const)(
  "first contact for %s requires approval and independently confirmed codes before redemption",
  async (kind) => {
    const confirmed = setup(kind);
    const joined = await confirmed.run();
    expect(joined.kind).toBe(kind);
    expect(confirmed.requests[0]).toMatchObject({ requireApproval: true });
    expect(confirmed.confirm).toHaveBeenCalledOnce();

    // Even an approved response cannot replace the requesting person's comparison.
    const cancelled = setup(kind);
    cancelled.approveImmediately();
    cancelled.confirm.mockResolvedValue(false);
    await expect(cancelled.run()).rejects.toThrow("cancelled");
    expect(cancelled.requests[0]).toMatchObject({ requireApproval: true });
    expect(cancelled.confirm).toHaveBeenCalledOnce();
    expect(cancelled.gatewayJson.mock.calls.map(([, path]) => path)).not.toContain("/devices/pair");
  },
);

test("the device key file is created once, private, and reused; an unreadable one stops pairing", async () => {
  const first = setup();
  await first.run();
  const saved = await readFile(first.deviceKeyFile, "utf8");
  const firstKey = (first.requests[0]!.deviceKey as DeviceKeyEvidence).publicKey;
  const second = setup();
  await second.run();
  expect(await readFile(second.deviceKeyFile, "utf8")).toBe(saved);
  expect((second.requests[0]!.deviceKey as DeviceKeyEvidence).publicKey).toBe(firstKey);
  await writeFile(second.deviceKeyFile, "not a key");
  const broken = setup();
  await expect(broken.run()).rejects.toThrow("device key could not be read");
  expect(broken.authorize).not.toHaveBeenCalled();
});

test("a malformed challenge reply refuses to send the enrollment request", async () => {
  const f = setup();
  f.gatewayJson.mockImplementationOnce(async () => ({ challenge: "short", expiresAt: 1 }));
  await expect(f.run()).rejects.toThrow();
  expect(f.requests).toEqual([]);
});

test("an unnamed headless gateway still requires comparison and receives the collector's storage requirement", async () => {
  const f = setup("collector"),
    original = f.transport.getMockImplementation()!;
  f.transport.mockImplementation(async (url, init) => {
    const response = await original(url, init);
    return new URL(String(url)).pathname.endsWith("/gateways")
      ? Response.json({
          gateways: [
            { gatewayId: candidate.gatewayId, publicOrigin: candidate.publicOrigin, online: true },
          ],
        })
      : response;
  });
  const result = await pairAccountDevice(
    {
      relayUrl: "https://relay.example.test",
      kind: "collector",
      name: "Fictional collector",
      deviceKeyFile: f.deviceKeyFile,
      requireEncryptedStorage: true,
      confirm: f.confirm,
      selectGateway: f.selectGateway,
    },
    {
      authorize: f.authorize,
      fetch: f.transport,
      gatewayJson: f.gatewayJson,
      wait: async () => {},
    },
  );
  expect(result).not.toHaveProperty("homeName");
  expect(result).toMatchObject({
    kind: "collector",
    gatewayUrl: candidate.publicOrigin,
    token: "stable-device-credential",
  });
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(f.requests[0]).toMatchObject({ requireApproval: true });
  expect(f.gatewayJson.mock.calls.find(([, path]) => path === "/devices/pair")?.[2]).toMatchObject({
    pairingCode: "approved-only-code",
    capabilities: {
      requiresEncryptedStorage: true,
      platform: "collector",
      tls: { mode: "pinned-key-strict" },
    },
  });
});

const approvedGateway = () => ({
  gatewayUrl: candidate.publicOrigin,
  gatewayFingerprint: certificateFingerprint(candidate.certificate),
  tlsSpkiFingerprint: tlsSpkiFingerprint(candidate.certificate),
});
const directoryChoice = (
  gatewayId = candidate.gatewayId,
  publicOrigin = candidate.publicOrigin,
) => ({ gatewayId, publicOrigin, online: true });

test.each([false, true])(
  "collector enrollment uses the approved home before issuance without another picker (sibling=%s)",
  async (sibling) => {
    const f = setup("collector");
    f.transport.mockImplementation(async (url) =>
      Response.json(
        new URL(String(url)).pathname.endsWith("/gateways")
          ? {
              gateways: [
                directoryChoice(),
                ...(sibling ? [directoryChoice(randomUUID(), "https://other.example.test")] : []),
              ],
            }
          : f.selected,
      ),
    );
    const result = await f.run({ expectedGateway: approvedGateway() });
    expect(result.gatewayUrl).toBe(candidate.publicOrigin);
    expect(result.kind).toBe("collector");
    expect(f.selectGateway).not.toHaveBeenCalled();
    expect(f.confirm).toHaveBeenCalledOnce();
    expect(f.gatewayJson.mock.calls.some(([, path]) => path === "/devices/pair")).toBe(true);
  },
);

test.each([
  "empty",
  "ambiguous-origin",
  "ambiguous-canonical-origin",
  "account-switched",
  "aborted",
])("approved collector home refuses %s before any gateway enrollment", async (failure) => {
  const f = setup("collector");
  const controller = new AbortController();
  f.transport.mockImplementation(async (url) => {
    if (new URL(String(url)).pathname.endsWith("/gateways")) {
      const gateways =
        failure === "empty"
          ? []
          : failure === "ambiguous-origin" || failure === "ambiguous-canonical-origin"
            ? [
                directoryChoice(),
                directoryChoice(
                  randomUUID(),
                  candidate.publicOrigin + (failure === "ambiguous-canonical-origin" ? "/" : ""),
                ),
              ]
            : [directoryChoice()];
      if (failure === "aborted") controller.abort();
      return Response.json({ gateways });
    }
    return Response.json(f.selected);
  });
  if (failure === "account-switched") f.selected.accountId = "c".repeat(64);
  await expect(
    f.run({ expectedGateway: approvedGateway(), signal: controller.signal }),
  ).rejects.toThrow();
  expect(f.selectGateway).not.toHaveBeenCalled();
  expect(f.gatewayJson).not.toHaveBeenCalled();
  expect(f.confirm).not.toHaveBeenCalled();
  expect(f.requests).toEqual([]);
});

test.each([
  null,
  {},
  { ...approvedGateway(), gatewayUrl: candidate.publicOrigin + "/path" },
  { ...approvedGateway(), gatewayUrl: candidate.publicOrigin + "/" },
  { ...approvedGateway(), gatewayFingerprint: "invalid" },
  { ...approvedGateway(), tlsSpkiFingerprint: "invalid" },
])("malformed approved identity refuses before authorization or key creation", async (expected) => {
  const f = setup("collector");
  await expect(
    f.run({
      expectedGateway: expected as unknown as NonNullable<
        Parameters<typeof pairAccountDevice>[0]["expectedGateway"]
      >,
    }),
  ).rejects.toThrow();
  expect(f.authorize).not.toHaveBeenCalled();
  expect(f.transport).not.toHaveBeenCalled();
  expect(f.gatewayJson).not.toHaveBeenCalled();
  await expect(stat(f.deviceKeyFile)).rejects.toMatchObject({ code: "ENOENT" });
});

test("approved identity is copied before asynchronous authorization and cannot be retargeted", async () => {
  const f = setup("collector");
  const expected = approvedGateway();
  const authorize = f.authorize.getMockImplementation()!;
  f.authorize.mockImplementation(async (...args) => {
    expected.gatewayUrl = "https://other.example.test";
    expected.tlsSpkiFingerprint = "0".repeat(64);
    return authorize(...args);
  });
  expect((await f.run({ expectedGateway: expected })).gatewayUrl).toBe(candidate.publicOrigin);
  expect(f.selectGateway).not.toHaveBeenCalled();
});

test("the approved collector searches the complete paginated directory without a first-page fallback", async () => {
  const f = setup("collector"),
    sibling = directoryChoice(randomUUID(), "https://other.example.test");
  f.transport.mockImplementation(async (url) => {
    const target = new URL(String(url));
    if (!target.pathname.endsWith("/gateways")) return Response.json(f.selected);
    return Response.json(
      target.searchParams.has("after")
        ? { gateways: [directoryChoice()] }
        : { gateways: [sibling], nextCursor: sibling.gatewayId },
    );
  });
  expect((await f.run({ expectedGateway: approvedGateway() })).gatewayUrl).toBe(
    candidate.publicOrigin,
  );
  expect(f.selectGateway).not.toHaveBeenCalled();
  expect(
    f.transport.mock.calls.filter(([url]) => new URL(String(url)).pathname.endsWith("/gateways")),
  ).toHaveLength(2);
});

test("unconstrained account enrollment retains its ordinary multi-home picker", async () => {
  const f = setup();
  f.transport.mockImplementation(async (url) =>
    Response.json(
      new URL(String(url)).pathname.endsWith("/gateways")
        ? {
            gateways: [
              directoryChoice(),
              directoryChoice(randomUUID(), "https://other.example.test"),
            ],
          }
        : f.selected,
    ),
  );
  expect((await f.run()).gatewayUrl).toBe(candidate.publicOrigin);
  expect(f.selectGateway).toHaveBeenCalledOnce();
});

test.each(["only-other", "changed-key"] as const)(
  "approved collector refuses an otherwise valid %s binding before gateway traffic",
  async (failure) => {
    const f = setup("collector"),
      vector = vectors.spkiVectors[1];
    const approvedCertificate = new X509Certificate(vector.certificate);
    const selectedCertificate = new X509Certificate(
      failure === "changed-key" ? vector.replacementCertificate : vector.certificate,
    );
    const now =
      Math.max(
        Date.parse(approvedCertificate.validFrom),
        Date.parse(selectedCertificate.validFrom),
      ) + 1000;
    expect(now).toBeLessThan(
      Math.min(Date.parse(approvedCertificate.validTo), Date.parse(selectedCertificate.validTo)),
    );
    vi.setSystemTime(now);
    f.identity.expiresAt = Math.floor(now / 1000) + 300;
    f.selected.expiresAt = f.identity.expiresAt;
    const selected = {
      ...candidate,
      gatewayId: failure === "only-other" ? randomUUID() : candidate.gatewayId,
      publicOrigin: "https://gateway.example.test",
      certificate: selectedCertificate.toString(),
    };
    expect(() => gatewayBindingNonce(selected)).not.toThrow();
    expect(() => validateCertificateDates(selectedCertificate)).not.toThrow();
    const expectedGateway =
      failure === "changed-key"
        ? {
            gatewayUrl: selected.publicOrigin,
            gatewayFingerprint: certificateFingerprint(vector.certificate),
            tlsSpkiFingerprint: tlsSpkiFingerprint(vector.certificate),
          }
        : approvedGateway();
    if (failure === "changed-key")
      expect(tlsSpkiFingerprint(selected.certificate)).not.toBe(expectedGateway.tlsSpkiFingerprint);
    else expect(selected.publicOrigin).not.toBe(expectedGateway.gatewayUrl);
    f.selected.binding = selected;
    f.transport.mockImplementation(async (url) =>
      Response.json(
        new URL(String(url)).pathname.endsWith("/gateways")
          ? { gateways: [directoryChoice(selected.gatewayId, selected.publicOrigin)] }
          : f.selected,
      ),
    );
    await expect(f.run({ expectedGateway })).rejects.toThrow(
      failure === "changed-key"
        ? "approved library identity changed"
        : "approved library is unavailable",
    );
    expect(f.selectGateway).not.toHaveBeenCalled();
    expect(f.gatewayJson).not.toHaveBeenCalled();
    expect(f.confirm).not.toHaveBeenCalled();
    expect(f.requests).toEqual([]);
  },
);

test("a desktop can require a prior choice to be checked even if only one home remains", async () => {
  const f = setup();
  f.selectGateway.mockRejectedValue(new Error("The selected home changed"));
  await expect(f.run({ confirmSingleGateway: true })).rejects.toThrow("The selected home changed");
  expect(f.selectGateway).toHaveBeenCalledOnce();
  expect(f.gatewayJson).not.toHaveBeenCalled();
});

describe("a computer that also collects", () => {
  const collector = () => ({
    name: "Fictional computer",
    deviceKeyFile: join(directory, "collector.key"),
  });

  test("joins with its collector in one sign-in and one approval", async () => {
    const f = setup();
    f.takeCompanions();
    const result = await f.run({ collector: collector() });
    expect(f.authorize).toHaveBeenCalledOnce();
    expect(f.confirm).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ kind: "cli", token: "stable-device-credential" });
    expect(result.companion).toMatchObject({
      kind: "collector",
      token: "collector-credential",
      homeName: "Fictional home",
      gatewayUrl: result.gatewayUrl,
      gatewayFingerprint: result.gatewayFingerprint,
    });
    const request = f.requests[0] as {
      requestId: string;
      deviceKey: DeviceKeyEvidence;
      companion: { name: string; publicKey: string; signature: string; endorsement: string };
    };
    const transcript = companionEnrollmentTranscript({
      requestId: request.requestId,
      gatewaySpkiFingerprint: tlsSpkiFingerprint(candidate.certificate),
      challenge: f.challenge,
      devicePublicKey: request.deviceKey.publicKey,
      companionName: "Fictional computer",
      companionPublicKey: request.companion.publicKey,
    });
    const { companion } = request;
    expect(verifyDeviceSignature(companion.publicKey, transcript, companion.signature)).toBe(true);
    expect(
      verifyDeviceSignature(request.deviceKey.publicKey, transcript, companion.endorsement),
    ).toBe(true);
  });

  test("asks a gateway that does not take one for the app alone", async () => {
    const f = setup();
    const result = await f.run({ collector: collector() });
    // Such a gateway refuses a request with a field it does not know.
    expect(f.requests[0]).not.toHaveProperty("companion");
    expect(result.token).toBe("stable-device-credential");
    expect(result).not.toHaveProperty("companion");
  });

  test("signs the collector's name as the gateway reads it", async () => {
    const f = setup();
    f.takeCompanions();
    const result = await f.run({ collector: { ...collector(), name: "Fictional computer " } });
    expect(f.requests[0]).toMatchObject({ companion: { name: "Fictional computer" } });
    expect(result.companion).toBeDefined();
  });

  test("keeps the app's own pairing when the collector is refused", async () => {
    const f = setup();
    f.takeCompanions({ refuse: true });
    const result = await f.run({ collector: collector() });
    expect(result.token).toBe("stable-device-credential");
    expect(result).not.toHaveProperty("companion");
  });
});

describe("a sign-in made before the library was chosen", () => {
  const prepare = (f: ReturnType<typeof setup>, name = "Fictional terminal") =>
    signInAccountDevice(
      {
        relayUrl: "https://relay.example.test",
        kind: "cli",
        name,
        signal: new AbortController().signal,
      },
      { authorize: f.authorize },
    );

  test("joins it without another one, and its key becomes the install's", async () => {
    const f = setup();
    const signIn = await prepare(f);
    await expect(stat(f.deviceKeyFile)).rejects.toThrow();
    expect((await f.run({ signIn })).token).toBe("stable-device-credential");
    expect(f.authorize).toHaveBeenCalledOnce();
    expect(f.requests[0]).toMatchObject({
      requestId: signIn.request.requestId,
      deviceKey: { publicKey: signIn.deviceKey.publicKey },
    });
    // The next one is a new request under the same key.
    await f.run();
    expect(f.authorize).toHaveBeenCalledTimes(2);
    expect(f.requests[1]).toMatchObject({ deviceKey: { publicKey: signIn.deviceKey.publicKey } });
    expect(f.requests[1]!.requestId).not.toBe(signIn.request.requestId);
  });

  test("is made again when it is about to end, or names another key or name", async () => {
    const ending = setup();
    const signIn = await prepare(ending);
    const authorization = { ...signIn.authorization, expiresAt: vectors.clock + 10 };
    await ending.run({ signIn: { ...signIn, authorization } });
    expect(ending.authorize).toHaveBeenCalledTimes(2);

    // The install kept a key by now, which the new sign-in does not name.
    const other = setup();
    await other.run();
    other.authorize.mockClear();
    await other.run({ signIn: await prepare(other) });
    expect(other.authorize).toHaveBeenCalledTimes(2);

    const renamed = setup();
    await renamed.run({
      signIn: await prepare(renamed, "Another terminal"),
      deviceKeyFile: join(directory, "renamed.key"),
    });
    expect(renamed.authorize).toHaveBeenCalledTimes(2);
  });
});
