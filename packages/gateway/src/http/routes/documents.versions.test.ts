// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import Database from "better-sqlite3";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";
import { DeviceId, SCOPE_READ, type DocumentInput } from "@omnesis/types";
import { createDatabase, upsertDocuments } from "../../db.js";
import { DOCUMENT_VERSION_READS } from "../../data/document-version-reads.js";
import { directReadPort } from "../../scheduler/read-port.js";
import { IO_READS } from "../../scheduler/io-read-ports.js";
import { DocumentService } from "../services/DocumentService.js";
import { errorResponse, HttpError } from "../errors.js";
import { strictRoute } from "../scope.js";
import { mountDocumentCoreRoutes, type DocumentRoutesDeps } from "./documents.js";
import type { AppEnv } from "./types.js";

const databases: Database.Database[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const db of databases.splice(0)) db.close();
});
function fixture(supported = true, readable = true) {
  const db = new Database(":memory:");
  databases.push(db);
  db.exec(`CREATE TABLE documents(provider_id TEXT, source_id TEXT, stream_id TEXT,
    external_id TEXT, content_hash TEXT, content TEXT,
    UNIQUE(provider_id,source_id,external_id,stream_id));
    CREATE TABLE removed_documents(provider_id TEXT,source_id TEXT,external_id TEXT,stream_id TEXT,
    PRIMARY KEY(provider_id,source_id,external_id,stream_id));`);
  const read = vi.fn(directReadPort(DOCUMENT_VERSION_READS, db).documentVersions);
  const service = new DocumentService({
    db,
    ioGate: supported ? { documentVersions: read } : undefined,
  } as any);
  const app = strictRoute(new Hono<AppEnv>());
  app.onError((error, c) =>
    error instanceof HttpError ? errorResponse(c, error) : c.json({ error: error.message }, 500),
  );
  app.use("*", async (c, next) => {
    c.set("auth", {
      authMethod: "bearer",
      deviceId: DeviceId("22222222-2222-4222-8222-222222222222"),
      tokenId: null,
      scopes: readable ? [SCOPE_READ] : [],
    });
    await next();
  });
  const streamFor = vi.fn(
    (_source: string, auth: AppEnv["Variables"]["auth"]) => auth.deviceId ?? "",
  );
  mountDocumentCoreRoutes(app, {
    db,
    documentService: service,
    sourceService: { streamFor },
  } as unknown as DocumentRoutesDeps);
  const seed = (
    id: string,
    hash = "opaque:version/1",
    provider = "fixture",
    source = "fixture:one",
    stream = "22222222-2222-4222-8222-222222222222",
  ) =>
    db
      .prepare("INSERT OR REPLACE INTO documents VALUES(?,?,?,?,?,?)")
      .run(provider, source, stream, id, hash, "body must not be selected");
  const request = (extra: Record<string, unknown> = {}) =>
    app.request("/documents/exists", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        providerId: "fixture",
        sourceId: "fixture:one",
        externalIds: ["held"],
        ...extra,
      }),
    });
  return { db, read, seed, request, streamFor };
}

test("existing older body is not proof of the requested replacement version; exact stored opaque hash is", async () => {
  const f = fixture();
  f.seed("held");
  const expectedContentHashes = [{ externalId: "held", contentHash: "opaque:replacement/2" }];
  expect(await (await f.request({ expectedContentHashes })).json()).toEqual({
    existingIds: ["held"],
    matchingIds: [],
  });
  f.seed("held", "opaque:replacement/2");
  expect(await (await f.request({ expectedContentHashes })).json()).toEqual({
    existingIds: ["held"],
    matchingIds: ["held"],
  });
  expect(f.streamFor).toHaveBeenCalledWith(
    "fixture:one",
    expect.objectContaining({ deviceId: "22222222-2222-4222-8222-222222222222" }),
  );
});

test("version proof excludes another provider, source, authenticated stream and permanently suppressed rows", async () => {
  const f = fixture();
  f.seed("other-provider", undefined, "other");
  f.seed("other-source", undefined, undefined, "fixture:two");
  f.seed("other-stream", undefined, undefined, undefined, "sibling");
  f.seed("suppressed");
  f.db
    .prepare(
      "INSERT INTO removed_documents VALUES('fixture','fixture:one','suppressed','22222222-2222-4222-8222-222222222222')",
    )
    .run();
  const externalIds = ["other-provider", "other-source", "other-stream", "suppressed", "missing"];
  const response = await f.request({
    externalIds,
    streamId: "sibling",
    expectedContentHashes: externalIds.map((externalId) => ({
      externalId,
      contentHash: "opaque:version/1",
    })),
  });
  expect(await response.json()).toEqual({ existingIds: ["suppressed"], matchingIds: [] });
});

