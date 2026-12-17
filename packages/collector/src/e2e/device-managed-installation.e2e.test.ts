// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A managed installation on a spawned gateway. Another program declares, in
 * `managed-installation.json` beside `omnesis.json`, that it depends on a
 * collector staying paired and on the account link. The declaration is written
 * after the gateway started, so the gateway must pick it up without a restart.
 *
 *   - `/status` names the manager and what it owns;
 *   - revoking or forgetting the owned collector and unlinking the account are
 *     refused with MANAGED_SETTING, and the collector stays paired;
 *   - adding a source to the owned collector, renaming it, changing a model
 *     assignment and revoking a device the manager does not own all go through.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MANAGED_INSTALLATION_FILE, type ManagedInstallation } from "@omnesis/core";
import { MultiCollectorHarness, type PairedCollector } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

const BY = "the example app on this computer";
const REFUSAL = `Managed by ${BY} — change it there.`;

interface DeviceRow {
  id: string;
  name: string;
  revokedAt: number | null;
}

describe("a managed installation on a running gateway", () => {
  let harness: MultiCollectorHarness;
  let owned: PairedCollector;
  let other: PairedCollector;

  beforeAll(async () => {
    harness = new MultiCollectorHarness();
    await harness.start();
    owned = await harness.addCollector({
      name: "example-mac",
      hostableSourceTypes: ["gmail-synth"],
    });
    other = await harness.addCollector({ name: "example-old-laptop", hostableSourceTypes: [] });
    const declaration: ManagedInstallation = {
      version: 1,
      by: BY,
      owns: [{ kind: "device", id: owned.deviceId }, { kind: "account-link" }],
    };
    writeFileSync(
      join(harness.gatewayConfigDir, MANAGED_INSTALLATION_FILE),
      JSON.stringify(declaration),
    );
  }, gatewayBootBudgetMs() + 60_000);

  afterAll(async () => {
    await harness.destroy();
  }, 15_000);

  async function refusal(path: string, init: RequestInit) {
    try {
      await harness.json(path, init);
    } catch (err) {
      return err as { status?: number; body?: { code?: string; error?: string } };
    }
    throw new Error(`${init.method ?? "GET"} ${path} was not refused`);
  }

  const device = async (id: string) =>
    (await harness.json<{ items: DeviceRow[] }>("/admin/devices")).items.find((d) => d.id === id);

  test("names the manager and what it owns on /status", async () => {
    const status = await harness.json<{ managed?: unknown }>("/status");
    expect(status.managed).toEqual({
      by: BY,
      owns: [{ kind: "device", id: owned.deviceId }, { kind: "account-link" }],
    });
  });

  test("refuses revoking, forgetting and unlinking, and the collector stays paired", async () => {
    for (const path of [
      `/admin/devices/${owned.deviceId}`,
      `/admin/devices/${owned.deviceId}?forget=true`,
    ]) {
      const failure = await refusal(path, { method: "DELETE" });
      expect(failure.status).toBe(409);
      expect(failure.body).toMatchObject({ code: "MANAGED_SETTING", error: REFUSAL });
    }
    const unlink = await refusal("/admin/cloud-relay/account/unlink", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(unlink.status).toBe(409);
    expect(unlink.body).toMatchObject({ code: "MANAGED_SETTING", error: REFUSAL });

    expect((await device(owned.deviceId))?.revokedAt).toBeNull();
    // The collector's own token still works.
    const res = await fetch(`${owned.gatewayBase}/whoami`, {
      headers: { Authorization: `Bearer ${owned.token}` },
    });
    expect(res.status).toBe(200);
  });

  test("allows adding a source to the owned collector and renaming it", async () => {
    const added = await harness.json<{ source: { id: string; deviceId: string } }>(
      "/admin/sources",
      {
        method: "POST",
        body: JSON.stringify({
          type: "gmail-synth",
          accountId: "maya.reeves@example.com",
          deviceId: owned.deviceId,
        }),
      },
    );
    expect(added.source.deviceId).toBe(owned.deviceId);

    await harness.json(`/admin/devices/${owned.deviceId}`, {
      method: "PATCH",
      body: JSON.stringify({ name: "Example studio Mac" }),
    });
    expect((await device(owned.deviceId))?.name).toBe("Example studio Mac");
  });

  test("allows changing a model assignment", async () => {
    await harness.json("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({
        inference: {
          backends: { example: { type: "http", url: "http://127.0.0.1:9/v1" } },
          assignments: { agent: "example/example-model" },
        },
      }),
    });
    const { config } = await harness.json<{
      config: { inference?: { assignments?: Record<string, unknown> } };
    }>("/admin/config");
    expect(config.inference?.assignments?.agent).toBe("example/example-model");
  });

  test("allows revoking a device the manager does not own", async () => {
    await harness.json(`/admin/devices/${other.deviceId}`, { method: "DELETE" });
    expect((await device(other.deviceId))?.revokedAt).not.toBeNull();
  });
});
