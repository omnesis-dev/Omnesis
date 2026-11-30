// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A device keeps its identity when it moves between pairing with a code and
 * signing in: a code-paired device binds its key to its row, a sign-in with
 * that key lands on the row, and a device that unpaired itself comes back to
 * its row while one the owner revoked waits for the owner.
 */

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { AccountId, defaultScopesForDeviceKind, SourceType } from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import {
  bindDeviceKey,
  createPairing,
  deleteDevice,
  devicesJoinedWithSignIn,
  getDevice,
  getDeviceEnrollmentPublicKey,
  isRevokedDeviceKey,
  listDevices,
  redeemDevicePairing,
  revokeDevice,
  type PairingEnrollment,
} from "./DeviceRepository.js";
import { createSource, getSource } from "./SourceRepository.js";
import { lookupToken } from "./TokenRepository.js";
import type { DeviceCapability, DeviceKind } from "@omnesis/types";
import type Database from "better-sqlite3";

const PHONE_KEY = "phone-device-key";
const OTHER_KEY = "other-device-key";

let db: Database.Database;
let path: string;

beforeEach(() => {
  path = fixtureJoin(fixtureTmpdir(), `omnesis-same-device-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
});

function signIn(
  key: string,
  method: PairingEnrollment["method"] = "automatic",
  signInId = "google-owner",
): PairingEnrollment {
  return { method, signIn: "google", signInId, devicePublicKey: key };
}

function redeem(
  enrollment: PairingEnrollment | undefined,
  capabilities: DeviceCapability,
  options: { kind?: DeviceKind; online?: string[] } = {},
) {
  const kind = options.kind ?? "ios";
  const pending = createPairing(db, {
    kind,
    scopes: defaultScopesForDeviceKind(kind),
    ...(enrollment ? { enrollment } : {}),
  });
  return redeemDevicePairing(db, {
    pairingCode: pending.pairingCode,
    expectedKind: kind,
    capabilities,
    onlineDeviceIds: (options.online ?? []) as never,
  });
}

function paired(result: ReturnType<typeof redeem>) {
  if (result.outcome !== "paired")
    throw new Error(`expected paired, got ${JSON.stringify(result)}`);
  return result;
}

/** A phone paired with a QR code, hosting one source, as most installs are today. */
function codePairedPhone() {
  const phone = paired(
    redeem(undefined, { suggestedName: "Fictional iPhone", installId: "install-phone" }),
  );
  const source = createSource(db, {
    type: SourceType("apple-health"),
    accountId: AccountId("local"),
    deviceId: phone.device.id,
  });
  return { ...phone, sourceId: source.id };
}

describe("binding a code-paired device's key", () => {
  test("fills the empty slot, keeps the row a code pairing, and is idempotent", () => {
    const phone = codePairedPhone();
    expect(bindDeviceKey(db, phone.device.id, PHONE_KEY)).toBe("bound");
    expect(getDeviceEnrollmentPublicKey(db, phone.device.id)).toBe(PHONE_KEY);
    // Nothing about how it joined changes, so every client reads the row as before.
    expect(getDevice(db, phone.device.id)).not.toHaveProperty("enrollment");
    expect(JSON.stringify(listDevices(db))).not.toContain("enrollment");
    expect(bindDeviceKey(db, phone.device.id, PHONE_KEY)).toBe("already");
  });

  test("never replaces a key the row holds", () => {
    const joined = paired(redeem(signIn(PHONE_KEY), { suggestedName: "Signed in" }));
    expect(bindDeviceKey(db, joined.device.id, OTHER_KEY)).toBe("differs");
    expect(getDeviceEnrollmentPublicKey(db, joined.device.id)).toBe(PHONE_KEY);
    expect(bindDeviceKey(db, joined.device.id, PHONE_KEY)).toBe("already");
  });

  test("never takes a key another device of the kind holds", () => {
    const holder = paired(redeem(signIn(PHONE_KEY), { suggestedName: "Holder" }));
    const phone = codePairedPhone();
    expect(bindDeviceKey(db, phone.device.id, PHONE_KEY)).toBe("held-elsewhere");
    expect(getDeviceEnrollmentPublicKey(db, phone.device.id)).toBeNull();
    expect(getDeviceEnrollmentPublicKey(db, holder.device.id)).toBe(PHONE_KEY);
  });

  test("a revoked or missing row binds nothing", () => {
    const phone = codePairedPhone();
    revokeDevice(db, phone.device.id);
    expect(bindDeviceKey(db, phone.device.id, PHONE_KEY)).toBe("missing");
    expect(bindDeviceKey(db, "00000000-0000-4000-8000-000000000000" as never, PHONE_KEY)).toBe(
      "missing",
    );
    expect(getDeviceEnrollmentPublicKey(db, phone.device.id)).toBeNull();
  });

  test("releases a hold left by an earlier revocation, since the owner paired it again with a code", () => {
    const joined = paired(
      redeem(signIn(PHONE_KEY), { suggestedName: "Phone", installId: "install-phone" }),
    );
    revokeDevice(db, joined.device.id);
    expect(isRevokedDeviceKey(db, PHONE_KEY)).toBe(true);
    // The owner pairs it again with a code: same row by install id, key cleared.
    const repaired = paired(redeem(undefined, { installId: "install-phone" }));
    expect(repaired.device.id).toBe(joined.device.id);
    expect(isRevokedDeviceKey(db, PHONE_KEY)).toBe(true);
    expect(bindDeviceKey(db, repaired.device.id, PHONE_KEY)).toBe("bound");
    expect(isRevokedDeviceKey(db, PHONE_KEY)).toBe(false);
  });
});

describe("signing in with the key of a code-paired device", () => {
  test("without a bound key a sign-in makes another device, as before", () => {
    const phone = codePairedPhone();
    revokeDevice(db, phone.device.id, "device");
    const signedIn = paired(redeem(signIn(PHONE_KEY), { installId: "install-phone" }));
    expect(signedIn.device.id).not.toBe(phone.device.id);
    expect(getSource(db, phone.sourceId)?.deviceId).toBe(phone.device.id);
  });

  test("with a bound key, after the device unpaired itself, it lands on the same row with its sources", () => {
    const phone = codePairedPhone();
    expect(bindDeviceKey(db, phone.device.id, PHONE_KEY)).toBe("bound");
    revokeDevice(db, phone.device.id, "device");
    expect(isRevokedDeviceKey(db, PHONE_KEY)).toBe(false);

    const signedIn = paired(redeem(signIn(PHONE_KEY), { installId: "install-phone" }));
    expect(signedIn.device.id).toBe(phone.device.id);
    expect(signedIn.device.name).toBe(phone.device.name);
    expect(signedIn.device.revokedAt).toBeNull();
    expect(signedIn.device.enrollment).toMatchObject({ method: "automatic", signIn: "google" });
    expect(signedIn.device.installId).toBe("install-phone");
    expect(getSource(db, phone.sourceId)?.deviceId).toBe(phone.device.id);
    expect(lookupToken(db, phone.token)).toBeNull();
    expect(lookupToken(db, signedIn.token)?.deviceId).toBe(phone.device.id);
    expect(listDevices(db)).toHaveLength(1);
  });

  test("with a bound key and still paired, a sign-in moves it to the account on the same row", () => {
    const phone = codePairedPhone();
    bindDeviceKey(db, phone.device.id, PHONE_KEY);
    const signedIn = paired(redeem(signIn(PHONE_KEY), {}));
    expect(signedIn.device.id).toBe(phone.device.id);
    expect(lookupToken(db, phone.token)).toBeNull();
    expect(listDevices(db)).toHaveLength(1);
  });

  test("while the device is online, a sign-in is still refused and changes nothing", () => {
    const phone = codePairedPhone();
    bindDeviceKey(db, phone.device.id, PHONE_KEY);
    const refused = redeem(signIn(PHONE_KEY), {}, { online: [phone.device.id] });
    expect(refused.outcome).toBe("conflict");
    expect(lookupToken(db, phone.token)?.deviceId).toBe(phone.device.id);
  });

  test("another kind with the same key is another device", () => {
    const phone = codePairedPhone();
    bindDeviceKey(db, phone.device.id, PHONE_KEY);
    const cli = paired(redeem(signIn(PHONE_KEY), {}, { kind: "cli" }));
    expect(cli.device.id).not.toBe(phone.device.id);
  });
});

describe("who revoked the device decides whether its key comes back on its own", () => {
  test("a device the owner revoked waits for the owner, and approval restores the same row", () => {
    const phone = codePairedPhone();
    bindDeviceKey(db, phone.device.id, PHONE_KEY);
    revokeDevice(db, phone.device.id, "owner");
    expect(isRevokedDeviceKey(db, PHONE_KEY)).toBe(true);
    expect(redeem(signIn(PHONE_KEY), {}).outcome).toBe("conflict");
    const approved = paired(redeem(signIn(PHONE_KEY, "approved"), {}));
    expect(approved.device.id).toBe(phone.device.id);
    expect(getSource(db, phone.sourceId)?.deviceId).toBe(phone.device.id);
  });

  test("the owner revoking a device that already unpaired itself holds its key", () => {
    const joined = paired(redeem(signIn(PHONE_KEY), { suggestedName: "Phone" }));
    revokeDevice(db, joined.device.id, "device");
    expect(isRevokedDeviceKey(db, PHONE_KEY)).toBe(false);
    revokeDevice(db, joined.device.id, "owner");
    expect(isRevokedDeviceKey(db, PHONE_KEY)).toBe(true);
    expect(redeem(signIn(PHONE_KEY), {}).outcome).toBe("conflict");
  });

  test("forgetting a device that unpaired itself holds its key", () => {
    const joined = paired(redeem(signIn(PHONE_KEY), { suggestedName: "Phone" }));
    revokeDevice(db, joined.device.id, "device");
    deleteDevice(db, joined.device.id);
    expect(isRevokedDeviceKey(db, PHONE_KEY)).toBe(true);
  });

  test("a device that signed in and unpaired itself signs in again onto its row", () => {
    const joined = paired(redeem(signIn(PHONE_KEY), { suggestedName: "Phone" }));
    revokeDevice(db, joined.device.id, "device");
    const again = paired(redeem(signIn(PHONE_KEY), {}));
    expect(again.device.id).toBe(joined.device.id);
    expect(again.device.revokedAt).toBeNull();
  });

  test("a device that unpaired itself and pairs again with a code, without a repair code, keeps its row", () => {
    const phone = codePairedPhone();
    bindDeviceKey(db, phone.device.id, PHONE_KEY);
    revokeDevice(db, phone.device.id, "device");
    const again = paired(redeem(undefined, { installId: "install-phone" }));
    expect(again.device.id).toBe(phone.device.id);
    // The code pairing proved nothing about the key, so the device binds it again.
    expect(getDeviceEnrollmentPublicKey(db, phone.device.id)).toBeNull();
    expect(bindDeviceKey(db, phone.device.id, PHONE_KEY)).toBe("bound");
  });

  test("removing a sign-in finds the devices that joined with it and unpaired themselves", () => {
    const live = paired(redeem(signIn(PHONE_KEY, "automatic", "s1"), { suggestedName: "Live" }));
    const left = paired(redeem(signIn(OTHER_KEY, "automatic", "s1"), { suggestedName: "Left" }));
    const revoked = paired(
      redeem(signIn("third-key", "automatic", "s1"), { suggestedName: "Out" }),
    );
    revokeDevice(db, left.device.id, "device");
    revokeDevice(db, revoked.device.id, "owner");
    expect(devicesJoinedWithSignIn(db, "s1")).toEqual([live.device.id, left.device.id].sort());
  });
});
