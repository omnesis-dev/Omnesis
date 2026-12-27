// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AccountId, SCOPE_ADMIN, SCOPE_READ, SourceType } from "@omnesis/types";
import { ConfigStore } from "../../../config-store.js";
import { createFreshTestDatabase } from "../../../testing/fresh-database.js";
import { createDevice } from "../../../data/repositories/DeviceRepository.js";
import { createSource } from "../../../data/repositories/SourceRepository.js";
import { createToken } from "../../../data/repositories/TokenRepository.js";
import { createServer } from "../../../server.js";
import { directWriteGate } from "../../../write-gate.js";
import type { createDatabase } from "../../../db.js";
import type { DeviceWsServer } from "../../../ws.js";

type Db = ReturnType<typeof createDatabase>;

const TYPE = "visits-synth";
const SETTINGS = [
  { name: "folder", kind: "path", label: "Folder", change: "next-sync", hostCheck: true },
  { name: "label", kind: "string", label: "Label", change: "fixed" },
];

let db: Db;
let dbPath: string;
let configDir: string;
let configStore: ConfigStore;
let app: ReturnType<typeof createServer>;
let adminToken: string;
let sendCommand: ReturnType<typeof vi.fn>;
let descriptorsByDevice: Map<string, Array<Record<string, unknown>>>;

beforeEach(async () => {
  dbPath = join(tmpdir(), `omnesis-source-settings-http-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
  configDir = mkdtempSync(join(tmpdir(), "omnesis-source-settings-cfg-"));
  configStore = new ConfigStore({ filePath: join(configDir, "omnesis.json"), watchDebounceMs: 40 });
  await configStore.load();
  const cli = createDevice(db, { name: "Fictional CLI", kind: "cli" });
  adminToken = createToken(db, cli.id, [SCOPE_ADMIN, SCOPE_READ]).token;
  descriptorsByDevice = new Map();
  sendCommand = vi.fn(async (deviceId: string, type: string) => {
    if (type === "source.descriptors") {
      return { descriptors: descriptorsByDevice.get(deviceId) ?? [], hostname: "host.example.com" };
    }
    if (type === "source.validate-param") return { valid: true };
    return { sourceIds: [`${TYPE}:main`] };
  });
  app = createServer(db, dbPath, {
    configDir,
    configStore,
    writeGate: directWriteGate(db),
    wsServer: {
      sendCommand,
      isConnected: () => true,
      waitForReturn: async () => true,
      connectionEpoch: () => 1,
    } as unknown as DeviceWsServer,
  });
});

afterEach(async () => {
  await app.close();
  configStore.stop();
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  }
  rmSync(configDir, { recursive: true, force: true });
});

const request = (path: string, init: RequestInit = {}) =>
  app.request(path, {
    ...init,
    headers: {
      authorization: `Bearer ${adminToken}`,
      "content-type": "application/json",
      ...init.headers,
    },
  });

function collector(name: string, speaksSettings: boolean) {
  const device = createDevice(db, {
    name,
    kind: "collector",
    capabilities: {
      hostableSourceTypes: [SourceType(TYPE)],
      ...(speaksSettings ? { sourceSettings: true as const } : {}),
    },
  });
  descriptorsByDevice.set(device.id, [
    {
      id: TYPE,
      name: "Visits",
      hasDiscover: false,
      ...(speaksSettings ? { settings: SETTINGS } : {}),
    },
  ]);
  return device;
}

describe("POST /admin/sources/add with settings", () => {
  const add = (deviceId: string, settings?: Record<string, unknown>) =>
    request("/admin/sources/add", {
      method: "POST",
      body: JSON.stringify({
        deviceId,
        descriptorId: TYPE,
        accountIds: ["main"],
        params: { folder: "/visits" },
        ...(settings ? { settings } : {}),
      }),
    });

  test("passes them to a collector that applies them before the first sync", async () => {
    const device = collector("Current collector", true);
    const response = await add(device.id, { syncInterval: "2h" });
    expect(response.status).toBe(200);
    expect(sendCommand).toHaveBeenCalledWith(
      device.id,
      "source.add",
      {
        descriptorId: TYPE,
        accountIds: ["main"],
        params: { folder: "/visits" },
        settings: { syncInterval: "2h" },
      },
      60_000,
    );
  });

  test("refuses them for an older collector instead of letting it drop them", async () => {
    const device = collector("Older collector", false);
    const response = await add(device.id, { syncInterval: "2h" });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "COLLECTOR_SETTINGS_UNSUPPORTED",
    });
    expect(sendCommand).not.toHaveBeenCalledWith(
      device.id,
      "source.add",
      expect.anything(),
      expect.anything(),
    );
  });

  test("without settings, adds through an older collector exactly as before", async () => {
    const device = collector("Older collector", false);
    expect((await add(device.id)).status).toBe(200);
    expect(sendCommand).toHaveBeenCalledWith(
      device.id,
      "source.add",
      { descriptorId: TYPE, accountIds: ["main"], params: { folder: "/visits" } },
      60_000,
    );
  });
});

describe("GET /admin/source-descriptors across collector versions", () => {
  test("serves the description that declares settings, whichever collector answered first", async () => {
    collector("Older collector", false);
    const current = collector("Current collector", true);
    const response = await request("/admin/source-descriptors");
    const body = (await response.json()) as {
      items: Array<{ id: string; settings?: unknown[]; devices: Array<{ id: string }> }>;
    };
    const visits = body.items.find((item) => item.id === TYPE);
    expect(visits?.settings).toEqual(SETTINGS);
    expect(visits?.devices.map((device) => device.id)).toContain(current.id);
    expect(visits?.devices).toHaveLength(2);
  });
});

describe("/admin/sources/:id/settings", () => {
  function hostedSource() {
    const device = collector("Current collector", true);
    return createSource(db, {
      type: SourceType(TYPE),
      accountId: AccountId("main"),
      deviceId: device.id,
      config: { params: { folder: "/visits", label: "north" } },
    });
  }

  test("reads, then saves a change against the revision it read", async () => {
    const source = hostedSource();
    await configStore.put({
      sources: { [source.id]: { params: { folder: "/visits", label: "north" } } },
    });
    const read = await request(`/admin/sources/${encodeURIComponent(source.id)}/settings`);
    expect(read.status).toBe(200);
    const view = (await read.json()) as { revision: string; providerSettings: string };
    expect(view.providerSettings).toBe("declared");

    const saved = await request(`/admin/sources/${encodeURIComponent(source.id)}/settings`, {
      method: "PATCH",
      body: JSON.stringify({
        revision: view.revision,
        set: { folder: "/elsewhere", syncInterval: "1h" },
      }),
    });
    expect(saved.status).toBe(200);
    expect(configStore.get().sources?.[source.id]).toMatchObject({
      syncInterval: "1h",
      params: { folder: "/elsewhere", label: "north" },
    });

    const stale = await request(`/admin/sources/${encodeURIComponent(source.id)}/settings`, {
      method: "PATCH",
      body: JSON.stringify({ revision: view.revision, set: { syncInterval: "2h" } }),
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ code: "SETTINGS_CHANGED" });
  });

  test("refuses a fixed setting", async () => {
    const source = hostedSource();
    const response = await request(`/admin/sources/${encodeURIComponent(source.id)}/settings`, {
      method: "PATCH",
      body: JSON.stringify({ set: { label: "south" } }),
    });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ code: "SETTING_FIXED" });
  });

  test("an unknown source is a 404", async () => {
    expect((await request("/admin/sources/visits-synth%3Anone/settings")).status).toBe(404);
  });
});
