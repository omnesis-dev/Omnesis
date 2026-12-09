// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import { ProviderId, SourceId } from "@omnesis/types";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

// A test here boots a gateway twice in its body, and each
// boot may take the whole shared boot budget; the fixed part covers the rest of
// the test's work.
vi.setConfig({ testTimeout: 2 * gatewayBootBudgetMs() + 90_000 });

const PROVIDER = ProviderId("notes-synth");
const SOURCE = SourceId("notes-synth:coverage@example.com");
const EXTERNAL_ID = "retained-history";
const MIN_AGE_MS = 300;
const MIN_OBSERVATIONS = 3;
// Two gaps alone spend the age floor, regardless of how quickly restart runs.
// Each also exceeds the gateway's derived per-observation spacing.
const SPACING_MS = Math.ceil(MIN_AGE_MS / (MIN_OBSERVATIONS - 1)) + 25;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("certified membership deletes retained old history only after fresh corroboration, including restart replay", async () => {
  const harness = new MultiCollectorHarness({
    extraGatewayEnv: { OMNESIS_SYNTHETIC: "1" },
    gatewayConfig: {
      sources: { default: { maxAge: "unlimited" } },
      gateway: {
        snapshotAbsence: {
          minObservations: MIN_OBSERVATIONS,
          minAge: `${MIN_AGE_MS}ms`,
          deletionGrace: "1ms",
          maxMarksPerSnapshot: 200,
        },
      },
    },
  });
  try {
    await harness.start();
    const device = await harness.addCollector({
      name: "Inventory collector",
      hostableSourceTypes: ["notes-synth"],
    });
    const registration = await fetch(`${harness.gatewayUrl}/devices/sources/bulk-upsert`, {
      method: "POST",
      headers: { Authorization: `Bearer ${device.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        sources: [{ type: "notes-synth", accountId: "coverage@example.com" }],
      }),
    });
    expect(registration.status).toBe(200);
    expect((await registration.json()).errors).toEqual([]);
    const client = new HttpGatewayClient(harness.gatewayUrl, device.token);
    const sweep = async () => {
      // Ticks alternate document/analytics planes. Cover both without relying
      // on a periodic wake or on which plane ran before this assertion.
      for (let phase = 0; phase < 2; phase++) {
        await harness.json("/admin/background/run/absence.sweep?timeoutMs=30000", {
          method: "POST",
        });
      }
    };
    const absence = () => {
      const db = new Database(harness.getDbPath(), { readonly: true });
      try {
        return db
          .prepare<[string, string], { observations: number; membership_coverage: string | null }>(
            "SELECT observations, membership_coverage FROM document_absences WHERE source_id = ? AND external_id = ?",
          )
          .get(SOURCE, EXTERNAL_ID);
      } finally {
        db.close();
      }
    };
    const snapshot = async (membershipCoverage?: "all-history", observationId?: string) => {
      const wipeEpoch = await client.beginSyncAttempt(SOURCE);
      expect(wipeEpoch).toBeTypeOf("number");
      const request = {
        providerId: PROVIDER,
        sourceId: SOURCE,
        presentExternalIds: [],
        membershipCoverage,
        observationId,
        hasMore: false,
        cursor: { observation: observationId ?? "legacy" },
        wipeEpoch,
      };
      const result = await client.upsertWithCursor(request);
      expect(result.rejected).not.toBe(true);
      return { request, result };
    };

    const seeded = await client.upsertWithCursor({
      providerId: PROVIDER,
      sourceId: SOURCE,
      documents: [
        {
          providerId: PROVIDER,
          sourceId: SOURCE,
          externalId: EXTERNAL_ID,
          title: "Fictional archived note",
          content: "History retained before an import window was applied.",
          contentHash: "coverage-history-v1",
          metadata: { documentType: "note" },
          sourceCreatedAt: "2020-01-01T00:00:00Z",
          sourceUpdatedAt: "2020-01-01T00:00:00Z",
        },
      ],
      hasMore: false,
      cursor: {},
      wipeEpoch: await client.beginSyncAttempt(SOURCE),
    });
    expect(seeded.ingested).toBe(1);
    expect(await client.getDocumentCount(SOURCE)).toBe(1);
    await harness.json("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({ sources: { default: { maxAge: "1d" } } }),
    });

    // An old collector has no observation identity; newer windowed reads do.
    // Neither may turn unobserved history into a deletion claim.
    await snapshot();
    for (let i = 0; i < 3; i++) {
      await sleep(SPACING_MS);
      await snapshot(undefined, randomUUID());
    }
    await sweep();
    expect(absence()).toBeUndefined();
    expect(await client.getDocumentCount(SOURCE)).toBe(1);

    const first = await snapshot("all-history", randomUUID());
    expect(first.result.absence?.marked).toBe(1);
    expect(absence()).toEqual({ observations: 1, membership_coverage: "all-history" });
    await harness.restartGateway();
    // Replaying the same HTTP page after restart is not a second inventory.
    expect((await client.upsertWithCursor(first.request)).rejected).not.toBe(true);
    expect(absence()?.observations).toBe(1);
    await snapshot(undefined, randomUUID());
    expect(absence()).toEqual({ observations: 1, membership_coverage: "all-history" });

    await sleep(SPACING_MS);
    await snapshot("all-history", randomUUID());
    expect(absence()?.observations).toBe(2);
    await sweep();
    expect(await client.getDocumentCount(SOURCE)).toBe(1);
    await sleep(SPACING_MS);
    await snapshot("all-history", randomUUID());
    await sweep();
    await waitForCondition(
      async () => (await client.getDocumentCount(SOURCE)) === 0,
      30_000,
      "corroborated old-document deletion",
    );
    expect(absence()).toBeUndefined();
  } finally {
    await harness.destroy();
  }
});
