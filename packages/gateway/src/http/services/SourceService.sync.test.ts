// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join as fixtureJoin } from "node:path";
import { tmpdir as fixtureTmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { AccountId, SourceId, SourceType, type DeviceId } from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { addSourceMember, createSource } from "../../data/repositories/SourceRepository.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { directWriteGate } from "../../write-gate.js";
import { cascadeCognitiveStateThroughGate } from "../../brain/cognitive-state-cascade.js";
import { StatusCache } from "./StatusCache.js";
import { SourceService, type SourceServiceDeps } from "./SourceService.js";
import { SourceDataRemovalService } from "./SourceDataRemovalService.js";
import type { DeviceWsServer } from "../../ws.js";
import type Database from "better-sqlite3";

let db: Database.Database;
let dbPath: string;

beforeEach(() => {
  dbPath = fixtureJoin(fixtureTmpdir(), `omnesis-sourceservice-sync-${randomUUID()}.db`);
  db = createFreshTestDatabase(dbPath);
});

afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix);
  }
});

function makeService(overrides: Partial<SourceServiceDeps> = {}): SourceService {
  const writeGate = directWriteGate(db);
  const statusCache = new StatusCache(db);
  statusCache.refreshDb();
  return new SourceService({
    db,
    writeGate,
    statusCache,
    sourceDataRemoval: new SourceDataRemovalService({
      db,
      writeGate,
      cascadeCognitionFor: (ids) => cascadeCognitiveStateThroughGate(db, writeGate, ids),
    }),
    listDevices: () => [],
    notifySourceChange: () => {},
    syncSourceSettingsToConfig: async () => {},
    ...overrides,
  });
}

function wsServer(
  reply: (deviceId: DeviceId) => Promise<unknown>,
  online: (deviceId: DeviceId) => boolean = () => true,
): { server: DeviceWsServer; sendCommand: ReturnType<typeof vi.fn> } {
  const sendCommand = vi.fn((deviceId: DeviceId) => reply(deviceId));
  return {
    server: {
      sendCommand,
      isConnected: online,
      waitForReturn: async (id: DeviceId) => online(id),
    } as unknown as DeviceWsServer,
    sendCommand,
  };
}

function seedExclusive(): { sourceId: SourceId; owner: DeviceId } {
  const owner = createDevice(db, { name: "Maya-Laptop", kind: "collector" }).id;
  const source = createSource(db, {
    type: SourceType("gmail"),
    accountId: AccountId("sync-test@example.com"),
    deviceId: owner,
  });
  if (!source) throw new Error("fixture source was not created");
  return { sourceId: source.id, owner };
}

describe("SourceService.dispatchSync", () => {
  test("sends an exclusive source to its owner and returns the owner's reply", async () => {
    const { sourceId, owner } = seedExclusive();
    const ws = wsServer(async () => ({ ok: true, triggered: 1 }));
    const result = await makeService({ wsServer: ws.server }).dispatchSync(sourceId);
    expect(result).toEqual({
      fanOut: false,
      replies: [{ deviceId: owner, ok: true, triggered: 1 }],
    });
    expect(ws.sendCommand).toHaveBeenCalledWith(owner, "source.sync", { sourceId });
  });

  test("turns a device that cannot be reached into a failed reply", async () => {
    const { sourceId, owner } = seedExclusive();
    const ws = wsServer(async () => {
      throw new Error(`device ${owner} not connected`);
    });
    const result = await makeService({ wsServer: ws.server }).dispatchSync(sourceId);
    expect(result.replies).toEqual([
      { deviceId: owner, ok: false, error: `device ${owner} not connected` },
    ]);
  });

  test("fans a replicated source out to its online members only", async () => {
    const owner = createDevice(db, { name: "Maya-Laptop", kind: "collector" }).id;
    const sibling = createDevice(db, { name: "Studio-Mini", kind: "collector" }).id;
    const offline = createDevice(db, { name: "Old-Tower", kind: "collector" }).id;
    const source = createSource(db, {
      type: SourceType("tasks-synth"),
      accountId: AccountId("local"),
      deviceId: owner,
      multiDeviceMode: "replicated",
    });
    if (!source) throw new Error("fixture source was not created");
    addSourceMember(db, source.id, sibling);
    addSourceMember(db, source.id, offline);
    const ws = wsServer(
      async () => ({ ok: true, triggered: 1 }),
      (d) => d !== offline,
    );
    const result = await makeService({ wsServer: ws.server }).dispatchSync(source.id);
    expect(result.fanOut).toBe(true);
    expect(result.replies.map((r) => r.deviceId).sort()).toEqual([owner, sibling].sort());
  });

  test("refuses without a WS server and for an unknown source", async () => {
    const { sourceId } = seedExclusive();
    await expect(makeService().dispatchSync(sourceId)).rejects.toMatchObject({ status: 503 });
    const ws = wsServer(async () => ({ ok: true }));
    await expect(
      makeService({ wsServer: ws.server }).dispatchSync(SourceId("gmail:nobody@example.com")),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("SourceService.syncNow", () => {
  test("a collector that neither starts nor is running a sync fails at once", async () => {
    const { sourceId } = seedExclusive();
    const ws = wsServer(async () => ({ ok: true, triggered: 0, skipped: 0 }));
    const result = await makeService({ wsServer: ws.server }).syncNow({
      sourceIds: [sourceId],
      timeoutMs: 60_000,
    });
    expect(result.sources[0]).toMatchObject({ sourceId, outcome: "dispatch-failed" });
    expect(result.elapsedMs).toBeLessThan(5_000);
    expect(ws.sendCommand).toHaveBeenCalledTimes(1);
  });

  test("an unreachable owner is a dispatch failure naming the reason", async () => {
    const { sourceId } = seedExclusive();
    const ws = wsServer(async () => ({ ok: false, error: "collector busy" }));
    const result = await makeService({ wsServer: ws.server }).syncNow({ sourceIds: [sourceId] });
    expect(result.sources[0]).toMatchObject({
      outcome: "dispatch-failed",
      message: "collector busy",
    });
    expect(result).not.toHaveProperty("newItems");
  });
});
