// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  makeCommand,
  makeResponseErr,
  makeResponseOk,
  PROTOCOL_VERSION,
  type WsCommand,
} from "@omnesis/core";
import {
  AccountId,
  ProviderId,
  SCOPE_WRITE_ALL,
  SourceId,
  SourceType,
  type DeviceId,
  type DeviceKind,
} from "@omnesis/types";
import { sourceRunBy } from "./collector-source-state.js";
import { createDevice } from "./data/repositories/DeviceRepository.js";
import { createSource, deleteSource, updateSource } from "./data/repositories/SourceRepository.js";
import { createToken } from "./data/repositories/TokenRepository.js";
import { createFreshTestDatabase } from "./testing/fresh-database.js";
import { directWriteGate } from "./write-gate.js";
import { DeviceWsServer } from "./ws.js";

const NOTES = SourceId("obsidian:notes");

describe("a state push a connected collector does not accept", () => {
  let dbPath: string;
  let db: ReturnType<typeof createFreshTestDatabase>;
  let server: DeviceWsServer;
  let deviceId: DeviceId;

  async function connect(kind: DeviceKind = "collector") {
    const device = createDevice(db, { name: `study-${kind}`, kind });
    const token = createToken(db, device.id, [SCOPE_WRITE_ALL]);
    const frames: Array<{ kind: string }> = [];
    const ws = { send: (data: string) => frames.push(JSON.parse(data)), close: vi.fn() };
    server.onOpen(ws, "fictional-client", {
      tokenId: token.id,
      deviceId: device.id,
      scopes: [SCOPE_WRITE_ALL],
    });
    server.onMessage(
      ws,
      JSON.stringify(makeCommand("hello", { protocolVersion: PROTOCOL_VERSION })),
    );
    await vi.waitFor(() => expect(frames[0]?.kind).toBe("response"));
    deviceId = device.id;
    const commands = () => frames.filter((f) => f.kind === "command") as unknown as WsCommand[];
    return {
      ws,
      commands,
      refuseLatest: () =>
        server.onMessage(
          ws,
          JSON.stringify(makeResponseErr(commands().at(-1)!.id, "handler_error", "check failed")),
        ),
      acceptLatest: () =>
        server.onMessage(ws, JSON.stringify(makeResponseOk(commands().at(-1)!.id, { ok: true }))),
    };
  }

  function addNotes(config: Record<string, unknown> = {}) {
    createSource(db, {
      id: NOTES,
      providerId: ProviderId("obsidian:notes"),
      type: SourceType("obsidian"),
      accountId: AccountId("notes"),
      deviceId,
      config,
    });
  }

  const setNotes = (params: Record<string, unknown>) =>
    updateSource(db, NOTES, { config: { params } });

  function pushUpdate(): void {
    const source = sourceRunBy(db, deviceId, NOTES)!;
    server.sendCommand(deviceId, "source.updated", { source }).catch(() => {});
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(dbPath);
    server = new DeviceWsServer({ db, writeGate: directWriteGate(db) });
  });

  afterEach(() => {
    server.stop();
    vi.useRealTimers();
    db.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
  });

  test("is sent again with the settings as they are by then, until it is accepted", async () => {
    const collector = await connect();
    addNotes();
    pushUpdate();
    collector.refuseLatest();
    await vi.advanceTimersByTimeAsync(0);
    setNotes({ vault: "second" });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(collector.commands()).toHaveLength(2);
    expect(collector.commands()[1]).toMatchObject({
      type: "source.updated",
      payload: { source: { id: NOTES, config: { params: { vault: "second" } } } },
    });

    collector.refuseLatest();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(collector.commands()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(collector.commands()).toHaveLength(3);

    collector.acceptLatest();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(collector.commands()).toHaveLength(3);
  });

  test("is sent again when the collector never answers", async () => {
    const collector = await connect();
    addNotes();
    pushUpdate();
    await vi.advanceTimersByTimeAsync(30_000 + 2_000);
    expect(collector.commands().map((c) => c.type)).toEqual(["source.updated", "source.updated"]);
  });

  test("keeps trying every five minutes on a collector that goes on refusing", async () => {
    const collector = await connect();
    addNotes();
    pushUpdate();
    for (const delay of [2_000, 10_000, 30_000, 60_000, 300_000, 300_000]) {
      const sent = collector.commands().length;
      collector.refuseLatest();
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(collector.commands()).toHaveLength(sent);
      await vi.advanceTimersByTimeAsync(1);
      expect(collector.commands()).toHaveLength(sent + 1);
    }
  });

  test("a push refused while another attempt is unanswered gets its own attempt", async () => {
    const collector = await connect();
    addNotes();
    pushUpdate();
    collector.refuseLatest();
    await vi.advanceTimersByTimeAsync(2_000);
    const attempt = collector.commands()[1];
    setNotes({ vault: "third" });
    pushUpdate();
    collector.refuseLatest();
    await vi.advanceTimersByTimeAsync(0);
    server.onMessage(collector.ws, JSON.stringify(makeResponseOk(attempt.id, { ok: true })));

    await vi.advanceTimersByTimeAsync(10_000);
    expect(collector.commands()).toHaveLength(4);
    expect(collector.commands()[3]).toMatchObject({
      payload: { source: { config: { params: { vault: "third" } } } },
    });
  });

  test("a refused removal is made good by the list without the source", async () => {
    const collector = await connect();
    addNotes();
    deleteSource(db, NOTES);
    server.sendCommand(deviceId, "source.removed", { sourceId: NOTES }).catch(() => {});
    collector.refuseLatest();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(collector.commands()[1]).toMatchObject({
      type: "sources.snapshot",
      payload: { sources: [] },
    });
  });

  test("a source removed in the meantime is not brought back", async () => {
    const collector = await connect();
    addNotes();
    pushUpdate();
    collector.refuseLatest();
    await vi.advanceTimersByTimeAsync(0);
    deleteSource(db, NOTES);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(collector.commands()).toHaveLength(1);
  });

  test("nothing is sent once the collector has gone", async () => {
    const gone = await connect();
    addNotes();
    pushUpdate();
    gone.refuseLatest();
    await vi.advanceTimersByTimeAsync(0);
    server.onClose(gone.ws);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(gone.commands()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("stopping the gateway cancels the attempts it had planned", async () => {
    const collector = await connect();
    addNotes();
    pushUpdate();
    collector.refuseLatest();
    await vi.advanceTimersByTimeAsync(0);
    server.stop();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(collector.commands()).toHaveLength(1);
  });

  test("a phone that does not take the command is not sent it again", async () => {
    const phone = await connect("ios");
    server.sendCommand(deviceId, "source.removed", { sourceId: NOTES }).catch(() => {});
    phone.refuseLatest();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(phone.commands()).toHaveLength(1);
  });
});
