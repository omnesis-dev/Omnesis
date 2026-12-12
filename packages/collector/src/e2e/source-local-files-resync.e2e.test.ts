// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import * as fs from "node:fs";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, test, vi } from "vitest";
import definition from "@omnesis/provider-local-files";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import { fakeSourceHost } from "@omnesis/source-sdk/testing";
import { ProviderId, SourceId } from "@omnesis/types";
import { extractDescriptors } from "../source-descriptors.js";
import { buildSourceHost } from "../source-host-builder.js";
import { MultiCollectorHarness } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

vi.mock("node:fs", async (original) => ({ ...(await original<typeof import("node:fs")>()) }));

describe("local-files in-place resync", () => {
  test(
    "a paused source initialized after repeated cursor resets and device renumbering retains gateway record IDs",
    async () => {
      const scratch = realpathSync(
        mkdtempSync(
          join(process.platform === "win32" ? homedir() : tmpdir(), "omnesis-files-resync-"),
        ),
      );
      const root = join(scratch, "Documents");
      mkdirSync(root);
      writeFileSync(join(root, "plan.txt"), "Fictional project plan");
      writeFileSync(join(root, "notes.txt"), "Fictional project notes");
      const sourceId = SourceId("local-files:local");
      const configDir = join(scratch, "collector-config");
      const stateDir = join(configDir, "local-files", "local");
      let host = fakeSourceHost({ stateDir });
      const create = () =>
        definition.create!({
          accountId: "local",
          sourceId,
          providerId: ProviderId(sourceId),
          config: { roots: [root], exclude: [] },
          host,
        });
      const harness = new MultiCollectorHarness();
      try {
        await harness.start();
        const collector = await harness.addCollector({
          name: "file-collector",
          hostableSourceTypes: ["local-files"],
          multiDeviceModes: { "local-files": "partitioned" },
          descriptors: extractDescriptors(definition).map((descriptor) => ({ ...descriptor })),
        });
        await harness.json("/devices/sources/bulk-upsert", {
          method: "POST",
          headers: { Authorization: `Bearer ${collector.token}` },
          body: JSON.stringify({
            sources: [{ type: "local-files", accountId: "local", enabled: true }],
          }),
        });
        let device = 77;
        for (const method of ["statSync", "lstatSync", "fstatSync"] as const) {
          const originalStat = fs[method];
          vi.spyOn(fs, method).mockImplementation(((...args: unknown[]) => {
            const stat = Reflect.apply(originalStat, fs, args);
            return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
              dev: typeof stat.dev === "bigint" ? BigInt(device) : device,
            });
          }) as typeof originalStat);
        }
        const first = await (await create()).sync(null);
        const cursor = first.cursor as {
          fileMap: Record<string, { device: number; inode: number; stableId: string }>;
        };
        // Model an installed cursor written before a volume received its current device number.
        for (const state of Object.values(cursor.fileMap)) {
          state.device = 77;
          state.stableId = `ino:77:${state.inode}`;
        }
        for (const doc of first.documents) {
          doc.externalId = cursor.fileMap[join(root, doc.title)]!.stableId;
        }
        await harness.pushDocuments(
          collector,
          first.documents.map((doc) => ({ ...doc, metadata: { ...doc.metadata } })),
        );
        const gateway = new HttpGatewayClient(harness.gatewayUrl, collector.token);
        await gateway.setSyncState(sourceId, first.cursor!);
        await harness.json(`/admin/sources/${sourceId}`, {
          method: "PATCH",
          body: JSON.stringify({ enabled: false }),
        });
        // An installed collector has a committed cursor but no identity journal yet.
        fs.unlinkSync(join(stateDir, "file-identities.json"));
        host = buildSourceHost({
          providerBaseId: "local-files",
          accountId: "local",
          configDir,
          sourceId,
          sourceType: "local-files",
          declaresAnalytics: false,
          gateway,
        });
        // A source paused across a collector restart has no instance to retain its cursor.
        const records = () => {
          const db = new Database(harness.getDbPath(), { readonly: true });
          try {
            return db
              .prepare(
                "SELECT id, external_id, title FROM documents WHERE source_id = ? ORDER BY title",
              )
              .all(sourceId);
          } finally {
            db.close();
          }
        };
        const before = records();
        expect(before).toHaveLength(2);
        const resync = await harness.json<{ ok: boolean }>(`/admin/sources/${sourceId}/resync`, {
          method: "POST",
          body: JSON.stringify({ mode: "in-place" }),
        });
        expect(resync.ok).toBe(true);
        expect(
          await harness.json<{ ok: boolean }>(`/admin/sources/${sourceId}/resync`, {
            method: "POST",
            body: JSON.stringify({ mode: "in-place" }),
          }),
        ).toMatchObject({ ok: true });
        expect(await gateway.getSyncState(sourceId)).toBeNull();
        expect(await gateway.getSourceBootstrapState(sourceId)).toEqual(first.cursor);
        expect(records()).toEqual(before);
        await harness.json(`/admin/sources/${sourceId}`, {
          method: "PATCH",
          body: JSON.stringify({ enabled: true }),
        });
        device = 88;
        const reread = await (await create()).sync(null);
        expect(reread.documents).toHaveLength(2);
        await harness.pushDocuments(
          collector,
          reread.documents.map((doc) => ({ ...doc, metadata: { ...doc.metadata } })),
        );
        expect(records()).toEqual(before);
        expect((await (await create()).sync(reread.cursor)).documents).toEqual([]);
      } finally {
        vi.restoreAllMocks();
        await harness.destroy();
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    gatewayBootBudgetMs() + 60_000,
  );
});
