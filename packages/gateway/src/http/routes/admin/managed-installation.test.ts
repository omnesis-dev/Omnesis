// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A managed installation over HTTP: the changes that would break the managing program are
// refused with MANAGED_SETTING, safe changes to the same items and every change to items it does
// not own go through, and an installation without a declaration refuses nothing.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MANAGED_INSTALLATION_FILE, type ManagedInstallation } from "@omnesis/core";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { createFreshTestDatabase } from "../../../testing/fresh-database.js";
import { createServer } from "../../../server.js";
import { ConfigStore } from "../../../config-store.js";
import {
  createDevice,
  getDevice,
  revokeDevice,
} from "../../../data/repositories/DeviceRepository.js";
import { createToken, listTokens } from "../../../data/repositories/TokenRepository.js";
import { ManagedInstallationService } from "../../services/ManagedInstallationService.js";
import type Database from "better-sqlite3";

let db: Database.Database;
let dir: string;
let path: string;
const servers: ReturnType<typeof createServer>[] = [];
const configStores: ConfigStore[] = [];
beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
  dir = mkdtempSync(join(tmpdir(), "omnesis-managed-routes-"));
  path = join(dir, "gateway.sqlite");
  db = createFreshTestDatabase(path);
});
afterEach(async () => {
  try {
    await Promise.all(servers.splice(0).map((server) => server.close()));
  } finally {
    for (const store of configStores.splice(0)) store.stop();
  }
  db.close();
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const BY = "the example app on this computer";
const REFUSAL = `Managed by ${BY} — change it there.`;

function declare(owns: ManagedInstallation["owns"], managerId?: string) {
  writeFileSync(
    join(dir, MANAGED_INSTALLATION_FILE),
    JSON.stringify({
      version: 1,
      ...(managerId ? { managerId } : {}),
      by: BY,
      owns,
    } satisfies ManagedInstallation),
  );
}

function relay() {
  const status = vi.fn(
    async () => ({ config: { termsAccepted: false, invitationRequired: true } }) as never,
  );
  return {
    status,
    configure: vi.fn(async () => ({}) as never),
    enable: vi.fn(async () => ({}) as never),
    disable: vi.fn(async () => ({}) as never),
    reconnect: vi.fn(async () => ({}) as never),
    renew: vi.fn(async () => ({}) as never),
    accountUnlink: vi.fn(async () => ({}) as never),
    startOver: vi.fn(async () => ({}) as never),
    googleUnlink: vi.fn(async () => ({}) as never),
    accountModeActivated: () => false,
  };
}

async function setup() {
  const app = createDevice(db, { name: "Example app", kind: "cli" });
  const collector = createDevice(db, { name: "example-collector", kind: "collector" });
  const phone = createDevice(db, { name: "Example phone", kind: "ios" });
  const admin = createDevice(db, { name: "Example laptop", kind: "cli" });
  const adminToken = createToken(db, admin.id, [SCOPE_ADMIN, SCOPE_READ]).token;
  const management = relay();
  const configStore = new ConfigStore({
    filePath: join(dir, "omnesis.json"),
    guard: ManagedInstallationService.forConfigDir(dir).configGuard,
  });
  configStores.push(configStore);
  await configStore.load();
  const server = createServer(db, path, {
    configDir: dir,
    configStore,
    tlsFingerprintSha256: "a".repeat(64),
    cloudRelayManagement: management as never,
  });
  servers.push(server);
  const call = (route: string, init: { method?: string; body?: unknown; token?: string } = {}) =>
    server.request(route, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${init.token ?? adminToken}`,
        "content-type": "application/json",
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  return { server, call, app, collector, phone, management, configStore };
}

async function expectRefused(response: Response) {
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    code: "MANAGED_SETTING",
    error: REFUSAL,
    detail: { by: BY },
  });
}

describe("a managed installation", () => {
  test("names its manager and owned items on /status", async () => {
    const { call, app } = await setup();
    declare([{ kind: "device", id: app.id }, { kind: "account-link" }]);
    const status = (await (await call("/status")).json()) as { managed?: unknown };
    expect(status.managed).toEqual({
      by: BY,
      owns: [{ kind: "device", id: app.id }, { kind: "account-link" }],
    });
  });

  test("names its manager's id on /status and on each refusal when it declares one", async () => {
    const { call, app } = await setup();
    declare([{ kind: "device", id: app.id }], "example-manager");
    const status = (await (await call("/status")).json()) as { managed?: unknown };
    expect(status.managed).toEqual({
      managerId: "example-manager",
      by: BY,
      owns: [{ kind: "device", id: app.id }],
    });
    const refused = await call(`/admin/devices/${app.id}`, { method: "DELETE" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: "MANAGED_SETTING",
      error: REFUSAL,
      detail: { managerId: "example-manager", by: BY },
    });
  });

  test("refuses revoking or forgetting an owned device and allows the rest", async () => {
    const { call, app, collector, phone } = await setup();
    declare([
      { kind: "device", id: app.id },
      { kind: "device", id: collector.id },
    ]);
    await expectRefused(await call(`/admin/devices/${app.id}`, { method: "DELETE" }));
    await expectRefused(
      await call(`/admin/devices/${collector.id}?forget=true`, { method: "DELETE" }),
    );
    expect(getDevice(db, app.id)?.revokedAt).toBeNull();
    expect(getDevice(db, collector.id)).not.toBeNull();

    // Renaming an owned device is safe.
    const renamed = await call(`/admin/devices/${collector.id}`, {
      method: "PATCH",
      body: { name: "Example computer" },
    });
    expect(renamed.status).toBe(200);
    expect(getDevice(db, collector.id)?.name).toBe("Example computer");

    // Another device stays fully manageable.
    expect((await call(`/admin/devices/${phone.id}`, { method: "DELETE" })).status).toBe(200);
    expect(getDevice(db, phone.id)?.revokedAt).not.toBeNull();
  });

  test("lets an owned device that is already revoked be forgotten", async () => {
    const { call, collector } = await setup();
    declare([{ kind: "device", id: collector.id }]);
    revokeDevice(db, collector.id);
    expect(
      (await call(`/admin/devices/${collector.id}?forget=true`, { method: "DELETE" })).status,
    ).toBe(200);
    expect(getDevice(db, collector.id)).toBeNull();
  });

  test("lets an owned device leave on its own", async () => {
    const { call, app } = await setup();
    declare([{ kind: "device", id: app.id }]);
    const own = createToken(db, app.id, [SCOPE_ADMIN, SCOPE_READ]).token;
    expect((await call(`/admin/devices/${app.id}`, { method: "DELETE", token: own })).status).toBe(
      200,
    );
  });

  test("refuses deleting an owned device's token and allows adding one", async () => {
    const { call, app, phone } = await setup();
    declare([{ kind: "device", id: app.id }]);
    createToken(db, app.id, [SCOPE_ADMIN]);
    const appToken = listTokens(db, app.id)[0]!;
    await expectRefused(await call(`/admin/tokens/${appToken.id}`, { method: "DELETE" }));

    createToken(db, phone.id, [SCOPE_READ]);
    const phoneToken = listTokens(db, phone.id)[0]!;
    expect((await call(`/admin/tokens/${phoneToken.id}`, { method: "DELETE" })).status).toBe(200);
  });

  test("lets the relay's route settings be saved again unchanged, and refuses a change", async () => {
    const { call, management } = await setup();
    declare([{ kind: "account-link" }]);
    management.status.mockResolvedValue({
      config: {
        relayUrl: "https://relay.example.org",
        publicOrigin: "https://g-example.relay.example.org",
        acmeDirectoryUrl: "https://acme.example.org/directory",
        termsAccepted: true,
        invitationRequired: false,
      },
    } as never);
    const unchanged = await call("/admin/cloud-relay/configure", {
      method: "POST",
      body: {
        relayUrl: "https://relay.example.org/",
        publicOrigin: "https://g-example.relay.example.org",
        acmeDirectoryUrl: "https://acme.example.org/directory",
        termsAccepted: true,
      },
    });
    expect(unchanged.status).toBe(200);
    expect(management.configure).toHaveBeenCalledTimes(1);
    await expectRefused(
      await call("/admin/cloud-relay/configure", {
        method: "POST",
        body: {
          relayUrl: "https://relay.example.org",
          publicOrigin: "https://custom.example.org",
        },
      }),
    );
    expect(management.configure).toHaveBeenCalledTimes(1);
  });

  test("refuses unlinking the account, starting over and turning the relay off", async () => {
    const { call, management } = await setup();
    declare([{ kind: "account-link" }]);
    await expectRefused(
      await call("/admin/cloud-relay/account/unlink", { method: "POST", body: {} }),
    );
    await expectRefused(await call("/admin/cloud-relay/start-over", { method: "POST", body: {} }));
    await expectRefused(await call("/admin/cloud-relay/disable", { method: "POST", body: {} }));
    await expectRefused(
      await call("/admin/cloud-relay/configure", {
        method: "POST",
        body: { relayUrl: "https://relay.example.org" },
      }),
    );
    expect(management.accountUnlink).not.toHaveBeenCalled();
    expect(management.startOver).not.toHaveBeenCalled();
    expect(management.disable).not.toHaveBeenCalled();
    expect(management.configure).not.toHaveBeenCalled();

    // Preferences the managing program tolerates stay available.
    expect(
      (
        await call("/admin/cloud-relay/configure", {
          method: "POST",
          body: { termsAccepted: true },
        })
      ).status,
    ).toBe(200);
    expect((await call("/admin/cloud-relay/renew", { method: "POST", body: {} })).status).toBe(200);
    expect(
      (await call("/admin/cloud-relay/google/unlink", { method: "POST", body: {} })).status,
    ).toBe(200);
  });

  test("refuses a config write that changes a fixed value and allows other keys", async () => {
    const { call, configStore } = await setup();
    declare([{ kind: "config", key: "gateway.memoryLimitMb" }]);
    await configStore.put({});
    await expectRefused(
      await call("/admin/config", { method: "PATCH", body: { gateway: { memoryLimitMb: 2048 } } }),
    );
    expect(configStore.get().gateway?.memoryLimitMb).toBeUndefined();
    const allowed = await call("/admin/config", {
      method: "PATCH",
      body: { releaseCheck: false },
    });
    expect(allowed.status).toBe(200);
  });

  test("reports a refused config write from the store as a failed write, never a throw", async () => {
    const { configStore } = await setup();
    declare([{ kind: "config", key: "gateway.memoryLimitMb" }]);
    // Internal callers (source settings sync, model setup) only read the result.
    const result = await configStore.patch({ gateway: { memoryLimitMb: 2048 } });
    expect(result).toMatchObject({
      ok: false,
      managed: { code: "MANAGED_SETTING", by: BY, message: REFUSAL },
    });
    expect(configStore.check((current) => ({ ...current, releaseCheck: false })).ok).toBe(true);
    expect(configStore.get().gateway?.memoryLimitMb).toBeUndefined();
  });

  test("refuses choosing who the owner is when config.self is fixed, and elects nobody", async () => {
    const { call } = await setup();
    declare([{ kind: "config", key: "self" }]);
    db.prepare(
      `INSERT INTO people (id, canonical_name, source, is_self, first_seen, last_seen, created_at, updated_at)
       VALUES ('maya', 'Self candidate', 'test', FALSE, '2026-01-01', '2026-01-01', '2026-01-01', '2026-01-01')`,
    ).run();
    await expectRefused(await call("/admin/self", { method: "PUT", body: { personId: "maya" } }));
    expect(db.prepare("SELECT id FROM people WHERE is_self = TRUE").all()).toEqual([]);
    expect(
      (await call("/admin/self", { method: "PUT", body: { email: "not-an-address" } })).status,
    ).toBe(400);
  });

  test("does not command an owned device to update itself", async () => {
    const { call, collector } = await setup();
    declare([{ kind: "device", id: collector.id }]);
    const plan = (await (await call("/admin/fleet/update")).json()) as {
      devices: Array<{ id: string; disposition: { kind: string; code?: string; reason?: string } }>;
    };
    expect(plan.devices.find((d) => d.id === collector.id)?.disposition).toEqual({
      kind: "refused",
      code: "host-managed",
      reason: REFUSAL,
    });
  });
});

describe("an installation nobody manages", () => {
  test("refuses none of those changes and says nothing about management", async () => {
    const { call, app, management } = await setup();
    const status = (await (await call("/status")).json()) as { managed?: unknown };
    expect(status.managed).toBeUndefined();
    expect((await call(`/admin/devices/${app.id}`, { method: "DELETE" })).status).toBe(200);
    expect(
      (await call("/admin/cloud-relay/account/unlink", { method: "POST", body: {} })).status,
    ).toBe(200);
    expect(management.accountUnlink).toHaveBeenCalledTimes(1);
    expect((await call("/admin/cloud-relay/disable", { method: "POST", body: {} })).status).toBe(
      200,
    );
  });
});
