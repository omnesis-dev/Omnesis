// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
import { sourceParamsFingerprint } from "@omnesis/core";
import { ProviderId, SourceId } from "@omnesis/types";
import { HttpGatewayClient } from "./http-gateway-client.js";

// Retry, authority and payload contracts substitute the production upload seam;
// the transport's progress and deadline behavior is covered by upload-fetch.test.
vi.mock("./upload-fetch.js", () => ({
  fetchUpload: (url: string, init: RequestInit) => fetch(url, init),
}));

const paramsFingerprint = sourceParamsFingerprint({});
const sourceId = SourceId("example:fixture@example.com");
const inventoryPage = {
  id: "11111111-1111-4111-8111-111111111111",
  generation: "source-scope-generation",
  paramsFingerprint,
  checkpoint: "a".repeat(64),
  sequence: 0,
  additions: ["raw-older-item"],
  removals: [],
  seal: true as const,
};
const context = {
  supported: true,
  generation: "next-source-scope-generation",
  current: { id: inventoryPage.id, nextSequence: 1, sealed: true },
};
afterEach(() => vi.unstubAllGlobals());

test("staged pages retain their scope and identity through durable prepare, commit, and reconcile", async () => {
  const page = {
    id: "22222222-2222-4222-8222-222222222222",
    result: {
      documents: [],
      deletedExternalIds: [],
      cursor: { stage: inventoryPage.id },
      hasMore: false,
      inventoryPage,
    },
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(context))
    .mockResolvedValueOnce(Response.json({ ...page, cursorCommitted: false }))
    .mockResolvedValueOnce(
      Response.json({ ingested: 0, reconciledDeleted: 0, membershipInventory: context }),
    )
    .mockResolvedValueOnce(Response.json({ completed: true, membershipInventory: context }));
  vi.stubGlobal("fetch", fetch);
  const client = new HttpGatewayClient("https://gateway.example", "fixture-token");
  expect(await client.getMembershipInventory(sourceId, 7, paramsFingerprint)).toEqual(context);
  expect(
    (await client.prepareStructuredPage(sourceId, { ...page, writeEpoch: 7 })).result.inventoryPage,
  ).toEqual(inventoryPage);
  await client.upsertWithCursor({
    providerId: ProviderId("example:fixture@example.com"),
    sourceId,
    ...page.result,
    pendingPageId: page.id,
    wipeEpoch: 7,
  });
  await client.reconcileMembershipInventory(sourceId, {
    id: inventoryPage.id,
    pendingPageId: page.id,
    writeEpoch: 7,
  });
  expect(fetch.mock.calls[0]?.[0]).toBe(
    `https://gateway.example/sync-state/${encodeURIComponent(sourceId)}/membership-inventory?writeEpoch=7&paramsFingerprint=${paramsFingerprint}`,
  );
  expect(JSON.parse(fetch.mock.calls[2]?.[1].body)).toMatchObject({
    inventoryPage,
    pendingPageId: page.id,
    wipeEpoch: 7,
  });
  expect(fetch.mock.calls[3]?.[0]).toBe(
    `https://gateway.example/sync-state/${encodeURIComponent(sourceId)}/membership-inventory/reconcile`,
  );
  expect(JSON.parse(fetch.mock.calls[3]?.[1].body)).toEqual({
    id: inventoryPage.id,
    pendingPageId: page.id,
    writeEpoch: 7,
  });
});

test("older gateways do not negotiate staged inventory", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: "not found" }, { status: 404 })),
  );
  const client = new HttpGatewayClient("https://gateway.example", "fixture-token");
  expect(await client.getMembershipInventory(sourceId, 7, paramsFingerprint)).toBeUndefined();
});

test.each([
  {},
  { supported: true },
  {
    supported: true,
    generation: "scope",
    current: { id: inventoryPage.id, nextSequence: -1, sealed: false },
  },
  {
    supported: true,
    generation: "scope",
    current: { id: "untrusted-id", nextSequence: 1, sealed: true },
  },
])("malformed capability replies cannot enable staged inventory: %j", async (body) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(body)),
  );
  const client = new HttpGatewayClient("https://gateway.example", "fixture-token");
  await expect(client.getMembershipInventory(sourceId, 7, paramsFingerprint)).rejects.toThrow(
    "invalid membership inventory checkpoint",
  );
});

test("flat document and analytics snapshot transport preserves the same optional factory binding", async () => {
  const fetch = vi.fn().mockImplementation(async () => Response.json({ deleted: 0, ingested: 0 }));
  vi.stubGlobal("fetch", fetch);
  const client = new HttpGatewayClient("https://gateway.example", "fixture-token");
  await client.reconcileSnapshot(
    ProviderId("example:fixture@example.com"),
    sourceId,
    [],
    undefined,
    paramsFingerprint,
  );
  await client.ingestAnalyticsPage({
    sourceId,
    tableName: "fixture_rows",
    records: [],
    presentIds: [],
    snapshotParamsFingerprint: paramsFingerprint,
  });
  expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({
    presentExternalIds: [],
    snapshotParamsFingerprint: paramsFingerprint,
  });
  expect(JSON.parse(fetch.mock.calls[1]?.[1].body)).toMatchObject({
    presentIds: [],
    snapshotParamsFingerprint: paramsFingerprint,
  });
});

test("version checks require a matchingIds attestation and bound supplied source versions", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ existingIds: ["canonical"] }))
    .mockResolvedValueOnce(Response.json({ existingIds: ["canonical"], matchingIds: [] }))
    .mockResolvedValueOnce(
      Response.json({ existingIds: ["canonical"], matchingIds: ["canonical", "unrequested"] }),
    );
  vi.stubGlobal("fetch", fetch);
  const client = new HttpGatewayClient("http://127.0.0.1:17891", "fictional-token");
  const expected = [{ externalId: "canonical", contentHash: "expected-source-hash" }];
  expect(
    await client.checkExistingDocumentVersions(ProviderId("example"), sourceId, expected),
  ).toBeUndefined();
  expect(
    await client.checkExistingDocumentVersions(ProviderId("example"), sourceId, expected),
  ).toEqual([]);
  expect(
    await client.checkExistingDocumentVersions(ProviderId("example"), sourceId, expected),
  ).toEqual(["canonical"]);
  expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({
    providerId: "example",
    sourceId,
    externalIds: ["canonical"],
    expectedContentHashes: expected,
  });
  await expect(
    client.checkExistingDocumentVersions(
      ProviderId("example"),
      sourceId,
      Array.from({ length: 501 }, () => expected[0]!),
    ),
  ).rejects.toThrow("500");
  await expect(
    client.checkExistingDocumentVersions(ProviderId("example"), sourceId, [
      expected[0]!,
      { ...expected[0]!, contentHash: "different" },
    ]),
  ).rejects.toThrow("Conflicting");
});

test.each([400, 404])(
  "older gateway version-check refusal %s supplies no admission proof",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Unsupported optional version check" }, { status })),
    );
    const client = new HttpGatewayClient("http://127.0.0.1:17892", "fictional-token");
    expect(
      await client.checkExistingDocumentVersions(ProviderId("example"), sourceId, [
        { externalId: "canonical", contentHash: "expected-source-hash" },
      ]),
    ).toBeUndefined();
  },
);
