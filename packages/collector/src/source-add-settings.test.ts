// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Omnesis's own settings chosen while adding a source — how often it syncs,
 * how far back it reaches — are part of the source the gateway first hears
 * of, so its first sync already honours them.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { WsInvalidInputError } from "@omnesis/core";
import { config as configSchema, defineSource } from "@omnesis/source-sdk";
import { ProviderType, SourceType } from "@omnesis/types";
import { SyncEngine } from "./sync-engine.js";
import { SourceManager } from "./source-manager.js";
import type { GatewayClient, SourceDescriptor } from "@omnesis/source-sdk";

const TYPE = "shelf-notes";

const source = defineSource({
  id: TYPE,
  name: "Shelf notes",
  description: "Invented notes read from a folder",
  authType: "local",
  config: configSchema.object({
    folder: configSchema.path({
      label: "Folder",
      required: true,
      mustExist: "directory",
      change: "next-sync",
    }),
  }),
  create: async () => ({
    sync: async () => ({ documents: [], deletedExternalIds: [], cursor: {}, hasMore: false }),
  }),
});

const descriptor = (overrides: Partial<SourceDescriptor> = {}): SourceDescriptor => ({
  id: SourceType(TYPE),
  name: "Shelf notes",
  description: "Invented notes read from a folder",
  provider: { id: ProviderType(TYPE), name: "Shelf notes" },
  authType: "local",
  defaultSyncInterval: "15m",
  ...overrides,
});

describe("Omnesis settings chosen while adding a source", () => {
  let tmpDir: string;
  let folder: string;
  let upserted: Array<{ id: string; config: Record<string, unknown> }>;

  const managerFor = (d: SourceDescriptor) => {
    const gateway = {
      async bulkUpsertSources(
        sources: Array<{ type: string; accountId: string; config: Record<string, unknown> }>,
      ) {
        const rows = sources.map((s) => ({ id: `${s.type}:${s.accountId}`, config: s.config }));
        upserted.push(...rows);
        return {
          count: rows.length,
          sources: rows.map(({ id }) => ({ id, updated: false })),
          errors: [],
        };
      },
      async setKnownUrlPatterns() {},
      async setWidgetRenderers() {},
      async setDocumentEventProfiles() {},
      async setLinkDeclarations() {},
      async setSourcePriorDefaults() {},
      async setUrlGraphRoles() {},
      async declareSelfIdentitySources() {},
      async setAnalyticsSchema() {},
      async updateSourceMeta() {},
    } as unknown as GatewayClient;
    return new SourceManager(
      new SyncEngine(gateway),
      gateway,
      {},
      {
        definitions: [source],
        descriptors: [d],
        configPath: join(tmpDir, "collector.json"),
        configDir: tmpDir,
      },
    );
  };

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "omnesis-add-settings-"));
    folder = join(tmpDir, "shelf");
    mkdirSync(folder);
    upserted = [];
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("are registered typed with the source, before its first sync", async () => {
    await managerFor(descriptor()).addSources({
      descriptorId: TYPE,
      accountIds: ["shelf"],
      params: { folder },
      settings: { syncInterval: "2h", maxAge: "90d", attachmentMaxSizeBytes: "1000" },
    });
    expect(upserted).toEqual([
      {
        id: `${TYPE}:shelf`,
        config: expect.objectContaining({
          syncInterval: "2h",
          maxAge: "90d",
          attachmentMaxSizeBytes: 1000,
          params: { folder },
        }),
      },
    ]);
  });

  test("without any, no interval is recorded, so the source's own default keeps applying", async () => {
    await managerFor(descriptor()).addSources({
      descriptorId: TYPE,
      accountIds: ["shelf"],
      params: { folder },
    });
    expect(upserted[0]?.config.syncInterval).toBeUndefined();
  });

  test.each([
    ["a setting Omnesis does not have", { colour: "teal" }, /no setting named colour/],
    ["a value its rules refuse", { syncInterval: "whenever" }, /syncInterval: Use a duration/],
  ])("%s is refused and nothing is registered", async (_label, settings, message) => {
    const refusal = managerFor(descriptor()).addSources({
      descriptorId: TYPE,
      accountIds: ["shelf"],
      params: { folder },
      settings,
    });
    await expect(refusal).rejects.toBeInstanceOf(WsInvalidInputError);
    await expect(refusal).rejects.toThrow(message);
    expect(upserted).toEqual([]);
  });

  test("a setting that does nothing for this source is refused rather than ignored", async () => {
    const refusal = managerFor(descriptor({ pushBased: true })).addSources({
      descriptorId: TYPE,
      accountIds: ["shelf"],
      params: { folder },
      settings: { syncInterval: "1h" },
    });
    await expect(refusal).rejects.toThrow(/no setting named syncInterval/);
    expect(upserted).toEqual([]);
  });
});
