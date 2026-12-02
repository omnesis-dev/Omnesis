// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A source the owner removed stays removed when some other device pairs.
 *
 * Pairing a device again is the documented way to resume a push source that
 * device hosted: the removal tombstone is lifted so its next push registers the
 * source again. That lift belongs to the device that hosted the source. Here a
 * collector hosts one account of a push type and a phone hosts another account
 * of the same type, each paired for real through a pairing code. The owner
 * removes the collector's source; the phone pairing again (landing on its own
 * row), and a brand-new phone pairing, must both leave it removed, so the
 * collector's pushes stay refused. Then the owner removes the phone's own
 * source, and the phone pairing again resumes exactly that one.
 *
 * The tests run in declaration order and share one gateway.
 */
import { describe, test, expect, beforeAll, afterAll } from "vitest";
import {
  MultiCollectorHarness,
  waitForCondition,
  type PairedCollector,
} from "./multi-collector-harness.js";

const TYPE = "health-synth";
const COLLECTOR_SOURCE = `${TYPE}:synthetic-account`;
const PHONE_SOURCE = `${TYPE}:local`;
const PHONE_INSTALL = "fictional-phone-install";

interface SourcesEnvelope {
  items: Array<{ id: string; deviceId: string }>;
  pendingRemovals: Array<{ id: string }>;
  removedSourceIds: string[];
}

interface PushResult {
  ingested?: number;
  rejected?: Array<{ sourceId: string; reason: string }>;
}