test("legacy ID-only limits and replies remain unchanged; unsupported matching never invents proof", async () => {
  const f = fixture(false);
  f.seed("held");
  const externalIds = ["held", ...Array.from({ length: 501 }, (_, i) => `missing-${i}`)];
  expect(await (await f.request({ externalIds })).json()).toEqual({ existingIds: ["held"] });
  expect(
    await (
      await f.request({
        expectedContentHashes: [{ externalId: "held", contentHash: "opaque:version/1" }],
      })
    ).json(),
  ).toEqual({ existingIds: ["held"] });
  expect(f.read).not.toHaveBeenCalled();
});

test("new matching mode enforces both bounds, requested IDs and unambiguous versions before dispatch", async () => {
  const f = fixture();
  const pair = { externalId: "held", contentHash: "hash" };
  for (const body of [
    { externalIds: Array(501).fill("held"), expectedContentHashes: [pair] },
    { expectedContentHashes: Array(501).fill(pair) },
    { expectedContentHashes: [{ ...pair, externalId: "unrequested" }] },
    { expectedContentHashes: [pair, { ...pair, contentHash: "different" }] },
    { expectedContentHashes: [{ ...pair, contentHash: "" }] },
  ])
    expect((await f.request(body)).status).toBe(400);
  expect(f.read).not.toHaveBeenCalled();
});

test("bounded IO port handles 500 IDs without selecting bodies and deduplicates identical expectations", async () => {
  const f = fixture();
  f.seed("held");
  const prepare = vi.spyOn(f.db, "prepare");
  const externalIds = ["held", ...Array.from({ length: 499 }, (_, i) => `missing-${i}`)];
  const pair = { externalId: "held", contentHash: "opaque:version/1" };
  expect(
    await (await f.request({ externalIds, expectedContentHashes: [pair, pair] })).json(),
  ).toEqual({ existingIds: ["held"], matchingIds: ["held"] });
  expect(f.read).toHaveBeenCalledTimes(10);
  for (const call of f.read.mock.calls) expect(call[2].length).toBeLessThanOrEqual(50);
  for (const [sql] of prepare.mock.calls) {
    expect(sql).toContain("d.content_hash");
    expect(sql).not.toMatch(/\bd\.content\b|SELECT\s+\*/i);
  }
  expect(IO_READS.documentVersions).toBe(DOCUMENT_VERSION_READS.documentVersions);
});

test("supported empty lookup returns explicit empty proof; read scope remains mandatory", async () => {
  const f = fixture();
  expect(await (await f.request({ externalIds: [], expectedContentHashes: [] })).json()).toEqual({
    existingIds: [],
    matchingIds: [],
  });
  expect(f.read).not.toHaveBeenCalled();
  const denied = fixture(true, false);
  expect((await denied.request({ expectedContentHashes: [] })).status).toBe(403);
  expect(denied.read).not.toHaveBeenCalled();
});

test("real storage retains the source hash verbatim and uses indexed requested-ID metadata reads", () => {
  const db = createDatabase(":memory:");
  databases.push(db);
  const input = {
    providerId: "fixture",
    sourceId: "fixture:one",
    externalId: "actual",
    title: "Fictional file",
    content: "A fictional document body",
    contentHash: "opaque-source-version:17",
    metadata: {},
    sourceCreatedAt: "2024-01-01T00:00:00Z",
    sourceUpdatedAt: "2024-01-01T00:00:00Z",
  } as unknown as DocumentInput;
  upsertDocuments(db, [input]);
  const prepare = vi.spyOn(db, "prepare");
  expect(
    DOCUMENT_VERSION_READS.documentVersions(
      db,
      "fixture",
      "fixture:one",
      ["actual"],
      [{ externalId: "actual", contentHash: "opaque-source-version:17" }],
      "",
    ),
  ).toEqual({ existingIds: ["actual"], matchingIds: ["actual"] });
  const sql = prepare.mock.calls[0]![0];
  prepare.mockRestore();
  const plan = db
    .prepare<unknown[], { detail: string }>(`EXPLAIN QUERY PLAN ${sql}`)
    .all("fixture", "fixture:one", "", "actual")
    .map((row) => row.detail);
  expect(plan.some((detail) => /SEARCH d USING INDEX/.test(detail))).toBe(true);
  expect(plan.some((detail) => /SEARCH r USING COVERING INDEX/.test(detail))).toBe(true);
  expect(plan.some((detail) => /SCAN [dr]\b/.test(detail))).toBe(false);
});
