// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createPublicKey, generateKeyPairSync, randomUUID, type KeyObject } from "node:crypto";
import { rmSync } from "node:fs";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  deviceKeyBindingTranscript,
  signDeviceTranscript,
  tokenRotationTranscript,
} from "@omnesis/cloud-relay";
import { defaultScopesForDeviceKind } from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import {
  createDevice,
  createPairing,
  getDevice,
  getDeviceEnrollmentPublicKey,
  isRevokedDeviceKey,
  redeemDevicePairing,
} from "../../data/repositories/DeviceRepository.js";
import { createToken, lookupToken } from "../../data/repositories/TokenRepository.js";
import { createServer } from "../../server.js";
import type Database from "better-sqlite3";

const SPKI = "a".repeat(64);

let db: Database.Database;
let dbPath: string;
let app: ReturnType<typeof createServer>;
let adminToken: string;

function deviceKey(): { privateKey: KeyObject; publicKey: string } {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKey,
    publicKey: createPublicKey(privateKey)
      .export({ type: "spki", format: "der" })
      .toString("base64url"),
  };
}

function boot(): void {
  app = createServer(db, undefined, {
    tlsSpkiFingerprintSha256: SPKI,
  } as never);
}

beforeEach(() => {
  dbPath = fixtureJoin(fixtureTmpdir(), `omnesis-device-enrollment-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  const admin = createDevice(db, { name: "Admin phone", kind: "ios" });
  adminToken = createToken(db, admin.id, defaultScopesForDeviceKind("ios")).token;
  boot();
});

afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
});

const json = (token: string | null, body?: unknown, method = "POST"): RequestInit => ({
  method,
  headers: {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

describe("token rotation", () => {
  /** A collector that joined by signing in, so the gateway holds its device key. */
  function enrolledDevice() {
    const key = deviceKey();
    const pending = createPairing(db, {
      kind: "collector",
      scopes: defaultScopesForDeviceKind("collector"),
      enrollment: { method: "automatic", signIn: "google", devicePublicKey: key.publicKey },
    });
    const result = redeemDevicePairing(db, {
      pairingCode: pending.pairingCode,
      expectedKind: "collector",
      capabilities: { suggestedName: "build-01" },
    });
    if (result.outcome !== "paired") throw new Error(result.outcome);
    return { ...result, key };
  }

  async function rotate(device: ReturnType<typeof enrolledDevice>, spki = SPKI) {
    const { challenge } = (await (
      await app.request("/devices/token/challenge", json(device.token, {}))
    ).json()) as { challenge: string };
    const signature = signDeviceTranscript(
      device.key.privateKey,
      tokenRotationTranscript({
        deviceId: device.device.id,
        gatewaySpkiFingerprint: spki,
        challenge,
        devicePublicKey: device.key.publicKey,
      }),
    );
    const send = () =>
      app.request("/devices/token/rotate", json(device.token, { challenge, signature }));
    return { first: await send(), retry: send };
  }

  test("mints a token of the same scopes, keeps the old one for an hour, and a retry is the same answer", async () => {
    const device = enrolledDevice();
    const { first, retry } = await rotate(device);
    expect(first.status).toBe(200);
    const rotated = (await first.json()) as { token: string; tokenId: string };
    expect(lookupToken(db, rotated.token)?.scopes).toEqual(device.scopes);
    expect(lookupToken(db, device.token)).not.toBeNull();
    const again = (await (await retry()).json()) as { token: string };
    expect(again.token).toBe(rotated.token);
  });

  test("refuses a signature over another TLS key", async () => {
    const device = enrolledDevice();
    expect((await rotate(device, "c".repeat(64))).first.status).toBe(403);
  });

  test("refuses a device that never had a device key", async () => {
    const response = await app.request("/devices/token/challenge", json(adminToken, {}));
    const { challenge } = (await response.json()) as { challenge: string };
    const rotateResponse = await app.request(
      "/devices/token/rotate",
      json(adminToken, { challenge, signature: "A".repeat(86) }),
    );
    expect(rotateResponse.status).toBe(409);
    expect(((await rotateResponse.json()) as { code: string }).code).toBe("DEVICE_KEY_REQUIRED");
  });
});

describe("on a gateway where no device joined with a device key", () => {
  test("no token can be rotated", async () => {
    const challenge = await app.request("/devices/token/challenge", json(adminToken, {}));
    expect(challenge.status).toBe(200);
    const response = await app.request(
      "/devices/token/rotate",
      json(adminToken, {
        challenge: ((await challenge.json()) as { challenge: string }).challenge,
        signature: "A".repeat(86),
      }),
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("DEVICE_KEY_REQUIRED");
  });

  test("whoami and the device list keep their shape", async () => {
    const whoami = (await (
      await app.request("/whoami", json(adminToken, undefined, "GET"))
    ).json()) as object;
    expect(Object.keys(whoami).sort()).toEqual(["deviceId", "deviceName", "scopes", "tokenId"]);
    createDevice(db, { name: "Fictional laptop", kind: "cli" });
    boot();
    const devices = (await (
      await app.request("/admin/devices", json(adminToken, undefined, "GET"))
    ).json()) as { items: object[] };
    expect(devices.items.length).toBeGreaterThan(1);
    expect(devices.items.every((device) => !("enrollment" in device))).toBe(true);
  });
});

describe("binding a device key", () => {
  /** A phone paired with a code: the gateway knows its token, not its key. */
  function codePairedPhone(name = "Fictional phone") {
    const pending = createPairing(db, { kind: "ios", scopes: defaultScopesForDeviceKind("ios") });
    const result = redeemDevicePairing(db, {
      pairingCode: pending.pairingCode,
      expectedKind: "ios",
      capabilities: { suggestedName: name },
    });
    if (result.outcome !== "paired") throw new Error(result.outcome);
    return result;
  }

  async function challenge(token: string): Promise<string> {
    const response = await app.request("/devices/key/challenge", json(token, {}));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return ((await response.json()) as { challenge: string }).challenge;
  }

  function signed(deviceId: string, key: ReturnType<typeof deviceKey>, value: string) {
    return {
      devicePublicKey: key.publicKey,
      challenge: value,
      signature: signDeviceTranscript(
        key.privateKey,
        deviceKeyBindingTranscript({ deviceId, challenge: value, devicePublicKey: key.publicKey }),
      ),
    };
  }

  const bind = (token: string, body: unknown) =>
    app.request("/devices/key/bind", json(token, body));

  test("a code-paired device binds its key once, and binding it again is a no-op", async () => {
    const phone = codePairedPhone();
    const key = deviceKey();
    const first = await bind(
      phone.token,
      signed(phone.device.id, key, await challenge(phone.token)),
    );
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ bound: true });
    expect(getDeviceEnrollmentPublicKey(db, phone.device.id)).toBe(key.publicKey);
    const again = await bind(
      phone.token,
      signed(phone.device.id, key, await challenge(phone.token)),
    );
    expect(again.status).toBe(200);
    // The device list reads it as the code pairing it is.
    const devices = (await (
      await app.request("/admin/devices", json(adminToken, undefined, "GET"))
    ).json()) as { items: object[] };
    expect(devices.items.every((device) => !("enrollment" in device))).toBe(true);
  });

  test("a challenge is spent once", async () => {
    const phone = codePairedPhone();
    const key = deviceKey();
    const body = signed(phone.device.id, key, await challenge(phone.token));
    expect((await bind(phone.token, body)).status).toBe(200);
    expect((await bind(phone.token, body)).status).toBe(403);
  });

  test("refuses a signature by another key, for another device, or over a challenge it never issued", async () => {
    const phone = codePairedPhone();
    const other = codePairedPhone("Fictional tablet");
    const key = deviceKey();
    const stranger = deviceKey();
    const value = await challenge(phone.token);
    const wrongKey = {
      ...signed(phone.device.id, stranger, value),
      devicePublicKey: key.publicKey,
    };
    expect((await bind(phone.token, wrongKey)).status).toBe(403);
    // Signed for the other device: this token's device is not the one named.
    expect((await bind(phone.token, signed(other.device.id, key, value))).status).toBe(403);
    const invented = signed(phone.device.id, key, "Y2hhbGxlbmdlY2hhbGxlbmdlY2hhbGxlbmdlY2hhbGw");
    expect((await bind(phone.token, invented)).status).toBe(403);
    expect(getDeviceEnrollmentPublicKey(db, phone.device.id)).toBeNull();
    // A refused attempt leaves the issued challenge usable for an honest retry.
    expect((await bind(phone.token, signed(phone.device.id, key, value))).status).toBe(200);
  });

  test("a device holding another key keeps it", async () => {
    const enrolledKey = deviceKey();
    const pending = createPairing(db, {
      kind: "ios",
      scopes: defaultScopesForDeviceKind("ios"),
      enrollment: { method: "automatic", signIn: "google", devicePublicKey: enrolledKey.publicKey },
    });
    const joined = redeemDevicePairing(db, {
      pairingCode: pending.pairingCode,
      expectedKind: "ios",
      capabilities: { suggestedName: "Signed-in phone" },
    });
    if (joined.outcome !== "paired") throw new Error(joined.outcome);
    const response = await bind(
      joined.token,
      signed(joined.device.id, deviceKey(), await challenge(joined.token)),
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("DEVICE_KEY_DIFFERS");
    const same = await bind(
      joined.token,
      signed(joined.device.id, enrolledKey, await challenge(joined.token)),
    );
    expect(same.status).toBe(200);
  });

  test("a key another device holds is refused", async () => {
    const first = codePairedPhone();
    const second = codePairedPhone("Fictional second phone");
    const key = deviceKey();
    await bind(first.token, signed(first.device.id, key, await challenge(first.token)));
    const response = await bind(
      second.token,
      signed(second.device.id, key, await challenge(second.token)),
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("DEVICE_KEY_HELD_ELSEWHERE");
  });

  test("needs a device token, and a well-formed body", async () => {
    expect((await app.request("/devices/key/challenge", json(null, {}))).status).toBe(401);
    const phone = codePairedPhone();
    const malformed = await bind(phone.token, { devicePublicKey: "short", challenge: "x" });
    expect(malformed.status).toBe(400);
    const extra = await bind(phone.token, {
      ...signed(phone.device.id, deviceKey(), await challenge(phone.token)),
      deviceId: "someone-else",
    });
    expect(extra.status).toBe(400);
  });
});

describe("unpairing", () => {
  function signedInPhone(key = deviceKey()) {
    const pending = createPairing(db, {
      kind: "ios",
      scopes: defaultScopesForDeviceKind("ios"),
      enrollment: { method: "automatic", signIn: "google", devicePublicKey: key.publicKey },
    });
    const joined = redeemDevicePairing(db, {
      pairingCode: pending.pairingCode,
      expectedKind: "ios",
      capabilities: { suggestedName: "Signed-in phone" },
    });
    if (joined.outcome !== "paired") throw new Error(joined.outcome);
    return { ...joined, key };
  }

  test("a device revoking itself leaves its key free to sign in again", async () => {
    const phone = signedInPhone();
    const response = await app.request(
      `/admin/devices/${phone.device.id}`,
      json(phone.token, undefined, "DELETE"),
    );
    expect(response.status).toBe(200);
    expect(getDevice(db, phone.device.id)?.revokedAt).not.toBeNull();
    expect(isRevokedDeviceKey(db, phone.key.publicKey)).toBe(false);
  });

  test("another device revoking it holds its key for the owner", async () => {
    const phone = signedInPhone();
    const response = await app.request(
      `/admin/devices/${phone.device.id}`,
      json(adminToken, undefined, "DELETE"),
    );
    expect(response.status).toBe(200);
    expect(isRevokedDeviceKey(db, phone.key.publicKey)).toBe(true);
  });
});
