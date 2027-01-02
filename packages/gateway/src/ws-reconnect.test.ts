// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeCommand, makeResponseOk, PROTOCOL_VERSION, type WsCommand } from "@omnesis/core";
import { SCOPE_WRITE_ALL, type DeviceId, type DeviceKind, type TokenId } from "@omnesis/types";
import { createCollectorDeviceResolver } from "./collector-device-resolver.js";
import { createDevice } from "./data/repositories/DeviceRepository.js";
import { createToken } from "./data/repositories/TokenRepository.js";
import { createFreshTestDatabase } from "./testing/fresh-database.js";
import { directWriteGate } from "./write-gate.js";
import { DeviceWsServer, type DeviceWsOptions } from "./ws.js";

const GRACE_MS = 5_000;

describe("a collector whose connection is lost for a moment", () => {
  let dbPath: string;
  let db: ReturnType<typeof createFreshTestDatabase>;
  let server: DeviceWsServer;
  let collector: { id: DeviceId; tokenId: TokenId };

  function pair(name: string, kind: DeviceKind = "collector") {
    const device = createDevice(db, { name, kind });
    return { id: device.id, tokenId: createToken(db, device.id, [SCOPE_WRITE_ALL]).id };
  }

  function start(options: Partial<DeviceWsOptions> = {}) {
    server = new DeviceWsServer({
      db,
      writeGate: directWriteGate(db),
      reconnectGraceMs: GRACE_MS,
      ...options,
    });
  }

  /** Start a hello. An older client leaves out openCommands. */
  function hello(openCommands?: string[], as = collector, capabilities?: Record<string, unknown>) {
    const frames: Array<{ kind: string; type?: string; id?: string }> = [];
    const ws = { send: (data: string) => frames.push(JSON.parse(data)), close: vi.fn() };
    server.onOpen(ws, "fictional-client", {
      tokenId: as.tokenId,
      deviceId: as.id,
      scopes: [SCOPE_WRITE_ALL],
    });
    server.onMessage(
      ws,
      JSON.stringify(
        makeCommand("hello", {
          protocolVersion: PROTOCOL_VERSION,
          capabilities,
          ...(openCommands ? { openCommands } : {}),
        }),
      ),
    );
    return {
      ws,
      frames,
      commands: () => frames.filter((f) => f.kind === "command") as unknown as WsCommand[],
      answer: (id: WsCommand["id"]) =>
        server.onMessage(ws, JSON.stringify(makeResponseOk(id, { accounts: ["notes"] }))),
    };
  }

  async function connect(openCommands?: string[], as = collector) {
    const client = hello(openCommands, as);
    await vi.waitFor(() => expect(client.frames[0]?.kind).toBe("response"));
    return client;
  }

  const ask = (to = collector.id) =>
    server.sendCommand(to, "source.discover", { descriptorId: "obsidian" });

  /** The outcome so far, without waiting for one. */
  function watch(promise: Promise<unknown>) {
    const seen: { outcome?: string } = {};
    promise.then(
      () => (seen.outcome = "answered"),
      (err: Error) => (seen.outcome = err.message),
    );
    return seen;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    dbPath = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
    db = createFreshTestDatabase(dbPath);
    collector = pair("study");
    start();
  });

  afterEach(() => {
    server.stop();
    vi.useRealTimers();
    db.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
  });

  test("a command asked for while it is away is sent once it is back", async () => {
    const first = await connect([]);
    server.onClose(first.ws);
    const asked = ask();

    const second = await connect([]);
    await vi.waitFor(() => expect(second.commands()).toHaveLength(1));
    second.answer(second.commands()[0].id);

    await expect(asked).resolves.toEqual({ accounts: ["notes"] });
    expect(first.commands()).toEqual([]);
  });

  test("a held command follows the state the collector is sent on connecting", async () => {
    start({
      onDeviceConnected: ({ deviceId }) => {
        server.sendCommand(deviceId, "sources.snapshot", { sources: [] }).catch(() => {});
      },
    });
    const first = await connect([]);
    server.onClose(first.ws);
    ask().catch(() => {});

    const second = await connect([]);
    await vi.waitFor(() =>
      expect(second.commands().map((c) => c.type)).toEqual(["sources.snapshot", "source.discover"]),
    );
  });

  test("a push of the gateway's state is never held, so it cannot arrive after newer state", async () => {
    const first = await connect([]);
    server.onClose(first.ws);
    await expect(
      server.sendCommand(collector.id, "sources.snapshot", { sources: [] }),
    ).rejects.toThrow("not connected");
  });

  test("a command is refused as not connected when the collector stays away", async () => {
    const first = await connect([]);
    server.onClose(first.ws);
    const seen = watch(ask());
    await vi.advanceTimersByTimeAsync(GRACE_MS - 1);
    expect(seen.outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.outcome).toContain("not connected");
    // It is plainly offline from now on.
    await expect(ask()).rejects.toThrow("not connected");
  });

  test("a command's own timeout ends the wait first", async () => {
    const first = await connect([]);
    server.onClose(first.ws);
    const seen = watch(
      server.sendCommand(collector.id, "source.discover", { descriptorId: "obsidian" }, 1_000),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen.outcome).toContain("not connected");
  });

  test("a command in flight is answered on the next connection and not sent again", async () => {
    const first = await connect([]);
    const asked = ask();
    const [{ id }] = first.commands();
    const seen = watch(asked);
    server.onClose(first.ws);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen.outcome).toBeUndefined();

    const second = await connect([id]);
    second.answer(id);
    await expect(asked).resolves.toEqual({ accounts: ["notes"] });
    expect(second.commands()).toEqual([]);
  });

  test("a command in flight moves to the new connection even before the old one is seen to close", async () => {
    const first = await connect([]);
    const asked = ask();
    const [{ id }] = first.commands();
    const second = await connect([id]);
    server.onClose(first.ws);
    second.answer(id);
    await expect(asked).resolves.toEqual({ accounts: ["notes"] });
  });

  /** Delay the presence write only on return, after validating the hello. */
  async function returning(timeout = 30_000) {
    const setup = Promise.withResolvers<void>();
    const connected = vi.fn(() => setup.promise).mockResolvedValueOnce(undefined);
    start({ onCollectorConnected: connected });
    const first = await connect([]);
    const command = server.sendCommand(
      collector.id,
      "source.discover",
      { descriptorId: "obsidian" },
      timeout,
    );
    const seen = watch(command);
    const [{ id }] = first.commands();
    return { first, command, id, seen, setup, connected };
  }

  test.each([false, true])(
    "setup can finish after the grace, including overlapping sockets (%s)",
    async (overlap) => {
      const { first, command, id, seen, setup, connected } = await returning();
      const missing = watch(ask());
      if (!overlap) server.onClose(first.ws);
      const next = hello([id]);
      await vi.waitFor(() => expect(connected).toHaveBeenCalledTimes(2));
      if (overlap) server.onClose(first.ws);
      const held = watch(ask());
      next.answer(id);
      await vi.advanceTimersByTimeAsync(GRACE_MS + 1);
      expect(next.frames).toEqual([]);
      expect(server.isConnected(collector.id)).toBe(false);
      expect(missing.outcome).toBe("device disconnected");
      expect(held.outcome).toContain("not connected");
      expect(seen.outcome).toBeUndefined();

      setup.resolve();
      await vi.waitFor(() => expect(next.frames[0]?.kind).toBe("response"));
      expect(next.commands()).toEqual([]);
      next.answer(id);
      await expect(command).resolves.toEqual({ accounts: ["notes"] });
    },
  );

  test("setup never extends the original command deadline", async () => {
    const { first, id, seen, setup } = await returning(GRACE_MS + 20);
    server.onClose(first.ws);
    const next = hello([id]);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 19);
    expect(seen.outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.outcome).toContain("timed out");
    setup.resolve();
    await vi.waitFor(() => expect(next.frames[0]?.kind).toBe("response"));
    expect(next.commands()).toEqual([]);
  });

  test("a hello under a different token cannot hold the command during setup", async () => {
    const { first, id, seen, setup } = await returning();
    server.onClose(first.ws);
    const tokenId = createToken(db, collector.id, [SCOPE_WRITE_ALL]).id;
    const next = hello([id], { id: collector.id, tokenId });
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(seen.outcome).toBe("device disconnected");
    setup.resolve();
    await vi.waitFor(() => expect(next.frames[0]?.kind).toBe("response"));
    expect(next.commands()).toEqual([]);
  });

  test.each(["close", "replace", "fail"] as const)(
    "a lost returning socket settles the command after the grace (%s)",
    async (reason) => {
      const { first, id, seen, setup } = await returning();
      server.onClose(first.ws);
      const next = hello([id]);
      await vi.advanceTimersByTimeAsync(GRACE_MS);
      expect(seen.outcome).toBeUndefined();
      if (reason === "replace") server.disconnectDevice(collector.id);
      else if (reason === "close") server.onClose(next.ws);
      if (reason === "fail") setup.reject(new Error("presence unavailable"));
      else setup.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(seen.outcome).toBe(
        reason === "replace"
          ? "device credentials replaced"
          : reason === "close"
            ? "device disconnected"
            : "collector setup failed",
      );
      expect(server.isConnected(collector.id)).toBe(false);
    },
  );

  test("losing a half-open return preserves the rest of the original grace", async () => {
    const { first, id, seen, setup, command } = await returning();
    server.onClose(first.ws);
    await vi.advanceTimersByTimeAsync(1_000);
    const next = hello([id]);
    await vi.advanceTimersByTimeAsync(500);
    server.onClose(next.ws);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(seen.outcome).toBeUndefined();
    const last = hello([id]);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(seen.outcome).toBeUndefined();
    setup.resolve();
    await vi.waitFor(() => expect(last.frames[0]?.kind).toBe("response"));
    expect(next.frames).toEqual([]);
    last.answer(id);
    await expect(command).resolves.toEqual({ accounts: ["notes"] });
  });

  test.each(["ready", "fail", "replaced"] as const)(
    "a return counts before its capabilities write finishes (%s)",
    async (outcome) => {
      const gate = directWriteGate(db);
      const write =
        Promise.withResolvers<Awaited<ReturnType<typeof gate.updateDeviceCapabilities>>>();
      const updating = vi
        .spyOn(gate, "updateDeviceCapabilities")
        .mockImplementationOnce(() => write.promise);
      start({ writeGate: gate });
      const first = await connect([]);
      const command = ask();
      const seen = watch(command);
      const [{ id }] = first.commands();
      server.onClose(first.ws);
      const next = hello([id], collector, {});
      expect(updating).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(GRACE_MS + 1);
      expect(seen.outcome).toBeUndefined();
      expect(server.isConnected(collector.id)).toBe(false);
      if (outcome === "replaced") server.disconnectDevice(collector.id);
      if (outcome === "fail") write.reject(new Error("capabilities unavailable"));
      else write.resolve([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(next.commands()).toEqual([]);
      if (outcome === "ready") {
        expect(next.frames[0]?.kind).toBe("response");
        next.answer(id);
        await expect(command).resolves.toEqual({ accounts: ["notes"] });
      } else {
        expect(next.ws.close).toHaveBeenCalledOnce();
        expect(server.isConnected(collector.id)).toBe(false);
        expect(seen.outcome).toBe(
          outcome === "fail" ? "collector setup failed" : "device credentials replaced",
        );
      }
    },
  );

  test("an unrelated hello finishing first cannot discard an already returning answer", async () => {
    const { first, command, id, seen, setup, connected } = await returning();
    server.onClose(first.ws);
    const next = hello([id]);
    expect(connected).toHaveBeenCalledTimes(2);
    connected.mockResolvedValueOnce(undefined);
    const other = await connect([]);
    other.answer(id);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 1);
    expect(seen.outcome).toBeUndefined();
    setup.resolve();
    await vi.waitFor(() => expect(next.frames[0]?.kind).toBe("response"));
    next.answer(id);
    await expect(command).resolves.toEqual({ accounts: ["notes"] });
  });

  test.each([false, true])(
    "the newest matching hello can answer when setup finishes out of order (%s)",
    async (olderFinishesLast) => {
      const { first, command, id, seen, setup, connected } = await returning();
      const later = Promise.withResolvers<void>();
      server.onClose(first.ws);
      const second = hello([id]);
      connected.mockImplementationOnce(() => later.promise);
      const third = hello([id]);
      expect(connected).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(GRACE_MS + 1);
      const [a, b] = olderFinishesLast ? [later, setup] : [setup, later];
      a.resolve();
      await vi.advanceTimersByTimeAsync(0);
      b.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(second.frames[0]?.kind).toBe("response");
      expect(third.frames[0]?.kind).toBe("response");
      second.answer(id);
      server.onClose(second.ws);
      await vi.advanceTimersByTimeAsync(0);
      expect(seen.outcome).toBeUndefined();
      third.answer(id);
      await expect(command).resolves.toEqual({ accounts: ["notes"] });
    },
  );

  test("a different disconnect cannot renew the grace of an earlier command", async () => {
    const { first, id, seen, setup, connected } = await returning();
    server.onClose(first.ws);
    const next = hello([id]);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 1);
    expect(seen.outcome).toBeUndefined();
    connected.mockResolvedValueOnce(undefined);
    const other = await connect([]);
    server.onClose(other.ws);
    server.onClose(next.ws);
    setup.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.outcome).toBe("device disconnected");
    expect(next.frames).toEqual([]);
  });

  test.each(["answer", "expire"] as const)(
    "a late older setup cannot consume the newer socket's grace (%s)",
    async (outcome) => {
      const { first, command, id, seen, setup, connected } = await returning();
      server.onClose(first.ws);
      const older = hello([id]);
      connected.mockResolvedValue(undefined);
      const newer = await connect([id]);
      server.onClose(newer.ws);
      const held = watch(ask());
      await vi.advanceTimersByTimeAsync(1_000);
      setup.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(older.frames[0]?.kind).toBe("response");
      expect(older.commands()).toHaveLength(1);
      older.answer(older.commands()[0].id);
      older.answer(id);
      await vi.advanceTimersByTimeAsync(GRACE_MS - 1_001);
      expect(held.outcome).toBe("answered");
      expect(seen.outcome).toBeUndefined();
      if (outcome === "expire") {
        await vi.advanceTimersByTimeAsync(1);
        expect(seen.outcome).toBe("device disconnected");
      } else {
        const latest = await connect([id]);
        latest.answer(id);
        await expect(command).resolves.toEqual({ accounts: ["notes"] });
      }
    },
  );

  test.each([false, true])(
    "successive drops have independent deadlines when the returning hello overlaps (unlisted command: %s)",
    async (extra) => {
      const { first, command, id, seen, setup, connected } = await returning();
      const next = hello([id]);
      const older = extra ? watch(ask()) : undefined;
      server.onClose(first.ws);
      await vi.advanceTimersByTimeAsync(GRACE_MS - 100);
      setup.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(next.frames[0]?.kind).toBe("response");
      server.onClose(next.ws);
      const fresh = watch(ask());
      await vi.advanceTimersByTimeAsync(99);
      expect(older?.outcome).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      if (older) expect(older.outcome).toBe("device disconnected");
      await vi.advanceTimersByTimeAsync(GRACE_MS - 200);
      expect(seen.outcome).toBeUndefined();
      expect(fresh.outcome).toBeUndefined();
      connected.mockResolvedValue(undefined);
      const final = await connect([id]);
      await vi.advanceTimersByTimeAsync(0);
      final.answer(id);
      await expect(command).resolves.toEqual({ accounts: ["notes"] });
      expect(final.commands()).toHaveLength(1);
      final.answer(final.commands()[0].id);
      await vi.advanceTimersByTimeAsync(0);
      expect(fresh.outcome).toBe("answered");
    },
  );

  test("the first socket can still answer before another finishes setup", async () => {
    const { first, command, id, setup } = await returning();
    const next = hello([id]);
    first.answer(id);
    await expect(command).resolves.toEqual({ accounts: ["notes"] });
    setup.resolve();
    await vi.waitFor(() => expect(next.frames[0]?.kind).toBe("response"));
    expect(next.commands()).toEqual([]);
  });

  test("a command the returning collector does not name fails at once", async () => {
    const first = await connect([]);
    const seen = watch(ask());
    server.onClose(first.ws);
    await connect([]);
    await vi.waitFor(() => expect(seen.outcome).toBe("device disconnected"));
  });

  test("a command in flight fails when the collector stays away", async () => {
    const first = await connect([]);
    const seen = watch(ask());
    server.onClose(first.ws);
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(seen.outcome).toBe("device disconnected");
  });

  test("a client that does not say it answers later has its commands failed at once", async () => {
    const first = await connect();
    const seen = watch(ask());
    server.onClose(first.ws);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.outcome).toBe("device disconnected");
  });

  test("another device cannot take over a command by naming it", async () => {
    const other = pair("attic");
    const first = await connect([]);
    const asked = ask();
    const seen = watch(asked);
    const [{ id }] = first.commands();
    server.onClose(first.ws);

    const intruder = await connect([id], other);
    intruder.answer(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.outcome).toBeUndefined();

    const second = await connect([id]);
    second.answer(id);
    await expect(asked).resolves.toEqual({ accounts: ["notes"] });
  });

  test("the same device under another token cannot take over a command", async () => {
    const first = await connect([]);
    const seen = watch(ask());
    const [{ id }] = first.commands();
    server.onClose(first.ws);
    const tokenId = createToken(db, collector.id, [SCOPE_WRITE_ALL]).id;
    await connect([id], { id: collector.id, tokenId });
    await vi.waitFor(() => expect(seen.outcome).toBe("device disconnected"));
  });

  test("replaced credentials fail what was waiting for the collector", async () => {
    const first = await connect([]);
    const inFlight = watch(ask());
    server.onClose(first.ws);
    const held = watch(ask());
    server.disconnectDevice(collector.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(inFlight.outcome).toBe("device credentials replaced");
    expect(held.outcome).toContain("not connected");
  });

  test("stopping the gateway leaves nobody waiting", async () => {
    const first = await connect([]);
    const inFlight = watch(ask());
    server.onClose(first.ws);
    const held = watch(ask());
    server.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(inFlight.outcome).toBe("gateway shutting down");
    expect(held.outcome).toContain("not connected");
  });

  test("a phone is not waited for", async () => {
    const phone = pair("pocket", "ios");
    const first = await connect([], phone);
    server.onClose(first.ws);
    await expect(ask(phone.id)).rejects.toThrow("not connected");
  });

  describe("choosing the device of a request", () => {
    const resolver = () =>
      createCollectorDeviceResolver({
        db,
        wsServer: server,
        writeGate: directWriteGate(db),
        jsonErr: (status, code) => Response.json({ code }, { status }),
      });

    test("waits for it, named or not", async () => {
      const first = await connect([]);
      server.onClose(first.ws);
      const named = resolver().resolveCollectorDeviceId(collector.id);
      const only = resolver().resolveCollectorDeviceId();
      const forType = resolver().resolveCollectorDeviceIdForType(undefined, "obsidian");
      await connect([]);
      expect(await Promise.all([named, only, forType])).toEqual([
        collector.id,
        collector.id,
        collector.id,
      ]);
    });

    test("reports it offline when it stays away", async () => {
      const first = await connect([]);
      server.onClose(first.ws);
      const named = resolver().resolveCollectorDeviceId(collector.id);
      await vi.advanceTimersByTimeAsync(GRACE_MS);
      const answer = await named;
      expect(answer).toBeInstanceOf(Response);
      expect((answer as unknown as Response).status).toBe(503);
    });
  });
});
