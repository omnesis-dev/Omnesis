// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import { computeContentHash, sourceParamsFingerprint } from "@omnesis/core";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import { ProviderId, SourceId } from "@omnesis/types";
import { withVersionedState } from "@omnesis/source-sdk";
import {
  createGmailSource,
  createMockGmail,
  makeGmailMessage,
} from "@omnesis/provider-google/src/testing/mock-google.js";
import { gmailStateSpec } from "@omnesis/provider-google/src/state.js";
import { SourceSyncRunner } from "../source-sync-runner.js";
import { SourceRegistry } from "../source-registry.js";
import { SyncScheduler } from "../sync-scheduler.js";
import { FileWatcherManager } from "../file-watcher-manager.js";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import type { RegisteredSource } from "../sync-engine-types.js";

const ACCOUNT = "inventory@example.com";
const SOURCE = SourceId(`gmail:${ACCOUNT}`);
const PROVIDER = ProviderId(`google:${ACCOUNT}`);
const OLD_ID = "retained-archived-mail";
const LEGACY_DRAFT = "legacy-raw-draft";
const CURRENT_DRAFT_MESSAGE = "current-draft-message";
const DRAFT_ID = "current-draft-container";
const CANONICAL_DRAFT = `gmail-draft:${DRAFT_ID}`;
const DAY = 86_400_000;
const AGE_MS = 300;
const SPACING_MS = Math.ceil(AGE_MS / 2) + 25;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// The test boots its gateway twice, once to start and once more to prove the
// durable replay across a restart, so its budget is two gateway boots plus the
// sync work around them. A Windows runner takes about 20 s for the first boot
// and 18 s for the restart, so the default 30 s cannot hold both.
vi.setConfig({ testTimeout: 2 * gatewayBootBudgetMs() + 60_000 });

