// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A phone keeps its identity when it moves from a pairing code to the Omnesis account
 * (docs/device-enrollment.md, "One device, however it pairs"), end to end: a real relay
 * daemon, a real gateway tunnelled through it, and a headless Chromium holding the account's
 * passkey, which the owner confirmed on the gateway's own page, so a sign-in there joins on its
 * own under the automatic policy.
 *
 * Each phone is paired with a code the way the apps pair from a QR code, hosts a source with a
 * document and a sync position, and puts its device key on its row as the apps do while paired.
 * The suite then follows what a person does: unpair and sign in with the account, sign in while
 * still paired, be revoked by the owner and approved again, unpair and scan a fresh code without
 * choosing repair. Each must end on the same device id with the source, its document and its sync
 * position intact. A phone running an app that never binds its key still joins as a new device,
 * as it always did, and the old device keeps everything it had.
 */

import { generateKeyPairSync, createHash, randomUUID, type KeyObject } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceKeyBindingTranscript, signDeviceTranscript } from "@omnesis/cloud-relay";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { closeEnrollmentFixture } from "./enrollment-fixture-cleanup.js";
import {
  EnrollmentGateway,
  EnrollmentWorld,
  PasskeyBrowser,
  browserSuiteAvailable,
  confirmPasskeyHere,
  connectGatewayBySignIn,
  gatewayPasskeyJoin,
  joinAfterApproval,
  type DeviceRow,
  type PasskeySession,
} from "./account-enrollment-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

const browserReady = browserSuiteAvailable("account-enrollment-same-device.e2e");

type DeviceKey = { privateKey: KeyObject; publicKey: KeyObject };

interface Phone {
  name: string;
  installId: string;
  deviceId: string;
  token: string;
  key: DeviceKey;
  sourceId: string;
}

const publicKeyText = (key: DeviceKey) =>
  key.publicKey.export({ type: "spki", format: "der" }).toString("base64url");

