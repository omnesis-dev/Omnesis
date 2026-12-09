// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A source's settings when several devices host it: a real gateway and two
 * real collectors, each with its own source manager, sync engine and command
 * channel, hosting two real local sources that declare how they are shared —
 * Things, replicated (each machine reads its own copy of the same task list
 * from its own database file), and local-files, partitioned (each machine
 * indexes its own folders into a stream of its own).
 *
 * A shared setting reaches every member and each reschedules or reads with
 * it; a device's own setting needs that device named, is checked on that
 * device alone, and changes that device's copy and what it reads while its
 * sibling keeps its instance, its configuration and its cursor. A resync
 * asked for with a shared change reads the source again on every member and
 * keeps every record; one asked for with a device's own change reads only
 * that device. For the partitioned source the other device's stream is never
 * touched. Two editors saving against the same revision cannot both win, and
 * both collectors end with the winner's value.
 *
 * The two collectors run in one process and so see one filesystem: "a folder
 * only one machine has" cannot be staged literally. What a device check
 * depends on is shown instead by where it runs — the command reaches the
 * named device and no other, a missing path is refused by it, and a device
 * that is not connected cannot have its own setting changed even while its
 * sibling is.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import localFilesDefinition from "@omnesis/provider-local-files";
import thingsDefinition from "@omnesis/provider-things";
import { SourceType, type DeviceCapability } from "@omnesis/types";
import { createAttachmentExtractor } from "../attachments/extract.js";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { createCommandDispatch } from "../ws-command-dispatch.js";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import type { CollectorInternalConfig } from "../internal-config.js";
import type { SourceSettingsChangeResult, SourceSettingsView } from "@omnesis/source-sdk";

const THINGS = "things";
const THINGS_ID = "things:local";
const FILES = "local-files";
const FILES_ID = "local-files:project-notes";

// Replica synchronization must not depend on an external icon CDN: the real
// provider with a transparent fixture pixel for its icon.
const thingsIcon = thingsDefinition.icon;
if (!thingsIcon) throw new Error("the Things fixture needs the provider's icon");
const thingsFixtureDefinition = {
  ...thingsDefinition,
  icon: {
    ...thingsIcon,
    url: undefined,
    imageDataUri:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=",
  },
};
const DEFINITIONS = [thingsFixtureDefinition, localFilesDefinition];
const DESCRIPTORS = DEFINITIONS.flatMap((definition) => extractDescriptors(definition));

interface ReplicaTask {
  uuid: string;
  title: string;
  modified: number;
}

/** A Things database holding these tasks, as one Mac's copy of the task list. */
function createThingsReplica(path: string, tasks: readonly ReplicaTask[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(`
    CREATE TABLE TMTask (
      uuid TEXT PRIMARY KEY, title TEXT, notes TEXT, type INTEGER DEFAULT 0,
      status INTEGER DEFAULT 0, trashed INTEGER DEFAULT 0, creationDate REAL,
      userModificationDate REAL, startDate INTEGER, deadline INTEGER, stopDate REAL,
      start INTEGER DEFAULT 1, project TEXT, area TEXT, heading TEXT
    );
    CREATE TABLE TMChecklistItem (
      uuid TEXT PRIMARY KEY, title TEXT, status INTEGER DEFAULT 0, task TEXT, "index" INTEGER
    );
    CREATE TABLE TMArea (uuid TEXT PRIMARY KEY, title TEXT);
  `);
  const insert = db.prepare(`
    INSERT INTO TMTask
      (uuid, title, notes, type, status, trashed, creationDate, userModificationDate,
       startDate, deadline, stopDate, start, project, area, heading)
    VALUES (?, ?, '', 0, 0, 0, 790000000, ?, NULL, NULL, NULL, 1, NULL, NULL, NULL)
  `);
  for (const task of tasks) insert.run(task.uuid, task.title, task.modified);
  db.close();
}

function writeNote(root: string, rel: string, text: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly body: { code?: string; error?: string },
  ) {
    super(`HTTP ${status}: ${JSON.stringify(body)}`);
  }
}

interface ReceivedCommand {
  type: string;
  payload: Record<string, unknown>;
}

interface RealCollector {
  name: string;
  deviceId: string;
  token: string;
  gateway: HttpGatewayClient;
  engine: SyncEngine;
  manager: SourceManager;
  ws: GatewayWsClient;
  /** Every command the gateway sent this collector, in order. */
  received: ReceivedCommand[];
}