test("real Gmail confirms canonical draft versions and old omissions through staged HTTP, durable replay and restart", async () => {
  const harness = new MultiCollectorHarness({
    // Only the manual sweep route is synthetic; the provider and HTTP paths are real.
    extraGatewayEnv: { OMNESIS_SYNTHETIC: "1" },
    gatewayConfig: {
      sources: { default: { maxAge: "unlimited" } },
      gateway: {
        snapshotAbsence: {
          minObservations: 3,
          minAge: `${AGE_MS}ms`,
          deletionGrace: "1ms",
          maxMarksPerSnapshot: 200,
        },
      },
    },
  });
  try {
    await harness.start();
    const device = await harness.addCollector({
      name: "Staged inventory collector",
      hostableSourceTypes: ["gmail"],
    });
    const registration = await fetch(`${harness.gatewayUrl}/devices/sources/bulk-upsert`, {
      method: "POST",
      headers: { Authorization: `Bearer ${device.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        sources: [
          { type: "gmail", accountId: ACCOUNT, config: { params: { indexDrafts: "false" } } },
        ],
      }),
    });
    expect(registration.status).toBe(200);
    expect((await registration.json()).errors).toEqual([]);
    const client = new HttpGatewayClient(harness.gatewayUrl, device.token);
    const gmail = createMockGmail();
    gmail.users.getProfile.mockResolvedValue({ data: { messagesTotal: 1, historyId: "100" } });
    gmail.users.messages.list.mockResolvedValueOnce({ data: { messages: [{ id: OLD_ID }] } });
    gmail.users.messages.get.mockResolvedValue({
      data: makeGmailMessage(OLD_ID, {
        internalDate: String(Date.UTC(2020, 0, 1)),
        date: "Wed, 01 Jan 2020 00:00:00 +0000",
        subject: "Invented archived project memo",
      }),
    });
    gmail.users.drafts.list.mockResolvedValue({
      data: { drafts: [{ id: DRAFT_ID, message: { id: CURRENT_DRAFT_MESSAGE } }] },
    });
    gmail.users.drafts.get.mockResolvedValue({
      data: {
        id: DRAFT_ID,
        message: makeGmailMessage(CURRENT_DRAFT_MESSAGE, {
          internalDate: String(Date.now()),
          date: new Date().toUTCString(),
          labelIds: ["DRAFT"],
          subject: "Current fictional draft",
        }),
      },
    });
    const versionChecks = vi.spyOn(client, "checkExistingDocumentVersions");
    const collector = (indexDrafts: boolean, staged: boolean, cutoff?: string) => {
      const native = createGmailSource(gmail, {
        accountId: ACCOUNT,
        indexDrafts,
        dataCutoff: cutoff,
        now: Date.now,
        importPolicy: { maxAge: cutoff ? "1d" : null },
        checkExistingExternalIds: (ids) =>
          client.checkExistingExternalIds(PROVIDER, SOURCE, [...ids]),
        checkExistingDocumentVersions: (expected) =>
          client.checkExistingDocumentVersions(PROVIDER, SOURCE, expected),
      });
      const instance = withVersionedState(
        {
          supportsMembershipInventory: staged ? true : undefined,
          sync: (cursor, opts) => native.sync(cursor, opts),
        },
        gmailStateSpec,
        { sourceId: SOURCE },
      );
      const source: RegisteredSource = {
        id: SOURCE,
        providerId: PROVIDER,
        name: "Gmail inventory fixture",
        family: { name: "Gmail" },
        instance,
        factoryParamsFingerprint: sourceParamsFingerprint(
          { indexDrafts: String(indexDrafts) },
          cutoff ? "1d" : undefined,
        ),
      };
      const registry = new SourceRegistry(new SyncScheduler(), new FileWatcherManager(() => {}));
      registry.registerProvider({
        id: PROVIDER,
        name: "Google fixture",
        renewableCredential: false,
        credentialState: async () => ({ status: "connected" }),
        sources: [source],
      });
      const runner = new SourceSyncRunner(client, registry, 30_000);
      return { run: () => runner.runOne(source), status: () => registry.getStatus(SOURCE) };
    };
    const read = () => {
      const db = new Database(harness.getDbPath(), { readonly: true });
      try {
        return {
          document: db
            .prepare<[string, string], { id: string }>(
              "SELECT id FROM documents WHERE source_id=? AND external_id=?",
            )
            .get(SOURCE, OLD_ID),
          absence: db
            .prepare<
              [string, string],
              { observations: number; membership_coverage: string | null }
            >(
              "SELECT observations,membership_coverage FROM document_absences WHERE source_id=? AND external_id=?",
            )
            .get(SOURCE, OLD_ID),
        };
      } finally {
        db.close();
      }
    };
    await collector(false, false).run();
    const originalId = read().document?.id;
    expect(originalId).toBeTypeOf("string");
    expect(gmail.users.messages.get).toHaveBeenCalledTimes(1);
    // Retain a proven namespaced identity beside an older raw copy without rewriting the corpus.
    await client.upsertWithCursor({
      providerId: PROVIDER,
      sourceId: SOURCE,
      documents: [
        {
          providerId: PROVIDER,
          sourceId: SOURCE,
          externalId: LEGACY_DRAFT,
          title: "Retained fictional draft",
          content: "An installed fictional draft revision.",
          contentHash: computeContentHash("An installed fictional draft revision."),
          metadata: { documentType: "email" },
          sourceCreatedAt: "2020-01-01T00:00:00Z",
          sourceUpdatedAt: "2020-01-01T00:00:00Z",
        },
      ],
      hasMore: false,
      cursor: {
        phase: "incremental",
        historyId: "100",
        draftExternalIds: { [DRAFT_ID]: CANONICAL_DRAFT },
      },
      wipeEpoch: await client.beginSyncAttempt(SOURCE),
    });
    await harness.json("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({ sources: { default: { maxAge: "1d" } } }),
    });
    await harness.json(`/admin/sources/${encodeURIComponent(SOURCE)}`, {
      method: "PATCH",
      body: JSON.stringify({ config: { params: { indexDrafts: "true" } } }),
    });
    gmail.users.getProfile.mockResolvedValue({ data: { messagesTotal: 0, historyId: "200" } });
    gmail.users.messages.list.mockResolvedValue({ data: { messages: [] } });
    gmail.users.history.list.mockImplementation(
      async ({ startHistoryId }: { startHistoryId: string }) => {
        if (startHistoryId === "100")
          throw Object.assign(new Error("History expired"), { code: 404 });
        return { data: { history: [], historyId: "200" } };
      },
    );
    // The old constructor has not consumed the settings update. It can recover
    // ordinary content, but the hash mismatch cannot grant negative authority.
    const stale = collector(false, true, new Date(Date.now() - DAY).toISOString());
    const prepare = vi.spyOn(client, "prepareStructuredPage");
    await stale.run();
    expect(prepare).not.toHaveBeenCalled();
    expect(read()).toEqual({ document: { id: originalId }, absence: undefined });
    expect(gmail.users.messages.get).toHaveBeenCalledTimes(1);
    const fresh = collector(true, true, new Date(Date.now() - DAY).toISOString());
    const reconcile = client.reconcileMembershipInventory.bind(client);
    const lostResponse = vi
      .spyOn(client, "reconcileMembershipInventory")
      .mockImplementationOnce(async (...args) => {
        await reconcile(...args);
        throw new Error("Injected lost postcommit response");
      });
    await fresh.run();
    expect(fresh.status()?.state).toBe("error");
    const pending = await client.getPendingStructuredPage(SOURCE);
    expect(pending?.cursorCommitted).toBe(true);
    expect(pending?.result.inventoryPage?.seal).toBe(true);
    expect(read()).toEqual({
      document: { id: originalId },
      absence: { observations: 1, membership_coverage: "all-history" },
    });
    lostResponse.mockRestore();
    const readFactoryParams = () => {
      const db = new Database(harness.getDbPath(), { readonly: true });
      try {
        const row = db
          .prepare<[string], { config: string | null }>("SELECT config FROM sources WHERE id=?")
          .get(SOURCE);
        return (JSON.parse(row?.config ?? "{}") as { params?: Record<string, string> }).params;
      } finally {
        db.close();
      }
    };
    expect(readFactoryParams()).toEqual({ indexDrafts: "true" });
    await harness.restartGateway();
    expect(readFactoryParams()).toEqual({ indexDrafts: "true" });
    const restartedEpoch = await client.beginSyncAttempt(SOURCE);
    if (restartedEpoch === undefined)
      throw new Error("The test gateway must issue an attempt epoch");
    await client.getMembershipInventory(
      SOURCE,
      restartedEpoch,
      sourceParamsFingerprint({ indexDrafts: "true" }, "1d"),
    );
    await fresh.run();
    expect(await client.getPendingStructuredPage(SOURCE)).toBeNull();
    expect(read()).toEqual({
      document: { id: originalId },
      absence: { observations: 1, membership_coverage: "all-history" },
    });
    for (const expected of [2, 3]) {
      await pause(SPACING_MS);
      // An exclusive source retains its sealed summary across a healthy
      // restart. A metadata-only settings revision must force a fresh raw
      // inventory without changing the captured inclusion/import policy.
      await harness.json(`/admin/sources/${encodeURIComponent(SOURCE)}`, {
        method: "PATCH",
        body: JSON.stringify({
          config: { params: { indexDrafts: "true" }, syncInterval: `${expected}m` },
        }),
      });
      await fresh.run();
      expect(fresh.status()?.state).toBe("idle");
      expect(read().absence?.observations).toBe(expected);
    }
    for (let plane = 0; plane < 2; plane++)
      await harness.json("/admin/background/run/absence.sweep?timeoutMs=30000", { method: "POST" });
    await waitForCondition(
      async () => (await client.getDocumentCount(SOURCE)) === 1,
      10_000,
      "corroborated old Gmail deletion",
    );
    expect(gmail.users.messages.get).toHaveBeenCalledTimes(1);
    expect(
      gmail.users.drafts.get.mock.calls.filter(
        ([params]: [{ format?: string }]) => params.format === "full",
      ),
    ).toHaveLength(1);
    const db = new Database(harness.getDbPath(), { readonly: true });
    try {
      const retained = db
        .prepare<[string], { external_id: string; content_hash: string }>(
          "SELECT external_id,content_hash FROM documents WHERE source_id=?",
        )
        .all(SOURCE);
      expect(retained.map((row) => row.external_id)).toEqual([CANONICAL_DRAFT]);
      expect(
        versionChecks.mock.calls.some(([, , versions]) =>
          versions.some(
            (version) =>
              version.externalId === CANONICAL_DRAFT &&
              version.contentHash === retained[0]!.content_hash,
          ),
        ),
      ).toBe(true);
    } finally {
      db.close();
    }
  } finally {
    vi.restoreAllMocks();
    await harness.destroy();
  }
});
