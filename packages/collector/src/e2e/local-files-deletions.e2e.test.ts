// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Files deleted from a folder the local-files source indexes, end to end: a real gateway with its
 * default day-long wait for inferred deletions, a real collector (source
 * manager, sync engine, command channel) and a folder on disk. The collector's
 * clock is moved forward instead of waiting out the ten minutes between scans.
 */

import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import definition from "@omnesis/provider-local-files";
import { SourceType, type SourceNotice } from "@omnesis/types";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { toSyncStatusPayload } from "../sync-status-payload.js";
import { createCommandDispatch } from "../ws-command-dispatch.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import type { CollectorInternalConfig } from "../internal-config.js";

const SOURCE_TYPE = "local-files";
/** More than the gateway marks from one snapshot, and than one page deletes. */
const OLD_FILES = 1_170;
const KEPT_FILES = 30;

const CAPABILITIES = {
  hostname: "files-host.example.com",
  platform: "linux",
  hostableSourceTypes: [SourceType(SOURCE_TYPE)],
  multiDeviceModes: { [SOURCE_TYPE]: "partitioned" as const },
  memberScopedParams: Object.fromEntries(
    extractDescriptors(definition).map((d) => [d.id, d.memberScopedParamNames ?? []]),
  ),
};

interface Collector {
  engine: SyncEngine;
  ws: GatewayWsClient;
}

