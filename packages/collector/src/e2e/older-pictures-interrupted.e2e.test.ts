// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Fetching the small copies of older pictures, interrupted: a real gateway and
 * real collectors (source manager, sync engine and command channel) that host
 * an invented album.
 *
 * The album stores its photos without copies, and gives one photo's copy for
 * each page of the pass, so a test can stop the pass at any photo and see
 * which are read again. Whatever ends the pass early, it goes on or is offered
 * again, its counts end exact, every photo has its copy, no document and no
 * position of an ordinary sync moves, and nothing is left running.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { GATEWAY_PREVIEW_STORE_FILE } from "@omnesis/core";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import { defineSource } from "@omnesis/source-sdk";
import {
  SourceType,
  type ContentPassStatus,
  type DeviceCapability,
  type DocumentInput,
  type ProviderId,
  type SourceId,
} from "@omnesis/types";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { createCommandDispatch } from "../ws-command-dispatch.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { MultiCollectorHarness } from "./multi-collector-harness.js";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 90_000 });

const WAIT = { timeout: 45_000, interval: 50 };
const LEASE_TTL_MS = 1_500;
const PHOTOS = 8;
const MODES = ["exclusive", "replicated", "handoff"] as const;
type Mode = (typeof MODES)[number];
const typeOf = (mode: Mode) => `album-${mode}`;

/** A small baseline JPEG of 512 by 384 that differs from photo to photo. */
function jpeg(photo: number): Uint8Array {
  const head = [
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x80, 0x02,
    0x00, 0x01, 0x01, 0x11, 0x00,
  ];
  const bytes = new Uint8Array(256).fill(photo + 1, head.length);
  bytes.set(head, 0);
  bytes.set([0xff, 0xd9], bytes.length - 2);
  return bytes;
}

function photoDocument(providerId: ProviderId, sourceId: SourceId, photo: number): DocumentInput {
  const externalId = `photo-${photo}`;
  const at = new Date(Date.UTC(2026, 3, 1, 9, photo)).toISOString();
  return {
    providerId,
    sourceId,
    externalId,
    title: `Invented photo ${photo}`,
    content: `Invented photo number ${photo}`,
    contentHash: `hash-${photo}`,
    metadata: { documentType: "photo" },
    sourceCreatedAt: at,
    sourceUpdatedAt: at,
  };
}

/** What one machine's album did, and where it is to stop. */
class Machine {
  /** The photo each page of a pass started at. */
  pages: number[] = [];
  /** Whether each ordinary sync read everything. */
  syncs: Array<"all" | "new"> = [];
  private stopAt = Number.POSITIVE_INFINITY;
  private readonly held = new Set<() => void>();