describe("a removed source stays removed when another device pairs", () => {
  let harness: MultiCollectorHarness;
  let collector: PairedCollector;
  let phone: { deviceId: string; token: string };

  const sources = () => harness.json<SourcesEnvelope>("/admin/sources");

  /** Mint a phone pairing code and redeem it the way the app does. */
  async function pairPhone(
    name: string,
    installId: string,
  ): Promise<{ deviceId: string; token: string }> {
    const { pairingCode } = await harness.json<{ pairingCode: string }>("/admin/devices/pair", {
      method: "POST",
      body: JSON.stringify({ name, kind: "ios", scopes: ["read", `write:${TYPE}`] }),
    });
    const res = await fetch(`${harness.gatewayUrl}/devices/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pairingCode, capabilities: { platform: "ios", installId } }),
    });
    if (!res.ok) throw new Error(`pairing ${name} failed: ${res.status} ${await res.text()}`);
    const body = (await res.json()) as { device: { id: string }; token: string };
    return { deviceId: body.device.id, token: body.token };
  }

  /** One document pushed with `token`, as a phone or the collector pushes. */
  async function push(token: string, sourceId: string, externalId: string): Promise<PushResult> {
    const content = `synthetic reading ${externalId}`;
    const now = new Date().toISOString();
    const res = await fetch(`${harness.gatewayUrl}/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        documents: [
          {
            providerId: sourceId,
            sourceId,
            externalId,
            title: "Synthetic reading",
            content,
            contentHash: `hash-${externalId}`,
            metadata: {},
            sourceCreatedAt: now,
            sourceUpdatedAt: now,
          },
        ],
      }),
    });
    if (!res.ok) throw new Error(`push to ${sourceId} failed: ${res.status} ${await res.text()}`);
    return (await res.json()) as PushResult;
  }

  async function removeAndDrain(sourceId: string): Promise<void> {
    await harness.json(`/admin/sources/${encodeURIComponent(sourceId)}`, { method: "DELETE" });
    await waitForCondition(
      async () => !(await sources()).pendingRemovals.some((r) => r.id === sourceId),
      30_000,
      `the purge of ${sourceId} to finish`,
    );
  }

  beforeAll(async () => {
    harness = new MultiCollectorHarness();
    await harness.start();
    collector = await harness.addCollector({
      name: "synthetic-host-collector",
      hostableSourceTypes: [TYPE],
      pushBasedSourceTypes: [TYPE],
    });
    const upsert = await fetch(`${harness.gatewayUrl}/devices/sources/bulk-upsert`, {
      method: "POST",
      headers: { Authorization: `Bearer ${collector.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        sources: [{ type: TYPE, accountId: "synthetic-account", enabled: true }],
      }),
    });
    expect(upsert.ok).toBe(true);
    expect(
      (await harness.pushDocuments(collector, [{ sourceId: COLLECTOR_SOURCE, externalId: "c-1" }]))
        .ingested,
    ).toBe(1);

    phone = await pairPhone("fictional-phone", PHONE_INSTALL);
    expect((await push(phone.token, PHONE_SOURCE, "p-1")).rejected).toBeUndefined();

    const before = await sources();
    expect(before.items.find((s) => s.id === COLLECTOR_SOURCE)?.deviceId).toBe(collector.deviceId);
    expect(before.items.find((s) => s.id === PHONE_SOURCE)?.deviceId).toBe(phone.deviceId);
  }, 120_000);

  afterAll(async () => {
    await harness?.destroy();
  });

  test("the phone pairing again leaves the collector's removed source removed", async () => {
    await removeAndDrain(COLLECTOR_SOURCE);
    expect((await sources()).removedSourceIds).toContain(COLLECTOR_SOURCE);

    const repaired = await pairPhone("fictional-phone", PHONE_INSTALL);
    // The phone landed on its own row: the same device, re-paired.
    expect(repaired.deviceId).toBe(phone.deviceId);
    phone = repaired;

    const after = await sources();
    expect(after.removedSourceIds).toContain(COLLECTOR_SOURCE);
    expect(after.items.map((s) => s.id)).not.toContain(COLLECTOR_SOURCE);
    // The collector keeps pushing; every page is still refused, and the row
    // does not come back.
    expect((await push(collector.token, COLLECTOR_SOURCE, "c-2")).rejected).toEqual([
      { sourceId: COLLECTOR_SOURCE, reason: "removed" },
    ]);
    expect((await sources()).items.map((s) => s.id)).not.toContain(COLLECTOR_SOURCE);
    // The phone's own source is untouched and still accepts its pushes.
    expect((await push(phone.token, PHONE_SOURCE, "p-2")).rejected).toBeUndefined();
    expect(harness.getGatewayOutput()).not.toMatch(
      new RegExp(`Removal tombstone cleared.*${COLLECTOR_SOURCE}`),
    );
  });

  test("a brand-new phone that may write the type leaves it removed too", async () => {
    const newcomer = await pairPhone("fictional-new-phone", "fictional-new-install");
    expect(newcomer.deviceId).not.toBe(phone.deviceId);

    expect((await sources()).removedSourceIds).toContain(COLLECTOR_SOURCE);
    // Even a push naming the removed source with the newcomer's own token is
    // refused rather than registering the source to the newcomer.
    expect((await push(newcomer.token, COLLECTOR_SOURCE, "n-1")).rejected).toEqual([
      { sourceId: COLLECTOR_SOURCE, reason: "removed" },
    ]);
    expect((await sources()).items.map((s) => s.id)).not.toContain(COLLECTOR_SOURCE);
  });

  test("the phone pairing again resumes its own removed source, and only that one", async () => {
    await removeAndDrain(PHONE_SOURCE);
    expect((await push(phone.token, PHONE_SOURCE, "p-3")).rejected).toEqual([
      { sourceId: PHONE_SOURCE, reason: "removed" },
    ]);

    const repaired = await pairPhone("fictional-phone", PHONE_INSTALL);
    expect(repaired.deviceId).toBe(phone.deviceId);

    const after = await sources();
    expect(after.removedSourceIds).not.toContain(PHONE_SOURCE);
    expect(after.removedSourceIds).toContain(COLLECTOR_SOURCE);
    expect((await push(repaired.token, PHONE_SOURCE, "p-4")).rejected).toBeUndefined();
    const resumed = await sources();
    expect(resumed.items.find((s) => s.id === PHONE_SOURCE)?.deviceId).toBe(phone.deviceId);
    expect(resumed.items.map((s) => s.id)).not.toContain(COLLECTOR_SOURCE);
  });
});