describe("files deleted from a folder the local-files source indexes", () => {
  let harness: MultiCollectorHarness;
  let scratch: string;
  let root: string;
  let collector: Collector;
  let deviceId: string;
  let deviceToken: string;
  let sourceId: string;
  let clockOffset = 0;

  const admin = <T>(path: string, init?: RequestInit) => harness.json<T>(path, init);

  /** Record id by title, as stored. */
  const records = (): Map<string, string> => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return new Map(
        db
          .prepare<[string], { id: string; title: string }>(
            "SELECT id, title FROM documents WHERE source_id = ?",
          )
          .all(sourceId)
          .map(({ id, title }) => [title, id]),
      );
    } finally {
      db.close();
    }
  };
  const lastSynced = (): string | null => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      return (
        db
          .prepare<[string], { at: string | null }>(
            "SELECT last_synced_at AS at FROM sync_state WHERE source_id = ?",
          )
          .get(sourceId)?.at ?? null
      );
    } finally {
      db.close();
    }
  };
  const found = async (query: string): Promise<string[]> => {
    const { results } = await admin<{ results?: Array<{ title: string }> }>(
      `/documents/search?q=${encodeURIComponent(query)}&sources=${encodeURIComponent(sourceId)}&limit=10`,
    );
    return (results ?? []).map(({ title }) => title);
  };
  /** What every client is given to show for this source. */
  const notices = async (): Promise<SourceNotice[]> => {
    const { items } = await admin<{
      items: Array<{
        sourceId: string;
        notices?: SourceNotice[];
        members?: Array<{ notices?: SourceNotice[] }>;
      }>;
    }>("/admin/sync/status");
    const status = items.find((item) => item.sourceId === sourceId);
    return status?.members?.flatMap((member) => member.notices ?? []) ?? status?.notices ?? [];
  };
  const status = () => collector.engine.getStatuses().find((s) => s.sourceId === sourceId);
  const sync = async (): Promise<void> => {
    await waitForCondition(
      () => Promise.resolve(status()?.state === "idle"),
      30_000,
      "the source is idle",
    );
    const before = lastSynced();
    // A sync that commits within the millisecond of the last one stores the same time.
    const started = performance.now();
    await vi.waitFor(() => expect(performance.now()).toBeGreaterThan(started + 2), { interval: 2 });
    expect(collector.engine.triggerSync(sourceId).triggered).toContain(sourceId);
    await waitForCondition(
      () => Promise.resolve(lastSynced() !== before && status()?.state === "idle"),
      60_000,
      "a sync committed",
    );
    expect(status()?.lastError).toBeUndefined();
  };
  const later = (minutes: number) => void (clockOffset += minutes * 60_000);

  const startCollector = async (): Promise<Collector> => {
    const gateway = new HttpGatewayClient(harness.gatewayUrl, deviceToken);
    const engine = new SyncEngine(gateway);
    const manager = new SourceManager(
      engine,
      gateway,
      { sources: {}, defaultSyncInterval: "999999s" } satisfies CollectorInternalConfig,
      {
        definitions: [definition],
        descriptors: extractDescriptors(definition),
        configDir: join(scratch, "collector-config"),
      },
    );
    const ws = new GatewayWsClient(harness.gatewayUrl, deviceToken, { capabilities: CAPABILITIES });
    engine.onStatusChange((change) => ws.emitEvent("sync.status", toSyncStatusPayload(change)));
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
    ws.onCommand(async (command) => {
      const handled = sourceHandlers.handle(command) ?? commands.handle(command);
      if (handled !== undefined) return handled;
      throw new Error(`Unhandled collector command ${command.type}`);
    });
    ws.connect();
    await waitForCondition(() => Promise.resolve(ws.isAuthenticated()), 10_000, "connected");
    return { engine, ws };
  };
  const stopCollector = async () => {
    collector.ws.disconnect();
    expect((await collector.engine.stopSyncLoopAndDrain()).timedOut).toBeFalsy();
  };
  const registered = async () => {
    await waitForCondition(
      () => Promise.resolve(collector.engine.getSourcesById(sourceId).length === 1),
      15_000,
      "the collector registered the source",
    );
    // The test drives each sync, so a change on disk and its sync are one step.
    collector.engine.stopSyncLoop();
  };

  beforeAll(async () => {
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + clockOffset);
    // Windows keeps its temporary folder under the protected AppData.
    scratch = realpathSync(
      mkdtempSync(join(process.platform === "win32" ? homedir() : tmpdir(), "omnesis-files-e2e-")),
    );
    root = join(scratch, "Documents");
    mkdirSync(join(root, "old"), { recursive: true });
    for (let n = 0; n < OLD_FILES; n++)
      writeFileSync(join(root, "old", `old-${n}.txt`), `Zanzibar ledger entry number ${n}`);
    for (let n = 0; n < KEPT_FILES; n++)
      writeFileSync(join(root, `kept-${n}.txt`), `Marigold almanac page ${n}`);

    harness = new MultiCollectorHarness({ labFeatures: [] });
    await harness.start();
    const paired = await admin<{ device: { id: string }; token: string }>("/admin/devices", {
      method: "POST",
      body: JSON.stringify({
        name: "files-host",
        kind: "collector",
        scopes: ["read", "write:*", "admin"],
        capabilities: CAPABILITIES,
      }),
    });
    deviceToken = paired.token;
    deviceId = paired.device.id;
    collector = await startCollector();
    sourceId = `${SOURCE_TYPE}:local`;
    await admin("/admin/sources/add", {
      method: "POST",
      body: JSON.stringify({
        deviceId,
        descriptorId: SOURCE_TYPE,
        accountIds: ["local"],
        params: { roots: root },
      }),
    });
    await registered();
    await sync();
  }, gatewayBootBudgetMs() + 180_000);

  afterAll(async () => {
    try {
      if (collector) await stopCollector();
    } finally {
      vi.restoreAllMocks();
      await harness?.destroy();
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  }, 60_000);

  test("a large clean-up leaves search at the second scan, across a collector restart", async () => {
    expect(records().size).toBe(OLD_FILES + KEPT_FILES);
    expect((await found("Zanzibar")).length).toBeGreaterThan(0);

    rmSync(join(root, "old"), { recursive: true });
    await sync();
    expect(records().size).toBe(OLD_FILES + KEPT_FILES);
    await expect.poll(notices, { timeout: 10_000 }).toEqual([
      expect.objectContaining({
        severity: "info",
        title: expect.stringMatching(new RegExp(`^${OLD_FILES} deleted files will leave search`)),
        detail: expect.stringContaining("looks twice"),
        steps: expect.arrayContaining([expect.stringMatching(/^Files: .* and \d+ more\.$/)]),
      }),
    ]);

    await stopCollector();
    collector = await startCollector();
    await registered();
    later(11);
    await sync();
    expect(records().size).toBe(KEPT_FILES);
    expect(await found("Zanzibar")).toEqual([]);
    expect((await found("Marigold")).length).toBeGreaterThan(0);
    await expect.poll(notices, { timeout: 10_000 }).toEqual([]);
  }, 120_000);

  test("a file that returns keeps its record, before or after its disk was missed", async () => {
    const before = records();
    const parked = join(scratch, "parked.txt");
    renameSync(join(root, "kept-0.txt"), parked);
    await sync();
    renameSync(parked, join(root, "kept-0.txt"));
    later(60);
    await sync();
    expect(records()).toEqual(before);

    // The whole folder, as when a drive is unmounted and leaves its mount point.
    const disk = join(scratch, "disk");
    renameSync(root, disk);
    mkdirSync(root);
    for (let hour = 0; hour < 3; hour++) {
      await sync();
      later(60);
    }
    expect(records()).toEqual(before);
    await expect.poll(notices, { timeout: 10_000 }).toEqual([
      expect.objectContaining({
        severity: "warning",
        title: expect.stringMatching(
          new RegExp(`^${KEPT_FILES} files are missing from a folder that is empty`),
        ),
        detail: expect.stringContaining("in case the disk comes back"),
        steps: expect.arrayContaining([expect.stringMatching(/^Folder: /)]),
      }),
    ]);
    rmSync(root, { recursive: true });
    renameSync(disk, root);
    await sync();
    expect(records()).toEqual(before);
    await expect.poll(notices, { timeout: 10_000 }).toEqual([]);
  }, 120_000);

  test("a file restored after its record was deleted is indexed again, unchanged times and all", async () => {
    const path = join(root, "kept-1.txt");
    const parked = join(scratch, "parked.txt");
    const time = new Date("2025-03-04T05:06:07Z");
    utimesSync(path, time, time);
    await sync();
    renameSync(path, parked);
    await sync();
    later(11);
    await sync();
    expect(records().has("kept-1.txt")).toBe(false);
    renameSync(parked, path);
    await sync();
    expect(records().has("kept-1.txt")).toBe(true);
    expect(records().size).toBe(KEPT_FILES);
  }, 120_000);
});