  /** Hold the page that starts at `photo`, and those after it, until {@link release}. */
  hold(photo: number): void {
    this.stopAt = photo;
  }
  release(): void {
    this.stopAt = Number.POSITIVE_INFINITY;
    for (const go of this.held) go();
    this.held.clear();
  }
  async page(photo: number, signal: AbortSignal): Promise<void> {
    this.pages.push(photo);
    if (photo < this.stopAt) return;
    await new Promise<void>((resolve, reject) => {
      this.held.add(resolve);
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  }
  /** Waits until a page is held. */
  untilHeld(): Promise<void> {
    return vi.waitFor(() => expect(this.held.size).toBeGreaterThan(0), WAIT);
  }
  forget(): void {
    this.pages = [];
    this.syncs = [];
  }
}

function album(mode: Mode, machine: Machine) {
  return defineSource({
    id: typeOf(mode),
    name: `Album (${mode})`,
    description: "Invented photos",
    authType: "local",
    pictureCopies: true,
    contentPasses: [{ content: "pictures" }],
    multiDevice:
      mode === "replicated" ? { mode, replicaVersionPolicy: "source-updated-at" } : { mode },
    create: async ({ host, providerId, sourceId }) => ({
      sync: async (cursor) => {
        machine.syncs.push(cursor === null ? "all" : "new");
        return {
          documents:
            cursor === null
              ? Array.from({ length: PHOTOS }, (_, photo) =>
                  photoDocument(providerId, sourceId, photo),
                )
              : [],
          deletedExternalIds: [],
          cursor: { through: PHOTOS },
          hasMore: false,
        };
      },
      syncContent: async (cursor, { signal }) => {
        const photo = (cursor?.photo as number | undefined) ?? 0;
        await machine.page(photo, signal);
        void host?.previews?.offer({
          externalId: `photo-${photo}`,
          render: async () => ({
            contentType: "image/jpeg",
            width: 512,
            height: 384,
            capturedAt: "2026-04-01T09:00:00.000Z",
            bytes: jpeg(photo),
          }),
        });
        return {
          documents: [photoDocument(providerId, sourceId, photo)],
          cursor: { photo: photo + 1 },
          hasMore: photo + 1 < PHOTOS,
          seen: 1,
        };
      },
    }),
  });
}

interface Collector {
  engine: SyncEngine;
  ws: GatewayWsClient;
  /** Its process is gone: nothing it still has under way reaches the gateway. */
  kill: () => void;
}

/** One machine: its album, its pairing, and the collector that runs on it now. */
interface Host {
  name: string;
  deviceId: string;
  token: string;
  machine: Machine;
  collector: Collector;
}

let harness: MultiCollectorHarness;
let scratch: string;
let alpha: Host;
let beta: Host;
const collectors: Collector[] = [];

const send = <T>(method: string, path: string, body: unknown) =>
  harness.json<T>(path, { method, body: JSON.stringify(body) });

function startCollector(host: Omit<Host, "collector">): Collector {
  const definitions = MODES.map((mode) => album(mode, host.machine));
  const descriptors = definitions.flatMap((definition) => extractDescriptors(definition));
  let dead = false;
  const http = new HttpGatewayClient(harness.gatewayUrl, host.token);
  const gateway = new Proxy(http, {
    get(target, name) {
      const member = Reflect.get(target, name) as unknown;
      if (typeof member !== "function") return member;
      return (...args: unknown[]) =>
        dead
          ? Promise.reject(new Error("this collector is gone"))
          : (member as (...given: unknown[]) => unknown).apply(target, args);
    },
  });
  const engine = new SyncEngine(gateway);
  const manager = new SourceManager(
    engine,
    gateway,
    { sources: {}, defaultSyncInterval: "999999s" },
    { definitions, descriptors, configDir: join(scratch, host.name) },
  );
  const capabilities: DeviceCapability = {
    hostname: `${host.name}.example.com`,
    platform: "linux",
    hostableSourceTypes: descriptors.map((d) => SourceType(d.id)),
    syncLease: true,
    sourceSettings: true,
    multiDeviceModes: { [typeOf("replicated")]: "replicated", [typeOf("handoff")]: "handoff" },
    replicaVersionPolicies: { [typeOf("replicated")]: "source-updated-at" },
    memberScopedParams: Object.fromEntries(
      descriptors.map((d) => [d.id, d.memberScopedParamNames ?? []]),
    ),
    resyncContents: Object.fromEntries(
      descriptors.map((d) => [d.id, [...(d.resyncContents ?? [])]]),
    ),
  };
  const ws = new GatewayWsClient(harness.gatewayUrl, host.token, { capabilities });
  const handlers = createSourceWsHandlers({
    sourceManager: manager,
    gateway,
    emitEvent: (type, payload) => ws.emitEvent(type, payload),
  });
  const commands = createCommandDispatch();
  commands.register("sources.snapshot", async ({ sources, lab }) => {
    await manager.setImageUnderstanding(lab?.imageUnderstanding === true);
    await manager.applySourcesSnapshot(sources);
    return { ok: true, applied: sources.length };
  });
  for (const type of ["source.added", "source.updated"] as const) {
    commands.register(type, async ({ source }) => {
      if (source) await manager.applySourcesSnapshot([source], { merge: true });
      return { ok: true, applied: Boolean(source) };
    });
  }
  commands.register("source.removed", async ({ sourceId }) => {
    await manager.removeSources([sourceId]);
    return { ok: true, applied: true };
  });
  commands.register("source.sync", ({ sourceId, restart }) => {
    const result = engine.triggerSync(sourceId, { restart: restart === true });
    return {
      ok: !result.error,
      triggered: result.triggered.length,
      skipped: result.skipped.length,
      disabled: result.disabled.length,
      restarting: result.restarting.length,
    };
  });
  ws.onCommand(async (command) => {
    const handled = handlers.handle(command) ?? commands.handle(command);
    if (handled === undefined) throw new Error(`Unhandled collector command ${command.type}`);
    return handled;
  });
  ws.connect();
  const collector = {
    engine,
    ws,
    kill: () => {
      dead = true;
      ws.disconnect();
      engine.stopSyncLoop();
    },
  };
  collectors.push(collector);
  return collector;
}

async function pairHost(name: string): Promise<Host> {
  const { device, token } = await send<{ device: { id: string }; token: string }>(
    "POST",
    "/admin/devices",
    { name, kind: "collector", scopes: ["read", "write:*", "admin"] },
  );
  const host = { name, deviceId: device.id, token, machine: new Machine() };
  const paired = { ...host, collector: startCollector(host) };
  await online(paired);
  return paired;
}

const online = (host: Host) =>
  vi.waitFor(() => expect(host.collector.ws.isAuthenticated()).toBe(true), WAIT);

/** The machine starts its collector again after {@link Collector.kill}. */
async function restartCollector(host: Host, mode: Mode): Promise<void> {
  host.machine.release();
  host.collector = startCollector(host);
  await online(host);
  await registered(host, mode);
}

const registered = (host: Host, mode: Mode) =>
  vi.waitFor(() => expect(host.collector.engine.getSourcesById(idOf(mode))).toHaveLength(1), WAIT);

const idOf = (mode: Mode) => `${typeOf(mode)}:shelf`;
const adminPath = (mode: Mode) => `/admin/sources/${encodeURIComponent(idOf(mode))}`;

/** Room for something to happen that must not. A slow machine only makes the check that follows weaker. */
const aMoment = () =>
  // stability-ok: nothing signals that an event stayed away, and no assertion needs this to be long enough
  new Promise<void>((resolve) => setTimeout(resolve, 500));

const read = <T>(file: string, run: (db: Database.Database) => T): T => {
  const db = new Database(file, { readonly: true });
  try {
    return run(db);
  } finally {
    db.close();
  }
};
const documents = (mode: Mode) =>
  read(harness.getDbPath(), (db) =>
    db
      .prepare<[string], { id: string; external_id: string; content_hash: string }>(
        "SELECT id, external_id, content_hash FROM documents WHERE source_id = ? ORDER BY external_id",
      )
      .all(idOf(mode)),
  );
/** How many of the source's documents have a copy. */
const copies = (mode: Mode): number =>
  read(join(harness.gatewayConfigDir, GATEWAY_PREVIEW_STORE_FILE), (db) => {
    const has = db.prepare<[string], unknown>(
      "SELECT 1 FROM document_previews WHERE document_id = ?",
    );
    return documents(mode).filter(({ id }) => has.get(id) !== undefined).length;
  });
/** Where the ordinary syncs of each stream are. */
const positions = (mode: Mode) =>
  read(harness.getDbPath(), (db) =>
    db
      .prepare<[string], { device_id: string; cursor: string }>(
        "SELECT device_id, cursor FROM sync_state WHERE source_id = ? ORDER BY device_id",
      )
      .all(idOf(mode)),
  );
const pass = async (mode: Mode) =>
  (
    await harness.json<{ items: Array<{ id: string; contentPasses?: ContentPassStatus[] }> }>(
      "/admin/sources",
    )
  ).items
    .find(({ id }) => id === idOf(mode))
    ?.contentPasses?.find(({ content }) => content === "pictures");
const reaches = (mode: Mode, expected: Partial<ContentPassStatus>) =>
  vi.waitFor(async () => expect(await pass(mode)).toMatchObject(expected), WAIT);
const idle = (host: Host, mode: Mode) =>
  vi.waitFor(
    () =>
      expect(
        host.collector.engine.getStatuses().find(({ sourceId }) => sourceId === idOf(mode)),
      ).toMatchObject({ state: "idle" }),
    WAIT,
  );
const ask = (mode: Mode) =>
  send("POST", `${adminPath(mode)}/resync`, { mode: "in-place", content: "pictures" });
const syncNow = (mode: Mode) => send("POST", `${adminPath(mode)}/sync`, {});
const stop = (mode: Mode) =>
  send<{ cancelled: boolean }>("POST", `${adminPath(mode)}/content-passes/pictures/cancel`, {});
const deleteCopies = async (host: Host, mode: Mode): Promise<number> => {
  const response = await fetch(
    `${harness.gatewayUrl}/documents/previews?sourceId=${encodeURIComponent(idOf(mode))}`,
    { method: "DELETE", headers: { Authorization: `Bearer ${host.token}` } },
  );
  return ((await response.json()) as { deleted: number }).deleted;
};
const range = (from: number) => Array.from({ length: PHOTOS - from }, (_, i) => from + i);

async function add(mode: Mode): Promise<void> {
  await send("POST", "/admin/sources/add", {
    deviceId: alpha.deviceId,
    descriptorId: typeOf(mode),
    accountIds: ["shelf"],
    params: {},
  });
  await registered(alpha, mode);
  await vi.waitFor(() => expect(documents(mode)).toHaveLength(PHOTOS), WAIT);
  await idle(alpha, mode);
}

/** Ask for the pass and wait until it is held at `photo`. */
async function runTo(host: Host, mode: Mode, photo: number): Promise<void> {
  host.machine.forget();
  host.machine.hold(photo);
  await ask(mode);
  await host.machine.untilHeld();
  await reaches(mode, { state: "running", seen: photo });
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "omnesis-older-interrupted-e2e-"));
  harness = new MultiCollectorHarness({
    labFeatures: ["imageUnderstanding"],
    gatewayConfig: { multiDevice: { leaseTtl: `${LEASE_TTL_MS}ms` } },
  });
  await harness.start();
  alpha = await pairHost("alpha");
  beta = await pairHost("beta");
}, gatewayBootBudgetMs() + 60_000);