describe.skipIf(!browserReady)("a phone stays the same device when it moves to the account", () => {
  let directory: string;
  let world: EnrollmentWorld;
  let browser: PasskeyBrowser;
  let gateway: EnrollmentGateway;
  /** Holds the account's passkey, confirmed on the gateway's own page. */
  let owner: PasskeySession;
  const priorCaFile = process.env.OMNESIS_CLOUD_RELAY_GATEWAY_CA_FILE;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "omnesis-enroll-same-device-"));
    world = await EnrollmentWorld.create(directory, { signupPolicy: "open" });
    process.env.OMNESIS_CLOUD_RELAY_GATEWAY_CA_FILE = world.pki.caCertFile;
    browser = await PasskeyBrowser.launch(world);
    gateway = await EnrollmentGateway.start(world, "home");
    owner = await browser.session();
    const linked = await connectGatewayBySignIn(gateway, owner, "create");
    if (linked.connect?.state !== "done" || !linked.account.linked)
      throw new Error(`Gateway did not link: ${JSON.stringify(linked.connect)}`);
    await confirmPasskeyHere(gateway, owner);
    await gateway.setPolicy("automatic");
  }, gatewayBootBudgetMs() + 120_000);

  afterAll(async () => {
    try {
      await closeEnrollmentFixture(world ? directory : undefined, [
        () => browser?.close(),
        () => gateway?.close(),
        () => world?.close(),
      ]);
    } finally {
      if (priorCaFile === undefined) delete process.env.OMNESIS_CLOUD_RELAY_GATEWAY_CA_FILE;
      else process.env.OMNESIS_CLOUD_RELAY_GATEWAY_CA_FILE = priorCaFile;
    }
  }, 60_000);

  /** A request to the gateway's own address with a device's token. */
  async function asDevice(
    token: string,
    path: string,
    init: { method?: string; body?: unknown } = {},
  ) {
    const response = await fetch(`https://localhost:${gateway.harness.gatewayPort}${path}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const text = await response.text();
    return { status: response.status, json: (text ? JSON.parse(text) : undefined) as any };
  }

  async function devices(): Promise<DeviceRow[]> {
    return gateway.devices();
  }

  async function deviceRow(id: string): Promise<DeviceRow | undefined> {
    return (await devices()).find((device) => device.id === id);
  }

  /**
   * A phone paired from a code the owner minted, as the apps pair from a QR code. It hosts a
   * photo-library source, pushes one document and records a sync position, so a later device
   * can be checked against all three.
   */
  async function codePairedPhone(name: string): Promise<Phone> {
    const installId = `fictional-install-${randomUUID()}`;
    const minted = await gateway.json<{ pairingCode: string }>("/admin/devices/pair", {
      method: "POST",
      body: JSON.stringify({ kind: "ios", name }),
    });
    const paired = await fetch(`https://localhost:${gateway.harness.gatewayPort}/devices/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pairingCode: minted.pairingCode,
        capabilities: { platform: "ios", installId, suggestedName: name },
      }),
    });
    expect(paired.status, await paired.clone().text()).toBe(200);
    const { token, device } = (await paired.json()) as { token: string; device: { id: string } };
    const created = await asDevice(token, "/admin/sources", {
      method: "POST",
      body: { type: "photos", accountId: `fictional-library-${installId}`, deviceId: device.id },
    });
    expect(created.status, JSON.stringify(created.json)).toBeLessThan(300);
    const sourceId = created.json.source.id as string;
    const content = `Invented receipt photo text for ${name}`;
    const pushed = await asDevice(token, "/documents", {
      method: "POST",
      body: {
        documents: [
          {
            providerId: "photos",
            sourceId,
            externalId: "photo-1",
            title: "Invented photo",
            content,
            contentHash: `sha256:${createHash("sha256").update(content).digest("hex")}`,
            metadata: { documentType: "photo" },
            sourceCreatedAt: "2026-03-04T10:00:00.000Z",
            sourceUpdatedAt: "2026-03-04T10:00:00.000Z",
          },
        ],
      },
    });
    expect(pushed.status, JSON.stringify(pushed.json)).toBe(200);
    const cursor = await asDevice(token, `/sync-state/${encodeURIComponent(sourceId)}`, {
      method: "POST",
      body: { cursor: { anchor: `fictional-anchor-${name}` } },
    });
    expect(cursor.status, JSON.stringify(cursor.json)).toBe(200);
    return {
      name,
      installId,
      deviceId: device.id,
      token,
      key: generateKeyPairSync("ec", { namedCurve: "prime256v1" }),
      sourceId,
    };
  }

  /** What the apps do while paired: prove the device key and put it on the device's row. */
  async function bindKey(phone: Phone, send: typeof asDevice = asDevice) {
    const issued = await send(phone.token, "/devices/key/challenge", { method: "POST", body: {} });
    expect(issued.status).toBe(200);
    const devicePublicKey = publicKeyText(phone.key);
    const challenge = issued.json.challenge as string;
    return send(phone.token, "/devices/key/bind", {
      method: "POST",
      body: {
        devicePublicKey,
        challenge,
        signature: signDeviceTranscript(
          phone.key.privateKey,
          deviceKeyBindingTranscript({ deviceId: phone.deviceId, challenge, devicePublicKey }),
        ),
      },
    });
  }

  /** Settings → Unpair: the app revokes its own device with its own token. */
  async function unpairItself(phone: Phone) {
    const revoked = await asDevice(phone.token, `/admin/devices/${phone.deviceId}`, {
      method: "DELETE",
    });
    expect(revoked.status).toBe(200);
    expect((await asDevice(phone.token, "/whoami")).status).toBe(401);
  }

  /** Signs in with the account on the gateway's page, proving the phone's device key. */
  function signIn(phone: Phone) {
    return gatewayPasskeyJoin(gateway, owner, {
      kind: "ios",
      name: phone.name,
      key: phone.key,
      capabilities: { installId: phone.installId },
    });
  }

  /** The device `token` belongs to still hosts the phone's source, document and sync position. */
  async function expectPhoneData(phone: Phone, token: string) {
    const whoami = await asDevice(token, "/whoami");
    expect(whoami.status).toBe(200);
    expect(whoami.json.deviceId).toBe(phone.deviceId);
    const sources = await asDevice(token, "/admin/sources");
    expect(
      (sources.json.items as Array<{ id: string; deviceId: string }>).find(
        (source) => source.id === phone.sourceId,
      ),
    ).toMatchObject({ deviceId: phone.deviceId });
    const state = await asDevice(token, `/sync-state/${encodeURIComponent(phone.sourceId)}`);
    expect(state.json.cursor).toMatchObject({ anchor: `fictional-anchor-${phone.name}` });
    const counted = await asDevice(token, `/documents/count/${encodeURIComponent(phone.sourceId)}`);
    expect(counted.status, JSON.stringify(counted.json)).toBe(200);
    expect(counted.json.count).toBe(1);
  }

  test("a phone that binds its key, unpairs, and signs in with the account is the same device, with its source, documents and sync position", async () => {
    const phone = await codePairedPhone("Fictional kitchen iPhone");
    const bound = await bindKey(phone);
    expect(bound.status, JSON.stringify(bound.json)).toBe(200);
    expect(bound.json).toEqual({ bound: true });
    // Binding leaves the device a code pairing in every client's eyes.
    expect(await deviceRow(phone.deviceId)).not.toHaveProperty("enrollment");
    const before = (await devices()).length;

    await unpairItself(phone);
    const joined = await signIn(phone);
    expect(joined.reply.status).toBe("approved");
    expect(joined.joined!.deviceId).toBe(phone.deviceId);
    expect(await devices()).toHaveLength(before);
    expect(await deviceRow(phone.deviceId)).toMatchObject({
      name: phone.name,
      revokedAt: null,
      enrollment: { method: "automatic", signIn: "passkey" },
    });
    await expectPhoneData(phone, joined.joined!.token);
    // The phone keeps writing to the same source with its new credential.
    const later = await asDevice(
      joined.joined!.token,
      `/sync-state/${encodeURIComponent(phone.sourceId)}`,
      {
        method: "POST",
        body: { cursor: { anchor: "fictional-anchor-after-sign-in" } },
      },
    );
    expect(later.status).toBe(200);
  }, 240_000);

  test("a phone that binds its key and signs in while still paired moves to the account on the same device, and its old token stops", async () => {
    const phone = await codePairedPhone("Fictional hallway iPhone");
    expect((await bindKey(phone)).status).toBe(200);
    const before = (await devices()).length;
    const joined = await signIn(phone);
    expect(joined.reply.status).toBe("approved");
    expect(joined.joined!.deviceId).toBe(phone.deviceId);
    expect(await devices()).toHaveLength(before);
    expect((await asDevice(phone.token, "/whoami")).status).toBe(401);
    await expectPhoneData(phone, joined.joined!.token);
  }, 240_000);

  test("binding works through the relay, the way a phone reaches its gateway away from home", async () => {
    const phone = await codePairedPhone("Fictional travel iPhone");
    const throughRelay: typeof asDevice = async (token, path, init = {}) => {
      const response = await gateway.throughRelay(path, {
        method: init.method ?? "GET",
        token,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      return {
        status: response.status,
        json: (response.body ? JSON.parse(response.body) : undefined) as any,
      };
    };
    const bound = await bindKey(phone, throughRelay);
    expect(bound.status, JSON.stringify(bound.json)).toBe(200);
    await unpairItself(phone);
    expect((await signIn(phone)).joined!.deviceId).toBe(phone.deviceId);
  }, 240_000);

  test("a phone the owner revoked waits for the owner, and approving it restores the same device", async () => {
    const phone = await codePairedPhone("Fictional lost iPhone");
    expect((await bindKey(phone)).status).toBe(200);
    // The owner revokes it from another device, not the phone unpairing itself.
    await gateway.json(`/admin/devices/${phone.deviceId}`, { method: "DELETE" });
    const held = await signIn(phone);
    expect(held.reply.status).toBe("pending");
    expect(held.joined).toBeUndefined();
    expect((await deviceRow(phone.deviceId))?.revokedAt).not.toBeNull();
    await gateway.decide(held.requestId, true);
    const approved = await joinAfterApproval(
      gateway,
      { kind: "ios", name: phone.name, capabilities: { installId: phone.installId } },
      held,
    );
    expect(approved.deviceId).toBe(phone.deviceId);
    expect(await deviceRow(phone.deviceId)).toMatchObject({
      revokedAt: null,
      enrollment: { method: "approved" },
    });
    await expectPhoneData(phone, approved.token);
  }, 240_000);

  test("a phone that unpairs and scans a fresh code without choosing repair is the same device, and binds its key again", async () => {
    const phone = await codePairedPhone("Fictional study iPhone");
    expect((await bindKey(phone)).status).toBe(200);
    await unpairItself(phone);
    const minted = await gateway.json<{ pairingCode: string }>("/admin/devices/pair", {
      method: "POST",
      body: JSON.stringify({ kind: "ios" }),
    });
    const repaired = await fetch(`https://localhost:${gateway.harness.gatewayPort}/devices/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pairingCode: minted.pairingCode,
        capabilities: {
          platform: "ios",
          installId: phone.installId,
          suggestedName: "Fictional default name",
        },
      }),
    });
    expect(repaired.status).toBe(200);
    const again = (await repaired.json()) as { token: string; device: { id: string } };
    expect(again.device.id).toBe(phone.deviceId);
    await expectPhoneData(phone, again.token);
    // A code proves nothing about the key, so the phone puts it back, and sign-in still lands here.
    const rebound = { ...phone, token: again.token };
    expect((await bindKey(rebound)).status).toBe(200);
    await unpairItself(rebound);
    expect((await signIn(phone)).joined!.deviceId).toBe(phone.deviceId);
  }, 240_000);

  test("a phone whose app never binds its key joins as a new device, and the old one keeps everything", async () => {
    const phone = await codePairedPhone("Fictional garage iPhone");
    await unpairItself(phone);
    const joined = await signIn(phone);
    expect(joined.reply.status).toBe("approved");
    expect(joined.joined!.deviceId).not.toBe(phone.deviceId);
    const old = await deviceRow(phone.deviceId);
    expect(old?.revokedAt).not.toBeNull();
    const sources = await gateway.json<{ items: Array<{ id: string; deviceId: string }> }>(
      "/admin/sources",
    );
    expect(sources.items.find((source) => source.id === phone.sourceId)?.deviceId).toBe(
      phone.deviceId,
    );
  }, 240_000);

  test("a key another phone holds is not bound twice", async () => {
    const first = await codePairedPhone("Fictional desk iPhone");
    const second = await codePairedPhone("Fictional shelf iPhone");
    expect((await bindKey(first)).status).toBe(200);
    const refused = await bindKey({ ...second, key: first.key });
    expect(refused.status).toBe(409);
    expect(refused.json.code).toBe("DEVICE_KEY_HELD_ELSEWHERE");
  }, 240_000);
});
