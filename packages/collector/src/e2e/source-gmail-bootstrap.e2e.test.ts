// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { SOURCE_CONTRACT_WIRE_RANGE } from "@omnesis/core";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import { withVersionedState, type SyncCursor } from "@omnesis/source-sdk";
import { gmailStateSpec } from "@omnesis/provider-google/src/state.js";
import {
  createGmailSource,
  createMockGmail,
  makeGmailMessage,
} from "@omnesis/provider-google/src/testing/mock-google.js";
import { MultiCollectorHarness, type PairedCollector } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

// A test here boots a gateway in its body, and that boot may take the whole
// shared boot budget; the fixed part covers the rest of the test's work.
vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 30_000 });

describe("Gmail live bootstrap checkpoints through a real gateway", () => {
  let harness: MultiCollectorHarness;
  let device: PairedCollector;
  let client: HttpGatewayClient;

  beforeAll(async () => {
    harness = new MultiCollectorHarness();
    await harness.start();
    device = await harness.addCollector({ name: "gmail-fixture", hostableSourceTypes: ["gmail"] });
    await harness.reannounceCollector(device, {
      ...device.capabilities,
      sourceContract: SOURCE_CONTRACT_WIRE_RANGE,
    });
    client = new HttpGatewayClient(harness.gatewayUrl, device.token);
  }, gatewayBootBudgetMs() + 60_000);

  afterAll(async () => {
    await harness?.destroy();
  }, 20_000);

  test.each(["bare", "enveloped"])(
    "an installed %s bootstrap cursor exposes new mail before completing backfill",
    async (shape) => {
      const accountId = `${shape}@example.com`;
      const gmail = createMockGmail();
      let received = false;
      let expired = false;
      gmail.users.getProfile = vi.fn(async () => ({
        data: {
          messagesTotal: 8,
          historyId: received ? "102" : "100",
        },
      }));
      gmail.users.messages.list = vi.fn(
        async ({ pageToken, q }: { pageToken?: string; q: string }) => {
          if (q.includes("after:")) return { data: { messages: [{ id: "live-message" }] } };
          const offset = Number(pageToken ?? 0);
          return {
            data: {
              messages: [offset, offset + 1].map((n) => ({ id: `old-${n}` })),
              nextPageToken: offset < 6 ? String(offset + 2) : undefined,
            },
          };
        },
      );
      gmail.users.messages.get = vi.fn(async ({ id }: { id: string }) => ({
        data: makeGmailMessage(id, {
          internalDate: String(Date.now()),
          subject:
            id === "live-message" ? `Zephyr observatory ${shape}` : `Historical message ${id}`,
        }),
      }));
      gmail.users.history.list = vi.fn(async ({ startHistoryId }: { startHistoryId: string }) => {
        if (expired && startHistoryId === "100")
          throw Object.assign(new Error("Expired"), { code: 404 });
        return {
          data: {
            history:
              received && startHistoryId === "100"
                ? [{ messagesAdded: [{ message: { id: "live-message" } }] }]
                : [],
            historyId: received ? "102" : "100",
          },
        };
      });
      const source = () => createGmailSource(gmail, { accountId });
      const id = source().id;
      const providerId = source().providerId;
      const registration = await fetch(`${harness.gatewayUrl}/devices/sources/bulk-upsert`, {
        method: "POST",
        headers: { Authorization: `Bearer ${device.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ sources: [{ type: "gmail", accountId, enabled: true }] }),
      });
      expect(registration.ok, await registration.text()).toBe(true);

      // Seed exactly the checkpoint an older collector would have committed.
      const initial = await source().sync(null);
      const { bootstrapLive: _live, ...legacy } = initial.cursor;
      const installed: SyncCursor =
        shape === "bare" ? legacy : { e: 1, v: 1, s: id, state: legacy };
      let epoch = await client.beginSyncAttempt(id);
      expect(
        (
          await client.upsertWithCursor({
            providerId,
            sourceId: id,
            documents: initial.documents,
            cursor: installed,
            hasMore: true,
            wipeEpoch: epoch,
          })
        ).rejected,
      ).not.toBe(true);

      async function page() {
        const saved = await client.getSyncState(id);
        epoch = await client.beginSyncAttempt(id);
        const wrapped = withVersionedState(source(), gmailStateSpec, { sourceId: id });
        const result = await wrapped.sync(saved?.cursor ?? null);
        const write = await client.upsertWithCursor({
          providerId,
          sourceId: id,
          documents: result.documents,
          deletedExternalIds: result.deletedExternalIds,
          cursor: result.cursor,
          hasMore: result.hasMore,
          wipeEpoch: epoch,
        });
        expect(write.rejected).not.toBe(true);
        return result;
      }
      async function search() {
        return harness.json<{ results: Array<{ id: string; title: string }> }>(
          `/documents/search?q=${encodeURIComponent(`Zephyr observatory ${shape}`)}&sources=${encodeURIComponent(id)}&limit=10`,
        );
      }

      received = true;
      // Exercise healthy history for the bare cursor and expired history for
      // the enveloped one, both from the installed checkpoint.
      expired = shape === "enveloped";
      await page();
      if (expired) await page(); // recent-window recovery
      const saved = await client.getSyncState(id);
      expect(saved?.cursor).toMatchObject({
        e: 1,
        v: 1,
        m: 2,
        state: { phase: "bootstrap", pageToken: "2" },
      });
      const found = await search();
      expect(found.results.map((d) => d.title)).toEqual([`Zephyr observatory ${shape}`]);
      const recordId = found.results[0]!.id;
      if (shape === "enveloped") {
        await harness.restartGateway();
        expect((await client.getSyncState(id))?.cursor).toEqual(saved?.cursor);
        expect((await search()).results[0]!.id).toBe(recordId);
      }

      await page();
      expect(
        gmail.users.messages.list.mock.calls.some(
          ([p]: [{ pageToken?: string }]) => p.pageToken === "2",
        ),
      ).toBe(true);
      for (let i = 0; i < 30; i++) {
        if (!(await page()).hasMore) break;
        if (i === 29) throw new Error("Fixture bootstrap did not terminate");
      }
      expect((await client.getSyncState(id))?.cursor).toMatchObject({
        state: { phase: "incremental", historyId: "102" },
      });
      expect((await search()).results[0]!.id).toBe(recordId);
    },
  );
});
