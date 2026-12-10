// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import { SourceId } from "@omnesis/types";
import { MultiCollectorHarness, type PairedCollector } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 30_000 });

/** Legacy wire shapes against a real upgraded gateway; historical binaries run in upgrade-compat. */
describe("managed-installation changes on an ordinary fleet", () => {
  let harness: MultiCollectorHarness;
  let legacy: PairedCollector;
  const sourceId = SourceId("gmail-synth:compatibility@example.org");

  beforeAll(async () => {
    harness = new MultiCollectorHarness();
    await harness.start();
    legacy = await harness.addCollector({
      name: "legacy-collector",
      hostableSourceTypes: ["gmail-synth"],
    });
    await harness.json("/admin/sources", {
      method: "POST",
      body: JSON.stringify({
        type: "gmail-synth",
        accountId: "compatibility@example.org",
        deviceId: legacy.deviceId,
      }),
    });
  }, gatewayBootBudgetMs() + 30_000);

  afterAll(async () => {
    await harness.destroy();
  }, 15_000);

  test("a collector without permission capability keeps its cursor and updates the same document after restart", async () => {
    expect(await harness.json("/status")).not.toHaveProperty("managed");
    expect(legacy.capabilities).not.toHaveProperty("sourcePermissions");
    const permissionCommands = () =>
      legacy.receivedCommands.filter((command) => command.type === "source.permissions");
    const permissionCheck = () =>
      harness.json("/admin/sources/permissions", {
        method: "POST",
        body: JSON.stringify({
          deviceId: legacy.deviceId,
          descriptorId: "gmail-synth",
          sourceId,
        }),
      });
    expect(await permissionCheck()).toMatchObject({ status: "unsupported" });
    expect(permissionCommands()).toEqual([]);

    const client = new HttpGatewayClient(harness.gatewayUrl, legacy.token);
    const cursor = { compatibilityBookmark: "page-two" };
    await client.setSyncState(sourceId, cursor);
    await harness.pushDocuments(legacy, [
      {
        sourceId,
        externalId: "upgrade-fixture",
        title: "Compatibility fixture",
        content: "Compatibility content from the first page",
      },
    ]);
    const rows = async (query = "Compatibility") =>
      harness.json<{ results: Array<{ id: string; title: string }> }>(
        `/documents/search?q=${encodeURIComponent(query)}&sources=${encodeURIComponent(sourceId)}`,
      );
    const original = (await rows()).results.find((row) => row.title === "Compatibility fixture");
    expect(original?.id).toBeTruthy();

    await harness.restartGateway();
    expect((await client.getSyncState(sourceId))?.cursor).toEqual(cursor);
    expect(await permissionCheck()).toMatchObject({ status: "unsupported" });
    expect(permissionCommands()).toEqual([]);
    expect(
      await harness.pushDocuments(legacy, [
        {
          sourceId,
          externalId: "upgrade-fixture",
          title: "Compatibility fixture",
          content: "Compatibility content from the next page",
        },
      ]),
    ).toMatchObject({ ingested: 1 });
    expect((await rows()).results.find((row) => row.title === "Compatibility fixture")?.id).toBe(
      original!.id,
    );
    expect((await rows("next")).results.map((row) => row.id)).toContain(original!.id);
    expect((await rows("first")).results.map((row) => row.id)).not.toContain(original!.id);
  });

  test("a legacy phone can redeem without deviceKind; a mismatched new client leaves the right code usable", async () => {
    const { pairingCode } = await harness.json<{ pairingCode: string }>("/admin/devices/pair", {
      method: "POST",
      body: JSON.stringify({ kind: "ios", scopes: ["read"] }),
    });
    const redeem = (body: Record<string, unknown>) =>
      fetch(`${harness.gatewayUrl}/devices/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pairingCode, ...body }),
      });
    const mismatch = await redeem({ deviceKind: "browser", capabilities: { platform: "web" } });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toMatchObject({ code: "PAIRING_KIND_MISMATCH" });
    const accepted = await redeem({ capabilities: { platform: "ios" } });
    expect(accepted.status).toBe(200);
    const paired = (await accepted.json()) as { device: { kind: string }; token: string };
    expect(paired.device.kind).toBe("ios");
    expect(
      (
        await fetch(`${harness.gatewayUrl}/whoami`, {
          headers: { Authorization: `Bearer ${paired.token}` },
        })
      ).status,
    ).toBe(200);
  });
});
