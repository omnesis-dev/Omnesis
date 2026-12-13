// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Request literals and required response fields from the twelve release tags
 * v0.7.0–v0.7.8, v0.8.0–v0.8.1 and v0.9.0. Replay them against today's mounted
 * gateway without importing today's client, request builders or DTOs. A change
 * made on both sides at once must still be visible to this test.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { z } from "zod";
import { Scope } from "@omnesis/types";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { createIndexDatabase, EMBEDDING_DIM, upsertChunks } from "../../indexer/db.js";
import { SearchPipeline } from "../../search/pipeline.js";
import { createServer } from "../../server.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";

function gateway(searchPipeline?: SearchPipeline) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-released-clients-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const db = createFreshTestDatabase(join(dir, "gateway.db"));
  onTestFinished(() => {
    db.close();
  });
  const app = createServer(db, undefined, { searchPipeline });
  return { db, app };
}

test("released collectors can negotiate source contract revision 1 before syncing", async () => {
  // packages/gateway-client/src/source-contract.ts requireGatewaySourceContract
  // and packages/core/src/source-contract-wire.ts assertGatewaySourceContract.
  const { app } = gateway();
  const response = await app.request("/health");
  expect(response.status).toBe(200);
  z.object({
    status: z.literal("ok"),
    capabilities: z.object({
      sourceContract: z.object({ min: z.literal(1), max: z.number().int().positive() }),
    }),
  }).parse(await response.json());
});

test("released CLI resolves the paired identity and its actual grants", async () => {
  // packages/cli/src/commands/whoami.ts WhoAmI and
  // packages/types/src/device.ts defaultScopesForDeviceKind("cli").
  const { app, db } = gateway();
  const device = createDevice(db, { kind: "cli", name: "Fixture terminal" });
  const token = createToken(db, device.id, [Scope("admin"), Scope("read")]);
  const response = await app.request("/whoami", {
    headers: { Authorization: `Bearer ${token.token}` },
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    tokenId: token.id,
    deviceId: device.id,
    deviceName: device.name,
    scopes: expect.arrayContaining(["admin", "read"]),
  });
});

test("released collectors can write and distinguish stored IDs from missing ones", async () => {
  // packages/gateway-client/src/http-gateway-client.ts upsertDocuments without
  // an epoch context, then checkExistingExternalIds, which sends no hashes.
  // packages/source-sdk/src/gateway-client.ts DocumentExistsResponse.existingIds.
  const { app, db } = gateway();
  const device = createDevice(db, { kind: "collector", name: "Fixture collector" });
  const { token } = createToken(db, device.id, [Scope("read"), Scope("write:*")]);
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "omnesis-collector",
      },
      body: JSON.stringify(body),
    });
  const source = { providerId: "fixture", sourceId: "fixture:demo" };
  const write = await post("/documents", {
    documents: [
      {
        ...source,
        externalId: "entry-1",
        title: "Field guide",
        content: "An illustrated guide to lichens",
        contentHash: "fixture-v1",
        metadata: {},
        sourceCreatedAt: "2024-04-01T10:00:00Z",
        sourceUpdatedAt: "2024-04-01T10:00:00Z",
      },
    ],
  });
  expect(write.ok).toBe(true);
  const response = await post("/documents/exists", {
    ...source,
    externalIds: ["entry-1", "entry-2"],
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ existingIds: ["entry-1"] });
});

test("released iOS search gets a decodable hit without requesting graph context", async () => {
  // ios/Sources/Omnesis/Transport/SearchClient.swift search(text:...), SearchResponse
  // and SearchResultItem.init(from:). v0.9.0 adds an optional preview.
  const indexDb = createIndexDatabase(":memory:");
  onTestFinished(() => {
    indexDb.close();
  });
  upsertChunks(indexDb, [
    {
      id: "chunk-1",
      documentId: "document-1",
      chunkIndex: 0,
      content: "An illustrated guide to lichens",
      embedding: new Float32Array(EMBEDDING_DIM),
      sourceId: "fixture:demo",
      documentType: "note",
      title: "Field guide",
      sourceCreatedAt: "2024-04-01T10:00:00Z",
    },
  ]);
  const { app, db } = gateway(new SearchPipeline({ indexDb }));
  const device = createDevice(db, { kind: "ios", name: "Fixture phone" });
  const { token } = createToken(db, device.id, [Scope("read")]);
  const response = await app.request("/search", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ text: "lichens", verbose: true }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    results: [
      {
        documentId: "document-1",
        sourceId: "fixture:demo",
        documentType: "note",
        title: "Field guide",
        sourceCreatedAt: expect.any(String),
        chunkText: expect.stringContaining("lichens"),
        score: expect.any(Number),
      },
    ],
  });
});