describe("a source's settings when several real collectors host it", () => {
  let harness: MultiCollectorHarness;
  let scratch: string;
  let alpha: RealCollector;
  let beta: RealCollector;

  const capabilities = (name: string): DeviceCapability => ({
    hostname: `${name}.example.com`,
    platform: "linux",
    hostableSourceTypes: [SourceType(THINGS), SourceType(FILES)],
    syncLease: true,
    sourceSettings: true,
    multiDeviceModes: { [THINGS]: "replicated", [FILES]: "partitioned" },
    replicaVersionPolicies: { [THINGS]: "source-updated-at" },
    memberScopedParams: Object.fromEntries(
      DESCRIPTORS.map((d) => [d.id, d.memberScopedParamNames ?? []]),
    ),
  });

  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${harness.gatewayUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${harness.bootstrapToken}`,
        "content-type": "application/json",
      },
    });
    const body = (await res.json().catch(() => ({}))) as T & { code?: string; error?: string };
    if (!res.ok) throw new GatewayError(res.status, body);
    return body;
  };
  const refusal = async (promise: Promise<unknown>): Promise<GatewayError> => {
    try {
      await promise;
    } catch (err) {
      if (err instanceof GatewayError) return err;
      throw err;
    }
    throw new Error("expected the gateway to refuse");
  };
  const settingsPath = (sourceId: string) =>
    `/admin/sources/${encodeURIComponent(sourceId)}/settings`;
  const view = (sourceId: string) => call<SourceSettingsView>(settingsPath(sourceId));
  const change = (sourceId: string, body: Record<string, unknown>) =>
    call<SourceSettingsChangeResult>(settingsPath(sourceId), {
      method: "PATCH",
      body: JSON.stringify(body),
    });

  const readDb = <T>(read: (db: Database.Database) => T): T => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  };
  /** Every document of a source: its record id, the stream it is in, and its title. */
  const documents = (sourceId: string) =>
    readDb((db) =>
      db
        .prepare<[string], { id: string; stream_id: string; title: string }>(
          "SELECT id, stream_id, title FROM documents WHERE source_id = ? ORDER BY stream_id, title",
        )
        .all(sourceId),
    );
  const titlesIn = (sourceId: string, streamId: string): string[] =>
    documents(sourceId)
      .filter((doc) => doc.stream_id === streamId)
      .map((doc) => doc.title)
      .sort();
  const stamp = (sourceId: string, deviceId: string): string | null =>
    readDb(
      (db) =>
        db
          .prepare<[string, string], { last_synced_at: string | null }>(
            "SELECT last_synced_at FROM sync_state WHERE source_id = ? AND device_id = ?",
          )
          .get(sourceId, deviceId)?.last_synced_at ?? null,
    );

  const status = (collector: RealCollector, sourceId: string) =>
    collector.engine.getStatuses().find((s) => s.sourceId === sourceId);
  const instanceOf = (collector: RealCollector, sourceId: string) =>
    collector.engine.getSourcesById(sourceId)[0]?.instance;
  const memberParams = (collector: RealCollector, sourceId: string) =>
    collector.manager.getConfig().sources?.[sourceId]?.params;
  /** Wait for a sync of this member that committed after `before`, and for it to finish. */
  const waitForSync = async (
    collector: RealCollector,
    sourceId: string,
    before: string | null,
  ): Promise<void> => {
    await waitForCondition(
      () =>
        Promise.resolve(
          stamp(sourceId, collector.deviceId) !== null &&
            stamp(sourceId, collector.deviceId) !== before &&
            status(collector, sourceId)?.state === "idle",
        ),
      30_000,
      `${collector.name} committed a sync of ${sourceId}`,
    );
    expect(status(collector, sourceId)?.lastError).toBeUndefined();
  };
  const sync = async (collector: RealCollector, sourceId: string): Promise<void> => {
    await waitForCondition(
      () => Promise.resolve(status(collector, sourceId)?.state === "idle"),
      30_000,
      `${collector.name} is idle on ${sourceId}`,
    );
    const before = stamp(sourceId, collector.deviceId);
    expect(collector.engine.triggerSync(sourceId).error).toBeUndefined();
    await waitForSync(collector, sourceId, before);
  };
  const runAbsenceSweep = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    // The periodic alternates the document and analytics planes; two runs
    // are one whole cycle whichever it visited last.
    for (let phase = 0; phase < 2; phase++) {
      await call("/admin/background/run/absence.sweep", { method: "POST" });
    }
  };
  /** The commands of a type a collector received for a source since a mark in its log. */
  const receivedSince = (
    collector: RealCollector,
    mark: number,
    type: string,
    sourceId: string,
  ): ReceivedCommand[] =>
    collector.received
      .slice(mark)
      .filter(
        (command) =>
          command.type === type &&
          (command.payload.sourceId === sourceId ||
            command.payload.descriptorId === sourceId.split(":")[0]),
      );
  const restartsSince = (collector: RealCollector, mark: number, sourceId: string) =>
    receivedSince(collector, mark, "source.sync", sourceId).filter(
      (command) => command.payload.restart === true,
    );

  const connect = (collector: Omit<RealCollector, "ws">): GatewayWsClient => {
    const ws = new GatewayWsClient(harness.gatewayUrl, collector.token, {
      capabilities: capabilities(collector.name),
    });
    const { manager, engine, gateway } = collector;
    const sourceHandlers = createSourceWsHandlers({
      sourceManager: manager,
      gateway,
      emitEvent: (type, payload) => ws.emitEvent(type, payload),
    });
    const commands = createCommandDispatch();
    commands.register("sources.snapshot", async ({ sources }) => {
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
      collector.received.push({
        type: command.type,
        payload: (command.payload ?? {}) as Record<string, unknown>,
      });
      const handled = sourceHandlers.handle(command);
      if (handled !== undefined) return handled;
      const byEngine = commands.handle(command);
      if (byEngine !== undefined) return byEngine;
      throw new Error(`Unhandled collector command ${command.type}`);
    });
    ws.connect();
    return ws;
  };
  const startCollector = async (name: string): Promise<RealCollector> => {
    const paired = await call<{ device: { id: string }; token: string }>("/admin/devices", {
      method: "POST",
      body: JSON.stringify({
        name,
        kind: "collector",
        scopes: ["read", "write:*", "admin"],
        capabilities: capabilities(name),
      }),
    });
    const gateway = new HttpGatewayClient(harness.gatewayUrl, paired.token);
    const engine = new SyncEngine(gateway);
    const manager = new SourceManager(
      engine,
      gateway,
      { sources: {}, defaultSyncInterval: "999999s" } satisfies CollectorInternalConfig,
      {
        definitions: DEFINITIONS,
        descriptors: DESCRIPTORS,
        configDir: join(scratch, `${name}-config`),
        extractAttachment: createAttachmentExtractor(),
      },
    );
    const partial = {
      name,
      deviceId: paired.device.id,
      token: paired.token,
      gateway,
      engine,
      manager,
      received: [],
    };
    const collector: RealCollector = { ...partial, ws: connect(partial) };
    await waitForCondition(
      () => Promise.resolve(collector.ws.isAuthenticated()),
      10_000,
      `${name} connected`,
    );
    return collector;
  };
  const online = async (deviceId: string, expected: boolean, sourceId: string) =>
    waitForCondition(
      async () =>
        (await view(sourceId)).members.find((m) => m.deviceId === deviceId)?.online === expected,
      15_000,
      `device ${deviceId} reads as ${expected ? "online" : "offline"}`,
    );

  beforeAll(async () => {
    // Resolved once: the collectors compare canonical paths. Windows keeps its
    // temporary folder under LOCALAPPDATA, which local-files refuses as a
    // protected location, so the scratch folder lives in the home folder there.
    scratch = realpathSync(
      mkdtempSync(
        join(process.platform === "win32" ? homedir() : tmpdir(), "omnesis-settings-multi-e2e-"),
      ),
    );
    harness = new MultiCollectorHarness({
      // Synthetic mode exposes the route that runs the absence sweep on
      // demand, and the compressed policy acts on the first snapshot that
      // omits an item, so a deletion that should not happen would show
      // within the test. The sources are the real ones.
      extraGatewayEnv: { OMNESIS_SYNTHETIC: "1" },
      gatewayConfig: {
        gateway: { snapshotAbsence: { minObservations: 1, minAge: "1ms", deletionGrace: "1ms" } },
      },
    });
    await harness.start();
    alpha = await startCollector("alpha");
    beta = await startCollector("beta");
  }, 120_000);

  afterAll(async () => {
    for (const collector of [alpha, beta].filter(Boolean)) {
      collector.ws.disconnect();
      await collector.engine.stopSyncLoopAndDrain();
      for (const sourceId of [THINGS_ID, FILES_ID]) {
        for (const registered of collector.engine.getSourcesById(sourceId)) {
          await registered.instance.dispose?.();
        }
      }
    }
    await harness?.destroy();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }, 60_000);

  describe("a replicated source: Things, one database per Mac", () => {
    let alphaDb: string;
    let betaDb: string;
    let alphaSecondDb: string;
    const recordIds = () =>
      documents(THINGS_ID)
        .map((doc) => doc.id)
        .sort();

    beforeAll(async () => {
      alphaDb = join(scratch, "alpha", "Things", "main.sqlite");
      betaDb = join(scratch, "beta", "Things", "main.sqlite");
      alphaSecondDb = join(scratch, "alpha", "Things restored", "main.sqlite");
      const tasks: ReplicaTask[] = [
        { uuid: "task-heron", title: "Count the herons", modified: 790000010 },
        { uuid: "task-kiln", title: "Fire the kiln", modified: 790000010 },
      ];
      createThingsReplica(alphaDb, tasks);
      createThingsReplica(betaDb, tasks);
      // The same task list restored elsewhere on the first Mac, where one
      // task was renamed since: reading it is visible as the newer title.
      createThingsReplica(alphaSecondDb, [
        { uuid: "task-heron", title: "Count the herons at dawn", modified: 790000040 },
        tasks[1]!,
      ]);

      await call("/admin/sources/add", {
        method: "POST",
        body: JSON.stringify({
          deviceId: alpha.deviceId,
          descriptorId: THINGS,
          accountIds: ["local"],
          params: { dbPath: alphaDb },
        }),
      });
      const joined = await call<{ members: string[] }>(
        `/admin/sources/${encodeURIComponent(THINGS_ID)}/members`,
        {
          method: "POST",
          body: JSON.stringify({
            deviceId: beta.deviceId,
            memberConfig: { params: { dbPath: betaDb } },
          }),
        },
      );
      expect(joined.members.sort()).toEqual([alpha.deviceId, beta.deviceId].sort());
      for (const collector of [alpha, beta]) {
        await waitForCondition(
          () =>
            Promise.resolve(
              collector.engine.getSourcesById(THINGS_ID).length === 1 &&
                stamp(THINGS_ID, collector.deviceId) !== null &&
                status(collector, THINGS_ID)?.state === "idle",
            ),
          30_000,
          `${collector.name} registered and synced its Things replica`,
        );
      }
      expect(documents(THINGS_ID).map((doc) => doc.title)).toEqual([
        "Count the herons",
        "Fire the kiln",
      ]);
    }, 90_000);

    test("the view lists one shared value per setting and each Mac's own database", async () => {
      const current = await view(THINGS_ID);
      expect(current.providerSettings).toBe("declared");
      expect(current.fields.find((field) => field.name === "dbPath")).toMatchObject({
        scope: "member",
        owner: "source",
        hostCheck: true,
      });
      const byDevice = new Map(current.members.map((m) => [m.deviceId, m]));
      expect(byDevice.get(alpha.deviceId)).toMatchObject({
        online: true,
        values: { dbPath: { value: alphaDb, origin: "device" } },
      });
      expect(byDevice.get(beta.deviceId)).toMatchObject({
        online: true,
        values: { dbPath: { value: betaDb, origin: "device" } },
      });
    });

    test("a shared setting reaches both collectors, and each reschedules the source with it", async () => {
      const saved = await change(THINGS_ID, { set: { syncInterval: "40m" } });
      expect(saved.settings.shared.syncInterval).toEqual({ value: "40m", origin: "source" });
      for (const collector of [alpha, beta]) {
        await waitForCondition(
          () =>
            Promise.resolve(
              collector.manager.getConfig().sources?.[THINGS_ID]?.syncInterval === "40m" &&
                status(collector, THINGS_ID)?.syncIntervalMs === 40 * 60_000,
            ),
          15_000,
          `${collector.name} schedules Things every 40 minutes`,
        );
      }
      // Every member keeps its own database through a change to a shared value.
      expect(memberParams(alpha, THINGS_ID)?.dbPath).toBe(alphaDb);
      expect(memberParams(beta, THINGS_ID)?.dbPath).toBe(betaDb);
    }, 30_000);

    test("a device's own setting must name a device that hosts the source, and is changed alone", async () => {
      const missingDevice = await refusal(change(THINGS_ID, { set: { dbPath: alphaSecondDb } }));
      expect(missingDevice.status).toBe(400);
      expect(missingDevice.body.code).toBe("DEVICE_REQUIRED");

      const stranger = await harness.addCollector({
        name: "stranger",
        hostableSourceTypes: [THINGS],
      });
      const notMember = await refusal(
        change(THINGS_ID, { deviceId: stranger.deviceId, set: { dbPath: alphaSecondDb } }),
      );
      expect(notMember.status).toBe(409);
      expect(notMember.body.code).toBe("DEVICE_NOT_MEMBER");

      const sharedWithDevice = await refusal(
        change(THINGS_ID, { deviceId: alpha.deviceId, set: { syncInterval: "1h" } }),
      );
      expect(sharedWithDevice.status).toBe(400);
      expect(sharedWithDevice.body.code).toBe("DEVICE_NOT_APPLICABLE");

      const mixed = await refusal(
        change(THINGS_ID, {
          deviceId: alpha.deviceId,
          set: { dbPath: alphaSecondDb, syncInterval: "1h" },
        }),
      );
      expect(mixed.status).toBe(400);
      expect(mixed.body.code).toBe("SETTINGS_SCOPES_MIXED");

      const after = await view(THINGS_ID);
      expect(after.shared.syncInterval?.value).toBe("40m");
      expect(after.members.map((m) => m.values.dbPath?.value).sort()).toEqual(
        [alphaDb, betaDb].sort(),
      );
    }, 30_000);

    test("a device's own path is checked on that device and no other", async () => {
      const alphaMark = alpha.received.length;
      const betaMark = beta.received.length;
      const nowhere = join(scratch, "alpha", "Nowhere", "main.sqlite");
      const missing = await refusal(
        change(THINGS_ID, { deviceId: alpha.deviceId, set: { dbPath: nowhere } }),
      );
      expect(missing.status).toBe(400);
      expect(receivedSince(alpha, alphaMark, "source.validate-param", THINGS_ID)).toEqual([
        {
          type: "source.validate-param",
          payload: { descriptorId: THINGS, paramName: "dbPath", value: nowhere },
        },
      ]);
      expect(receivedSince(beta, betaMark, "source.validate-param", THINGS_ID)).toEqual([]);

      // A device that is not connected cannot check its own path, and its
      // sibling, connected, is not asked in its place.
      alpha.ws.disconnect();
      await online(alpha.deviceId, false, THINGS_ID);
      const offline = await refusal(
        change(THINGS_ID, { deviceId: alpha.deviceId, set: { dbPath: alphaSecondDb } }),
      );
      expect(offline.status).toBe(409);
      expect(offline.body.code).toBe("DEVICE_OFFLINE");
      expect(receivedSince(beta, betaMark, "source.validate-param", THINGS_ID)).toEqual([]);
      // The connected sibling's own path is checked on it, and accepted.
      const accepted = await change(THINGS_ID, {
        deviceId: beta.deviceId,
        set: { dbPath: betaDb },
      });
      expect(
        accepted.settings.members.find((m) => m.deviceId === beta.deviceId)?.values.dbPath,
      ).toEqual({ value: betaDb, origin: "device" });
      expect(receivedSince(beta, betaMark, "source.validate-param", THINGS_ID)).toEqual([
        {
          type: "source.validate-param",
          payload: { descriptorId: THINGS, paramName: "dbPath", value: betaDb },
        },
      ]);
      alpha.ws = connect(alpha);
      await online(alpha.deviceId, true, THINGS_ID);
      await waitForCondition(
        () => Promise.resolve(status(alpha, THINGS_ID)?.state === "idle"),
        30_000,
        "alpha is idle after reconnecting",
      );

      const views = await view(THINGS_ID);
      expect(views.members.find((m) => m.deviceId === alpha.deviceId)?.values.dbPath?.value).toBe(
        alphaDb,
      );
    }, 60_000);

    test("a device's own database changed for one Mac changes what that Mac reads, and nothing on the other", async () => {
      const betaInstance = instanceOf(beta, THINGS_ID);
      const alphaInstance = instanceOf(alpha, THINGS_ID);
      const betaStamp = stamp(THINGS_ID, beta.deviceId);
      const alphaStamp = stamp(THINGS_ID, alpha.deviceId);
      const betaMark = beta.received.length;
      const ids = recordIds();

      const moved = await change(THINGS_ID, {
        deviceId: alpha.deviceId,
        set: { dbPath: alphaSecondDb },
      });
      expect(moved.resyncStarted).toBe(false);
      const byDevice = new Map(moved.settings.members.map((m) => [m.deviceId, m.values]));
      expect(byDevice.get(alpha.deviceId)?.dbPath).toEqual({
        value: alphaSecondDb,
        origin: "device",
      });
      expect(byDevice.get(beta.deviceId)?.dbPath).toEqual({ value: betaDb, origin: "device" });

      await waitForCondition(
        () =>
          Promise.resolve(
            memberParams(alpha, THINGS_ID)?.dbPath === alphaSecondDb &&
              instanceOf(alpha, THINGS_ID) !== undefined &&
              instanceOf(alpha, THINGS_ID) !== alphaInstance,
          ),
        15_000,
        "alpha takes Things up again with its new database",
      );
      expect(instanceOf(alpha, THINGS_ID)?.watchPaths).toContain(alphaSecondDb);
      await waitForSync(alpha, THINGS_ID, alphaStamp);
      await waitForCondition(
        async () => {
          if (documents(THINGS_ID).some((doc) => doc.title === "Count the herons at dawn")) {
            return true;
          }
          await sync(alpha, THINGS_ID);
          return false;
        },
        30_000,
        "alpha's next sync reads the database it was moved to",
      );
      expect(recordIds()).toEqual(ids);

      // The other Mac keeps its instance, its database, its cursor, and was
      // sent no restart.
      expect(instanceOf(beta, THINGS_ID)).toBe(betaInstance);
      expect(memberParams(beta, THINGS_ID)?.dbPath).toBe(betaDb);
      expect(stamp(THINGS_ID, beta.deviceId)).toBe(betaStamp);
      expect(restartsSince(beta, betaMark, THINGS_ID)).toEqual([]);
    }, 90_000);

    test("a resync with a shared change reads again on every member and keeps every record", async () => {
      const ids = recordIds();
      const marks = { alpha: alpha.received.length, beta: beta.received.length };
      const stamps = {
        alpha: stamp(THINGS_ID, alpha.deviceId),
        beta: stamp(THINGS_ID, beta.deviceId),
      };

      const saved = await change(THINGS_ID, { set: { maxAge: "50y" }, resync: true });
      expect(saved.resyncStarted).toBe(true);
      expect(saved.resyncSuggested).toEqual([]);
      expect(restartsSince(alpha, marks.alpha, THINGS_ID)).toHaveLength(1);
      expect(restartsSince(beta, marks.beta, THINGS_ID)).toHaveLength(1);
      await waitForSync(alpha, THINGS_ID, stamps.alpha);
      await waitForSync(beta, THINGS_ID, stamps.beta);
      for (const collector of [alpha, beta]) {
        expect(collector.manager.getConfig().sources?.[THINGS_ID]?.maxAge).toBe("50y");
      }

      await runAbsenceSweep();
      expect(recordIds()).toEqual(ids);
      expect(documents(THINGS_ID).map((doc) => doc.title)).toEqual([
        "Count the herons at dawn",
        "Fire the kiln",
      ]);
    }, 90_000);

    test("a resync with one device's own change reads again on that device alone", async () => {
      const ids = recordIds();
      const marks = { alpha: alpha.received.length, beta: beta.received.length };
      const betaStamp = stamp(THINGS_ID, beta.deviceId);
      const alphaStamp = stamp(THINGS_ID, alpha.deviceId);

      const saved = await change(THINGS_ID, {
        deviceId: alpha.deviceId,
        set: { dbPath: alphaDb },
        resync: true,
      });
      expect(saved.resyncStarted).toBe(true);
      expect(restartsSince(alpha, marks.alpha, THINGS_ID)).toHaveLength(1);
      expect(restartsSince(beta, marks.beta, THINGS_ID)).toEqual([]);
      await waitForSync(alpha, THINGS_ID, alphaStamp);
      expect(memberParams(alpha, THINGS_ID)?.dbPath).toBe(alphaDb);
      expect(stamp(THINGS_ID, beta.deviceId)).toBe(betaStamp);

      await runAbsenceSweep();
      expect(recordIds()).toEqual(ids);
    }, 60_000);

    test("two edits saved against the same revision: one wins, the other is told the settings changed", async () => {
      const { revision } = await view(THINGS_ID);
      const results = await Promise.allSettled([
        change(THINGS_ID, { revision, set: { syncInterval: "20m" } }),
        change(THINGS_ID, { revision, set: { syncInterval: "25m" } }),
      ]);
      const won = results.filter(
        (r): r is PromiseFulfilledResult<SourceSettingsChangeResult> => r.status === "fulfilled",
      );
      const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(lost[0]!.reason).toBeInstanceOf(GatewayError);
      expect((lost[0]!.reason as GatewayError).status).toBe(409);
      expect((lost[0]!.reason as GatewayError).body.code).toBe("SETTINGS_CHANGED");

      const winner = won[0]!.value.settings.shared.syncInterval?.value as string;
      expect(["20m", "25m"]).toContain(winner);
      expect((await view(THINGS_ID)).shared.syncInterval?.value).toBe(winner);
      const minutes = Number(winner.replace("m", ""));
      for (const collector of [alpha, beta]) {
        await waitForCondition(
          () =>
            Promise.resolve(
              collector.manager.getConfig().sources?.[THINGS_ID]?.syncInterval === winner &&
                status(collector, THINGS_ID)?.syncIntervalMs === minutes * 60_000,
            ),
          15_000,
          `${collector.name} ends with the winning interval`,
        );
      }

      // The same holds for two devices' own settings: the revision covers
      // every member's copy, so the second edit is refused too.
      const next = await view(THINGS_ID);
      const memberRace = await Promise.allSettled([
        change(THINGS_ID, {
          revision: next.revision,
          deviceId: alpha.deviceId,
          set: { dbPath: alphaSecondDb },
        }),
        change(THINGS_ID, {
          revision: next.revision,
          deviceId: beta.deviceId,
          set: { dbPath: alphaSecondDb },
        }),
      ]);
      expect(memberRace.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const memberLoss = memberRace.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect((memberLoss.reason as GatewayError).body.code).toBe("SETTINGS_CHANGED");
      const changed = (await view(THINGS_ID)).members.filter(
        (m) => m.values.dbPath?.value === alphaSecondDb,
      );
      expect(changed).toHaveLength(1);
      const [winnerCollector, otherCollector] =
        changed[0]!.deviceId === alpha.deviceId ? [alpha, beta] : [beta, alpha];
      await waitForCondition(
        () => Promise.resolve(memberParams(winnerCollector, THINGS_ID)?.dbPath === alphaSecondDb),
        15_000,
        "the winning device's collector reads the winning database",
      );
      expect(memberParams(otherCollector, THINGS_ID)?.dbPath).not.toBe(alphaSecondDb);
    }, 60_000);
  });

  describe("a partitioned source: local-files, one stream per machine", () => {
    let alphaRoot: string;
    let alphaMoved: string;
    let betaRoot: string;
    const streamIds = (streamId: string) =>
      documents(FILES_ID)
        .filter((doc) => doc.stream_id === streamId)
        .map((doc) => doc.id)
        .sort();

    beforeAll(async () => {
      alphaRoot = join(scratch, "alpha", "Notes");
      alphaMoved = join(scratch, "alpha", "Notes archive");
      betaRoot = join(scratch, "beta", "Notes");
      writeNote(alphaRoot, "harbour.md", "Harbour survey plan. Fictional test content.");
      writeNote(alphaRoot, "drafts/lantern.md", "Lantern draft. Fictional test content.");
      writeNote(alphaMoved, "orchard.md", "Orchard pruning schedule. Fictional test content.");
      writeNote(betaRoot, "glacier.md", "Glacier field log. Fictional test content.");
      writeNote(betaRoot, "drafts/meadow.md", "Meadow draft. Fictional test content.");

      await call("/admin/sources/add", {
        method: "POST",
        body: JSON.stringify({
          deviceId: alpha.deviceId,
          descriptorId: FILES,
          accountIds: ["project-notes"],
          params: { roots: alphaRoot },
        }),
      });
      await call(`/admin/sources/${encodeURIComponent(FILES_ID)}/members`, {
        method: "POST",
        body: JSON.stringify({
          deviceId: beta.deviceId,
          memberConfig: { params: { roots: betaRoot } },
        }),
      });
      await waitForCondition(
        () =>
          Promise.resolve(
            titlesIn(FILES_ID, alpha.deviceId).length === 2 &&
              titlesIn(FILES_ID, beta.deviceId).length === 2 &&
              [alpha, beta].every((c) => status(c, FILES_ID)?.state === "idle"),
          ),
        60_000,
        "both machines indexed their own folders into their own streams",
      );
      expect(titlesIn(FILES_ID, alpha.deviceId)).toEqual(["harbour.md", "lantern.md"]);
      expect(titlesIn(FILES_ID, beta.deviceId)).toEqual(["glacier.md", "meadow.md"]);
    }, 90_000);

    test("a shared setting reaches every machine, and a resync with it keeps both streams", async () => {
      const saved = await change(FILES_ID, { set: { syncInterval: "50m" } });
      expect(saved.settings.shared.syncInterval).toEqual({ value: "50m", origin: "source" });
      for (const collector of [alpha, beta]) {
        await waitForCondition(
          () =>
            Promise.resolve(
              collector.manager.getConfig().sources?.[FILES_ID]?.syncInterval === "50m" &&
                status(collector, FILES_ID)?.syncIntervalMs === 50 * 60_000,
            ),
          15_000,
          `${collector.name} schedules local-files every 50 minutes`,
        );
      }

      const before = { alpha: streamIds(alpha.deviceId), beta: streamIds(beta.deviceId) };
      const marks = { alpha: alpha.received.length, beta: beta.received.length };
      const stamps = {
        alpha: stamp(FILES_ID, alpha.deviceId),
        beta: stamp(FILES_ID, beta.deviceId),
      };
      const resynced = await change(FILES_ID, { set: { maxAge: "50y" }, resync: true });
      expect(resynced.resyncStarted).toBe(true);
      expect(restartsSince(alpha, marks.alpha, FILES_ID)).toHaveLength(1);
      expect(restartsSince(beta, marks.beta, FILES_ID)).toHaveLength(1);
      await waitForSync(alpha, FILES_ID, stamps.alpha);
      await waitForSync(beta, FILES_ID, stamps.beta);
      await runAbsenceSweep();
      expect(streamIds(alpha.deviceId)).toEqual(before.alpha);
      expect(streamIds(beta.deviceId)).toEqual(before.beta);
    }, 90_000);

    test("one machine's own exclusion changes that machine's stream and leaves the other's alone", async () => {
      const betaIds = streamIds(beta.deviceId);
      const betaInstance = instanceOf(beta, FILES_ID);
      const betaStamp = stamp(FILES_ID, beta.deviceId);
      const alphaStamp = stamp(FILES_ID, alpha.deviceId);

      const missingDevice = await refusal(change(FILES_ID, { set: { exclude: ["drafts/**"] } }));
      expect(missingDevice.body.code).toBe("DEVICE_REQUIRED");

      const saved = await change(FILES_ID, {
        deviceId: alpha.deviceId,
        set: { exclude: ["drafts/**"] },
      });
      expect(saved.resyncStarted).toBe(false);
      await waitForCondition(
        () => Promise.resolve(instanceOf(alpha, FILES_ID) !== undefined),
        15_000,
        "alpha hosts local-files",
      );
      await waitForSync(alpha, FILES_ID, alphaStamp);
      await waitForCondition(
        async () => {
          await runAbsenceSweep();
          if (!titlesIn(FILES_ID, alpha.deviceId).includes("lantern.md")) return true;
          await sync(alpha, FILES_ID);
          return false;
        },
        60_000,
        "alpha's stream drops the draft it now excludes",
      );
      expect(titlesIn(FILES_ID, alpha.deviceId)).toEqual(["harbour.md"]);

      // The other machine's draft, under the same relative folder, stays.
      expect(titlesIn(FILES_ID, beta.deviceId)).toEqual(["glacier.md", "meadow.md"]);
      expect(streamIds(beta.deviceId)).toEqual(betaIds);
      expect(instanceOf(beta, FILES_ID)).toBe(betaInstance);
      expect(memberParams(beta, FILES_ID)?.exclude).toBeUndefined();
      expect(stamp(FILES_ID, beta.deviceId)).toBe(betaStamp);
    }, 90_000);

    test("one machine's own folder, changed with a resync, re-reads that machine's stream alone", async () => {
      const betaIds = streamIds(beta.deviceId);
      const betaStamp = stamp(FILES_ID, beta.deviceId);
      const alphaStamp = stamp(FILES_ID, alpha.deviceId);
      const marks = { alpha: alpha.received.length, beta: beta.received.length };

      const nowhere = await refusal(
        change(FILES_ID, {
          deviceId: alpha.deviceId,
          set: { roots: [join(scratch, "alpha", "Nowhere")] },
        }),
      );
      expect(nowhere.status).toBe(400);
      expect(receivedSince(alpha, marks.alpha, "source.validate-param", FILES_ID)).toHaveLength(1);
      expect(receivedSince(beta, marks.beta, "source.validate-param", FILES_ID)).toEqual([]);

      const saved = await change(FILES_ID, {
        deviceId: alpha.deviceId,
        set: { roots: [alphaMoved] },
        resync: true,
      });
      expect(saved.resyncStarted).toBe(true);
      expect(restartsSince(alpha, marks.alpha, FILES_ID)).toHaveLength(1);
      expect(restartsSince(beta, marks.beta, FILES_ID)).toEqual([]);
      await waitForSync(alpha, FILES_ID, alphaStamp);
      await waitForCondition(
        async () => {
          await runAbsenceSweep();
          if (
            JSON.stringify(titlesIn(FILES_ID, alpha.deviceId)) === JSON.stringify(["orchard.md"])
          ) {
            return true;
          }
          await sync(alpha, FILES_ID);
          return false;
        },
        60_000,
        "alpha's stream holds the folder it was moved to, and only that",
      );

      expect(titlesIn(FILES_ID, beta.deviceId)).toEqual(["glacier.md", "meadow.md"]);
      expect(streamIds(beta.deviceId)).toEqual(betaIds);
      expect(stamp(FILES_ID, beta.deviceId)).toBe(betaStamp);
      expect(memberParams(beta, FILES_ID)?.roots).toBe(betaRoot);
    }, 90_000);
  });
});
