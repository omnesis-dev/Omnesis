// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { sourceParamsFingerprint } from "@omnesis/core";
import { ProviderId, SourceId } from "@omnesis/types";
import {
  createDriveSource,
  createMockDrive,
} from "@omnesis/provider-google/src/testing/mock-google.js";
import {
  appendMembershipInventory,
  createMembershipInventoryTables,
  membershipInventoryContext,
} from "@omnesis/gateway/src/data/repositories/MembershipInventoryRepository.js";
import { revokeSyncAttempt } from "@omnesis/gateway/src/data/repositories/SyncStateRepository.js";
import { SourceSyncRunner } from "./source-sync-runner.js";
import { SourceRegistry } from "./source-registry.js";
import { SyncScheduler } from "./sync-scheduler.js";
import { FileWatcherManager } from "./file-watcher-manager.js";
import type {
  GatewayClient,
  PendingStructuredPage,
  PrepareStructuredPage,
  SyncCursor,
} from "@omnesis/source-sdk";
import type { RegisteredSource } from "./sync-engine-types.js";

const SOURCE = SourceId("google-drive:deadline@example.com");
const PROVIDER = ProviderId("google:deadline@example.com");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 5, 10));
});
afterEach(() => vi.useRealTimers());

test.each([
  { budget: 120_000, latency: 25_000 },
  { budget: 30_000, latency: 8_000 },
])(
  "Drive commits before a $budget ms host deadline and resumes its staged inventory",
  async ({ budget, latency }) => {
    const db = new Database(":memory:");
    const drive = createMockDrive();
    try {
      createMembershipInventoryTables(db);
      db.exec(`CREATE TABLE sources(id TEXT PRIMARY KEY,config TEXT,multi_device_mode TEXT,device_id TEXT);
      CREATE TABLE source_devices(source_id TEXT,device_id TEXT,config_override TEXT);
      CREATE TABLE source_wipe_epoch(source_id TEXT,device_id TEXT,epoch INTEGER);
      CREATE TABLE pending_source_pages(source_id TEXT,payload_json TEXT);
      CREATE TABLE fixture_cursor(cursor_json TEXT);`);
      db.prepare("INSERT INTO sources VALUES(?,NULL,'exclusive','collector')").run(SOURCE);
      db.prepare("INSERT INTO source_wipe_epoch VALUES(?,'',0)").run(SOURCE);
      db.prepare("INSERT INTO fixture_cursor VALUES(?)").run(
        JSON.stringify({ phase: "incremental", startPageToken: "content-live" }),
      );
      const epoch = () =>
        db
          .prepare("SELECT epoch FROM source_wipe_epoch WHERE source_id=?")
          .pluck()
          .get(SOURCE) as number;
      const scope = () => ({
        sourceId: SOURCE,
        providerId: PROVIDER,
        deviceId: "collector",
        writeEpoch: epoch(),
        policy: "unlimited",
        paramsFingerprint: sourceParamsFingerprint({}),
      });
      const context = () => db.transaction(() => membershipInventoryContext(db, scope()))();
      let pending: PendingStructuredPage | null = null;
      const pages: (string | undefined)[] = [];
      let normalPolls = 0;
      drive.changes.getStartPageToken.mockResolvedValue({
        data: { startPageToken: "metadata-anchor" },
      });
      drive.changes.list.mockImplementation(async ({ fields }: { fields: string }) => ({
        data: {
          changes: [],
          newStartPageToken: fields.includes("file(id,trashed)")
            ? "metadata-terminal"
            : `content-${++normalPolls}`,
        },
      }));
      drive.files.list.mockImplementation(
        async (
          { pageToken }: { pageToken?: string },
          options: { signal?: AbortSignal; timeout?: number },
        ) => {
          expect(options.timeout).toBeGreaterThanOrEqual(latency);
          expect(options.timeout).toBeLessThanOrEqual(30_000);
          if (budget < 30_001) expect(options.timeout).toBeLessThan(30_000);
          pages.push(pageToken);
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, latency);
            options.signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                reject(options.signal?.reason);
              },
              { once: true },
            );
          });
          const page = pageToken ? Number(pageToken.slice(5)) : 0;
          return {
            data: {
              files: [{ id: `raw-file-${page}` }],
              incompleteSearch: false,
              nextPageToken: page < 4 ? `page-${page + 1}` : undefined,
            },
          };
        },
      );
      const revoke = vi.fn(async (_id: SourceId, expected?: number) =>
        expected === undefined ? false : revokeSyncAttempt(db, SOURCE, expected),
      );
      const gateway: Partial<GatewayClient> = {
        beginSyncAttempt: async () => {
          db.prepare("UPDATE source_wipe_epoch SET epoch=epoch+1 WHERE source_id=?").run(SOURCE);
          return epoch();
        },
        revokeSyncAttempt: revoke,
        getSyncState: async () => ({
          sourceId: SOURCE,
          cursor: JSON.parse(
            db.prepare("SELECT cursor_json FROM fixture_cursor").pluck().get() as string,
          ),
          lastSyncedAt: new Date().toISOString(),
          wipeEpoch: epoch(),
        }),
        getWipeEpoch: async () => epoch(),
        getMembershipInventory: async () => context(),
        getPendingStructuredPage: async () => structuredClone(pending),
        prepareStructuredPage: async (_id, page: PrepareStructuredPage) => {
          const { writeEpoch: _epoch, ...stored } = page;
          pending ??= structuredClone({ ...stored, cursorCommitted: false });
          return structuredClone(pending);
        },
        upsertWithCursor: async (input) => {
          const accepted = db.transaction(() => {
            const accepted = input.inventoryPage
              ? appendMembershipInventory(db, scope(), input.inventoryPage)
              : context();
            if (accepted)
              db.prepare("UPDATE fixture_cursor SET cursor_json=?").run(
                JSON.stringify(input.cursor),
              );
            return accepted;
          })();
          expect(accepted).not.toBeNull();
          pending!.cursorCommitted = true;
          return {
            ingested: 0,
            reconciledDeleted: 0,
            indexCleanedRows: 0,
            membershipInventory: accepted!,
          };
        },
        acknowledgeStructuredPage: async () => {
          expect(pending?.cursorCommitted).toBe(true);
          pending = null;
          return { acknowledged: true };
        },
        abandonStructuredPage: async () => ({ abandoned: false }),
        reconcileMembershipInventory: async () => {
          const current = context();
          db.prepare("UPDATE membership_inventory_stages SET reconciled=1 WHERE id=?").run(
            current.current!.id,
          );
          return { completed: true, membershipInventory: current };
        },
      };
      const registry = new SourceRegistry(new SyncScheduler(), new FileWatcherManager(() => {}));
      const instance = createDriveSource(drive, { accountId: "deadline@example.com" });
      const source: RegisteredSource = {
        id: SOURCE,
        providerId: PROVIDER,
        name: "Drive inventory",
        family: { name: "Google" },
        factoryParamsFingerprint: sourceParamsFingerprint({}),
        instance: {
          supportsMembershipInventory: true,
          sync: (cursor, options) => instance.sync(cursor, options),
        },
      };
      registry.registerProvider({
        renewableCredential: false,
        id: PROVIDER,
        name: "Google",
        credentialState: async () => ({ status: "connected" }),
        sources: [source],
      });
      let stageId: string | undefined;
      let runs = 0;
      for (let run = 0; run < 5; run++) {
        runs++;
        const outcome = new SourceSyncRunner(gateway as GatewayClient, registry, budget)
          .runOne(source)
          .then(
            () => undefined,
            (error: unknown) => error,
          );
        await vi.advanceTimersByTimeAsync(budget + 1);
        const error = await outcome;
        expect.soft(error).toBeUndefined();
        expect.soft(revoke).not.toHaveBeenCalled();
        expect.soft(registry.getStatus(SOURCE)?.state).toBe("idle");
        const current = context().current;
        expect.soft(current).toBeDefined();
        if (error || !current) return;
        stageId ??= current.id;
        expect(current.id).toBe(stageId);
        if (current.sealed) break;
        expect(pending).toBeNull();
        expect(current.nextSequence).toBeGreaterThan(0);
      }
      expect(context().current?.sealed).toBe(true);
      expect(runs).toBeGreaterThan(1);
      expect(pages).toEqual([undefined, "page-1", "page-2", "page-3", "page-4"]);
      expect(drive.changes.getStartPageToken).toHaveBeenCalledTimes(1);
      const cursor = JSON.parse(
        db.prepare("SELECT cursor_json FROM fixture_cursor").pluck().get() as string,
      ) as SyncCursor;
      expect(cursor.startPageToken).toBe(`content-${normalPolls}`);
      expect(drive.files.export).not.toHaveBeenCalled();
    } finally {
      await vi.runAllTimersAsync();
      db.close();
    }
  },
);