afterAll(async () => {
  for (const host of [alpha, beta]) host?.machine.release();
  for (const { engine, ws } of collectors) {
    ws.disconnect();
    await engine.stopSyncLoopAndDrain();
  }
  await harness?.destroy();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}, 60_000);

describe("fetching older pictures, interrupted", () => {
  const mode = "exclusive";

  beforeAll(() => add(mode), 60_000);

  test("a gateway killed part way goes on from the photo it was at", async () => {
    const before = { documents: documents(mode), positions: positions(mode) };
    await runTo(alpha, mode, 3);
    await harness.restartGateway({
      signal: "SIGKILL",
      whileStopped: async () => alpha.machine.release(),
    });
    await online(alpha);
    alpha.machine.pages = [];
    await syncNow(mode);
    await reaches(mode, { state: "done", seen: PHOTOS, added: PHOTOS, failed: 0 });
    expect(alpha.machine.pages[0]).toBeGreaterThanOrEqual(3);
    expect(copies(mode)).toBe(PHOTOS);
    expect({ documents: documents(mode), positions: positions(mode) }).toEqual(before);
  });

  test("copies deleted part way make it offered again, and asking brings every one back", async () => {
    await deleteCopies(alpha, mode);
    await reaches(mode, { state: "offered" });
    await runTo(alpha, mode, 4);
    expect(copies(mode)).toBe(4);
    expect(await deleteCopies(alpha, mode)).toBe(4);
    await reaches(mode, { state: "offered", seen: 0, added: 0 });
    alpha.machine.release();
    await idle(alpha, mode);
    expect(await pass(mode)).toMatchObject({ state: "offered", seen: 0, added: 0 });

    alpha.machine.forget();
    await ask(mode);
    await reaches(mode, { state: "done", seen: PHOTOS, failed: 0 });
    expect(alpha.machine.pages).toEqual(range(0));
    expect(copies(mode)).toBe(PHOTOS);
  });

  test("a collector killed part way goes on where it was once it is back", async () => {
    await deleteCopies(alpha, mode);
    await runTo(alpha, mode, 5);
    alpha.collector.kill();
    alpha.machine.pages = [];
    await restartCollector(alpha, mode);
    await syncNow(mode);
    await reaches(mode, { state: "done", seen: PHOTOS, added: PHOTOS, failed: 0 });
    expect(alpha.machine.pages).toEqual(range(5));
    expect(copies(mode)).toBe(PHOTOS);
  });

  test("stopped and asked for again, it starts over once and counts only what it adds", async () => {
    await deleteCopies(alpha, mode);
    await runTo(alpha, mode, 3);
    expect(await stop(mode)).toMatchObject({ cancelled: true });
    expect(await pass(mode)).toMatchObject({ state: "offered", seen: 0, added: 0 });
    // Twice at once, while the page of the stopped one is still being read.
    await Promise.all([ask(mode), ask(mode)]);
    alpha.machine.pages = [];
    alpha.machine.release();
    await reaches(mode, { state: "done", seen: PHOTOS, failed: 0 });
    expect(alpha.machine.pages).toEqual(range(0));
    expect((await pass(mode))!.added).toBeGreaterThanOrEqual(PHOTOS - 4);
    expect((await pass(mode))!.added).toBeLessThanOrEqual(PHOTOS - 3);
    expect(copies(mode)).toBe(PHOTOS);
    await idle(alpha, mode);
  });

  test("paused part way, it goes on once the source is resumed", async () => {
    await deleteCopies(alpha, mode);
    await runTo(alpha, mode, 2);
    await send("PATCH", adminPath(mode), { enabled: false });
    alpha.machine.release();
    await aMoment();
    expect(copies(mode)).toBeLessThanOrEqual(3);
    await send("PATCH", adminPath(mode), { enabled: true });
    await registered(alpha, mode);
    await syncNow(mode);
    await reaches(mode, { state: "done", seen: PHOTOS, added: PHOTOS, failed: 0 });
    expect(copies(mode)).toBe(PHOTOS);
    expect(documents(mode)).toHaveLength(PHOTOS);
  });

  test("a resync from scratch part way leaves nothing of it running", async () => {
    await deleteCopies(alpha, mode);
    await runTo(alpha, mode, 2);
    const old = documents(mode).map(({ id }) => id);
    await send("POST", `${adminPath(mode)}/resync`, { mode: "from-scratch" });
    alpha.machine.release();
    await vi.waitFor(() => {
      const now = documents(mode).map(({ id }) => id);
      expect(now).toHaveLength(PHOTOS);
      expect(now.some((id) => old.includes(id))).toBe(false);
    }, WAIT);
    await idle(alpha, mode);
    expect(["waiting", "running"]).not.toContain((await pass(mode))?.state);
    // It can still be asked for, and brings every copy.
    await ask(mode);
    await reaches(mode, { state: "done", seen: PHOTOS, failed: 0 });
    expect(copies(mode)).toBe(PHOTOS);
  });

  test("a source removed part way leaves nothing behind", async () => {
    await deleteCopies(alpha, mode);
    await runTo(alpha, mode, 2);
    await harness.json(adminPath(mode), { method: "DELETE" });
    alpha.machine.release();
    await vi.waitFor(() => expect(documents(mode)).toEqual([]), WAIT);
    await aMoment();
    expect(documents(mode)).toEqual([]);
    const left = read(harness.getDbPath(), (db) =>
      db
        .prepare("SELECT COUNT(*) FROM source_content_passes WHERE source_id = ?")
        .pluck()
        .get(idOf(mode)),
    );
    expect(left).toBe(0);
  });
});

describe.each(["replicated", "handoff"] as const)("shared by two machines: %s", (mode) => {
  beforeAll(async () => {
    await add(mode);
    await send("POST", `${adminPath(mode)}/members`, {
      deviceId: beta.deviceId,
      memberConfig: { params: {} },
    });
    await registered(beta, mode);
    if (mode === "replicated") {
      await vi.waitFor(() => expect(positions(mode).length).toBeGreaterThanOrEqual(2), WAIT);
      await idle(beta, mode);
    }
    // Whoever has the lease lets it lapse.
    await new Promise((resolve) => setTimeout(resolve, 2 * LEASE_TTL_MS + 200));
  }, 90_000);

  test("one of them reads, and the other takes over when it is gone", async () => {
    const before = { documents: documents(mode), positions: positions(mode) };
    for (const { machine } of [alpha, beta]) {
      machine.forget();
      machine.hold(3);
    }
    await ask(mode);
    const reader = await vi.waitFor(() => {
      const reading = [alpha, beta].filter(({ machine }) => machine.pages.includes(3));
      expect(reading).toHaveLength(1);
      return reading[0]!;
    }, WAIT);
    const other = reader === alpha ? beta : alpha;
    await reaches(mode, { state: "running", seen: 3, added: 3 });
    // The other one syncs meanwhile and leaves the pass alone.
    await syncNow(mode);
    await aMoment();
    expect(other.machine.pages).toEqual([]);

    reader.collector.kill();
    other.machine.release();
    await vi.waitFor(async () => {
      await syncNow(mode);
      expect(other.machine.pages.length).toBeGreaterThan(0);
    }, WAIT);
    await reaches(mode, { state: "done", seen: PHOTOS, added: PHOTOS, failed: 0 });
    // A replica's position is its own machine's, a handoff source's is shared.
    expect(other.machine.pages).toEqual(range(mode === "replicated" ? 0 : 3));
    expect(copies(mode)).toBe(PHOTOS);

    // Back again, the first finds nothing left to do.
    await restartCollector(reader, mode);
    reader.machine.forget();
    await syncNow(mode);
    await aMoment();
    expect(reader.machine.pages).toEqual([]);
    expect(reader.machine.syncs).not.toContain("all");
    expect(other.machine.syncs).not.toContain("all");
    expect(await pass(mode)).toMatchObject({ state: "done", seen: PHOTOS, added: PHOTOS });
    expect({ documents: documents(mode), positions: positions(mode) }).toEqual(before);
  });
});
