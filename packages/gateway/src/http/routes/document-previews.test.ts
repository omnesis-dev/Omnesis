// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Endpoint tests for document previews and their life beside their documents.
 *
 * A browser's `write:web` token uploads a page screenshot only while the
 * shared capture policy has screenshots on and still allows the page; a read
 * token gets the bytes back with their type, a private cache policy and an
 * ETag; documents carry a `preview` reference only when one exists; and every
 * way a page leaves the corpus takes its preview with it. All page data is
 * invented.
 */

import { tmpdir } from "node:os";
import { existsSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  AccountId,
  SCOPE_ADMIN,
  SCOPE_READ,
  SCOPE_WRITE_ALL,
  SourceType,
  writeScope,
  SourceId,
} from "@omnesis/types";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { setLabFlag } from "../../lab/store.js";
import { createServer } from "../../server.js";
import { AnalyticsDb } from "../../analytics-db.js";
import { resetOwnedWebDomains } from "../../owned-web-domains.js";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import {
  addSourceMember,
  createSource,
  isSourceCleanupPending,
} from "../../data/repositories/SourceRepository.js";
import { DocumentPreviewStore, MAX_PREVIEW_BYTES } from "../../previews/store.js";
import { setActiveAlgoVersion } from "../../near-dupes/meta.js";
import { createDeclaredPreviewAdmission } from "../../previews/declared-admission.js";
import {
  CollectorDescriptorCache,
  type CollectorDescriptorTransport,
} from "../services/CollectorDescriptorCache.js";
import type { DeviceId, Scope } from "@omnesis/types";
import type Database from "better-sqlite3";

/** Waits until the clock reads a later millisecond than now, so the next timestamp is a later one. */
async function laterMillisecond(): Promise<void> {
  const now = Date.now();
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(now), { interval: 1 });
}

type Db = Database.Database;

let db: Db;
let app: ReturnType<typeof createServer>;
let dbPath: string;
let previewPath: string;
let analyticsPath: string;
let analyticsDb: AnalyticsDb;
let store: DocumentPreviewStore;
let browserToken: string;
let readToken: string;
let adminToken: string;

function cleanupDb(path: string) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    if (existsSync(path + suffix)) unlinkSync(path + suffix);
  }
}

function mintToken(kind: "browser" | "cli", scopes: readonly Scope[]): string {
  const dev = createDevice(db, { name: `test-${randomUUID()}`, kind });
  return createToken(db, dev.id, scopes).token;
}

/**
 * What each connected collector answers `source.descriptors` with; a device
 * absent from the map is not connected, and a pending promise never answers.
 */
const descriptorAnswers = new Map<string, Promise<{ descriptors: unknown[] }>>();

function descriptorCache(): CollectorDescriptorCache {
  const transport = {
    connectionEpoch: (deviceId: string) => (descriptorAnswers.has(deviceId) ? 1 : 0),
    sendCommand: (deviceId: string) => descriptorAnswers.get(deviceId)!,
  } as unknown as CollectorDescriptorTransport;
  return new CollectorDescriptorCache({ wsServer: () => transport, firstAnswerWaitMs: 20 });
}

function call(path: string, token: string | null, init: RequestInit = {}) {
  return app.request(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
}

function webp(size = 64): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  bytes.set(new TextEncoder().encode("RIFF"), 0);
  bytes.set(new TextEncoder().encode("WEBP"), 8);
  for (let i = 12; i < size; i += 1) bytes[i] = i % 251;
  return bytes;
}

function jpeg(size = 64): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size).fill(7);
  bytes.set([0xff, 0xd8, 0xff, 0xe0], 0);
  return bytes;
}

function externalIdFor(url: string): string {
  return `id-${url}`;
}

async function pushPage(url: string) {
  const res = await call("/documents", browserToken, {
    method: "POST",
    body: JSON.stringify({
      documents: [
        {
          providerId: "web",
          sourceId: "web",
          externalId: externalIdFor(url),
          documentType: "webpage",
          title: `Page at ${url}`,
          content: "Invented readable text of a fictional page, long enough to keep.",
          contentHash: `hash-${url}`,
          metadata: { sourceUrl: url },
          sourceCreatedAt: "2026-01-15T10:00:00Z",
          sourceUpdatedAt: "2026-01-15T10:00:00Z",
        },
      ],
    }),
  });
  expect(res.status).toBe(200);
}

function documentIdFor(url: string): string {
  const row = db
    .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
    .get(externalIdFor(url));
  if (!row) throw new Error(`no document for ${url}`);
  return row.id;
}

async function setScreenshots(enabled: boolean) {
  const res = await call("/web-capture-policy/screenshots", browserToken, {
    method: "PUT",
    body: JSON.stringify({ enabled }),
  });
  expect(res.status).toBe(200);
}

function uploadBody(url: string, image = webp(), overrides: Record<string, unknown> = {}) {
  return {
    providerId: "web",
    sourceId: "web",
    externalId: externalIdFor(url),
    contentType: "image/webp",
    width: 1280,
    height: 720,
    capturedAt: "2026-01-15T10:00:05.000Z",
    image: Buffer.from(image).toString("base64"),
    ...overrides,
  };
}

function upload(url: string, image = webp(), overrides: Record<string, unknown> = {}) {
  return call("/documents/preview", browserToken, {
    method: "PUT",
    body: JSON.stringify(uploadBody(url, image, overrides)),
  });
}

/** Turns the experiment on for the rest of the test. */
function understandImages() {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  setLabFlag(db, "imageUnderstanding", true);
}

beforeEach(async () => {
  dbPath = join(tmpdir(), `omnesis-previews-test-${randomUUID()}.db`);
  previewPath = join(tmpdir(), `omnesis-previews-test-${randomUUID()}.previews.db`);
  analyticsPath = join(tmpdir(), `omnesis-previews-test-${randomUUID()}.duckdb`);
  db = createFreshTestDatabase(dbPath);
  store = DocumentPreviewStore.open(previewPath, null);
  analyticsDb = new AnalyticsDb(analyticsPath);
  await analyticsDb.open();
  descriptorAnswers.clear();
  app = createServer(db, undefined, {
    analyticsDb,
    previewStore: store,
    collectorDescriptors: descriptorCache(),
  });
  resetOwnedWebDomains();
  browserToken = mintToken("browser", [writeScope(SourceType("web"))]);
  readToken = mintToken("cli", [SCOPE_READ]);
  adminToken = mintToken("cli", [SCOPE_ADMIN, SCOPE_READ, SCOPE_WRITE_ALL]);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await analyticsDb.close();
  store.close();
  db.close();
  cleanupDb(dbPath);
  cleanupDb(previewPath);
  rmSync(analyticsPath, { force: true });
  rmSync(`${analyticsPath}.wal`, { force: true });
  resetOwnedWebDomains();
});

describe("PUT /documents/preview", () => {
  test("is refused while screenshots are off, and stored once they are on", async () => {
    await pushPage("https://news.example.com/story");
    const refused = await upload("https://news.example.com/story");
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("SCREENSHOTS_DISABLED");
    expect(store.count()).toBe(0);

    await setScreenshots(true);
    const stored = await upload("https://news.example.com/story");
    expect(stored.status).toBe(200);
    const id = documentIdFor("https://news.example.com/story");
    expect(await stored.json()).toEqual({
      stored: true,
      storedAt: expect.any(String),
      preview: {
        url: `/documents/${id}/preview`,
        contentType: "image/webp",
        width: 1280,
        height: 720,
        capturedAt: "2026-01-15T10:00:05.000Z",
      },
    });
    const { storedAt } = store.describe(id)!;
    await laterMillisecond();
    const again = await upload("https://news.example.com/story");
    // The same picture sent again is kept since the first time.
    expect(await again.json()).toMatchObject({ stored: true, storedAt });
  });

  test("keeps one latest preview per document", async () => {
    await setScreenshots(true);
    await pushPage("https://news.example.com/story");
    expect((await upload("https://news.example.com/story", webp(64))).status).toBe(200);
    const replaced = await upload("https://news.example.com/story", jpeg(80), {
      contentType: "image/jpeg",
      width: 800,
      height: 600,
    });
    expect(replaced.status).toBe(200);
    expect(store.count()).toBe(1);
    const meta = store.describe(documentIdFor("https://news.example.com/story"));
    expect(meta).toMatchObject({ contentType: "image/jpeg", width: 800, byteLength: 80 });
  });

  test("refuses a page the policy no longer allows, an unknown page and one deleted for good", async () => {
    await setScreenshots(true);
    await pushPage("https://shop.example/item");
    await pushPage("https://news.example.com/gone");
    await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "shop.example" }),
    });
    const excluded = await upload("https://shop.example/item");
    expect(excluded.status).toBe(409);
    expect(((await excluded.json()) as { code: string }).code).toBe("PREVIEW_NOT_ALLOWED");

    const unknown = await upload("https://news.example.com/never-pushed");
    expect(unknown.status).toBe(404);

    const id = documentIdFor("https://news.example.com/gone");
    expect((await call(`/documents/${id}`, browserToken, { method: "DELETE" })).status).toBe(200);
    const suppressed = await upload("https://news.example.com/gone");
    expect(suppressed.status).toBe(410);
    expect(store.count()).toBe(0);
  });

  test("refuses a paused capture", async () => {
    await setScreenshots(true);
    await pushPage("https://news.example.com/story");
    await call("/web-capture-policy/pause", browserToken, {
      method: "PUT",
      body: JSON.stringify({ until: null }),
    });
    const res = await upload("https://news.example.com/story");
    expect(res.status).toBe(409);
  });

  test("refuses an image of another type, a mislabelled one, an oversize one and bad dimensions", async () => {
    await setScreenshots(true);
    await pushPage("https://news.example.com/story");
    const png = await upload("https://news.example.com/story", webp(), {
      contentType: "image/png",
    });
    expect(png.status).toBe(415);
    const mislabelled = await upload("https://news.example.com/story", jpeg(), {
      contentType: "image/webp",
    });
    expect(mislabelled.status).toBe(415);
    const big = await upload("https://news.example.com/story", webp(MAX_PREVIEW_BYTES + 1));
    expect([400, 413]).toContain(big.status);
    const wide = await upload("https://news.example.com/story", webp(), { width: 0 });
    expect(wide.status).toBe(400);
    expect(store.count()).toBe(0);
  });

  test("refuses a read token and a writer for another source", async () => {
    await setScreenshots(true);
    await pushPage("https://news.example.com/story");
    const otherWriter = mintToken("cli", [writeScope(SourceType("gmail"))]);
    for (const token of [readToken, otherWriter]) {
      const res = await call("/documents/preview", token, {
        method: "PUT",
        body: JSON.stringify(uploadBody("https://news.example.com/story")),
      });
      expect(res.status).toBe(403);
    }
    expect((await call("/documents/preview", null, { method: "PUT", body: "{}" })).status).toBe(
      401,
    );
  });

  test("refuses a source that keeps no previews", async () => {
    const res = await call("/documents/preview", adminToken, {
      method: "PUT",
      body: JSON.stringify(
        uploadBody("https://news.example.com/story", webp(), { sourceId: "gmail:a@example.com" }),
      ),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("PREVIEWS_NOT_ACCEPTED");
  });

  test("is refused with 507 when the gateway is low on disk", async () => {
    await setScreenshots(true);
    await pushPage("https://news.example.com/full-disk");
    // A floor no volume meets: the same guard document ingest applies.
    const lowDisk = createServer(db, dbPath, {
      analyticsDb,
      previewStore: store,
      minFreeDiskMb: 1_000_000_000,
    });
    const res = await lowDisk.request("/documents/preview", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${browserToken}` },
      body: JSON.stringify(uploadBody("https://news.example.com/full-disk")),
    });
    expect(res.status).toBe(507);
    expect(store.count()).toBe(0);
  });

  test("shares the document ingest ceiling per credential for a remote caller", async () => {
    // A malformed body passes the limiter and is refused cheaply after it.
    const malformed = () =>
      call("/documents/preview", browserToken, { method: "PUT", body: "not json" });
    // Held still so the bucket does not refill while the loop runs.
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    for (let i = 0; i < 1_200; i += 1) expect((await malformed()).status).toBe(400);
    const limited = await malformed();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    // Another credential has its own budget.
    const other = mintToken("browser", [writeScope(SourceType("web"))]);
    const fresh = await call("/documents/preview", other, { method: "PUT", body: "not json" });
    expect(fresh.status).toBe(400);
  });

  test("accepts the same upload as multipart form data", async () => {
    await setScreenshots(true);
    await pushPage("https://news.example.com/story");
    const form = new FormData();
    const {
      image: _image,
      contentType: _type,
      ...fields
    } = uploadBody("https://news.example.com/story");
    for (const [key, value] of Object.entries(fields)) form.set(key, String(value));
    form.set("image", new Blob([jpeg()], { type: "image/jpeg" }), "shot.jpg");
    const res = await app.request("/documents/preview", {
      method: "PUT",
      headers: { Authorization: `Bearer ${browserToken}` },
      body: form,
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(store.describe(documentIdFor("https://news.example.com/story"))?.contentType).toBe(
      "image/jpeg",
    );
  });
});

describe("GET /documents/:id/preview", () => {
  test("serves the bytes with their type, a private cache policy and an ETag", async () => {
    await setScreenshots(true);
    await pushPage("https://news.example.com/story");
    const image = webp(96);
    await upload("https://news.example.com/story", image);
    const id = documentIdFor("https://news.example.com/story");

    const res = await call(`/documents/${id}/preview`, readToken);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toMatch(/^private/);
    const etag = res.headers.get("etag");
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(image);

    const again = await call(`/documents/${id}/preview`, readToken, {
      headers: { "If-None-Match": etag! },
    });
    expect(again.status).toBe(304);
  });

  test("is 404 for a document without a preview and for no document", async () => {
    await pushPage("https://news.example.com/story");
    const id = documentIdFor("https://news.example.com/story");
    expect((await call(`/documents/${id}/preview`, readToken)).status).toBe(404);
    expect((await call(`/documents/${randomUUID()}/preview`, readToken)).status).toBe(404);
    expect((await call(`/documents/${id}/preview`, null)).status).toBe(401);
  });
});

describe("the document's preview reference", () => {
  test("GET /documents/:id and the source's recent list carry it only when one exists", async () => {
    await setScreenshots(true);
    await pushPage("https://news.example.com/with");
    await pushPage("https://news.example.com/without");
    await upload("https://news.example.com/with");
    const withId = documentIdFor("https://news.example.com/with");
    const withoutId = documentIdFor("https://news.example.com/without");

    const shown = (await (await call(`/documents/${withId}`, readToken)).json()) as {
      preview?: { url: string };
    };
    expect(shown.preview?.url).toBe(`/documents/${withId}/preview`);
    const bare = (await (await call(`/documents/${withoutId}`, readToken)).json()) as object;
    expect(bare).not.toHaveProperty("preview");

    const recent = (await (await call("/sources/web/recent?limit=10", readToken)).json()) as {
      documents: Array<{ id: string; preview?: unknown }>;
    };
    expect(recent.documents.find((d) => d.id === withId)?.preview).toBeDefined();
    expect(recent.documents.find((d) => d.id === withoutId)).not.toHaveProperty("preview");
  });
});

describe("a preview leaves with its document", () => {
  async function pageWithPreview(url: string): Promise<string> {
    await pushPage(url);
    expect((await upload(url)).status).toBe(200);
    return documentIdFor(url);
  }

  beforeEach(async () => {
    await setScreenshots(true);
  });

  test("on a copy-only delete and on a delete for good", async () => {
    const copy = await pageWithPreview("https://news.example.com/copy");
    const forGood = await pageWithPreview("https://news.example.com/good");
    await call(`/documents/${copy}?tombstone=0`, browserToken, { method: "DELETE" });
    await call(`/documents/${forGood}`, browserToken, { method: "DELETE" });
    expect(store.describe(copy)).toBeNull();
    expect(store.describe(forGood)).toBeNull();
  });

  test("on an excluded domain with purge, leaving other domains' previews", async () => {
    const purged = await pageWithPreview("https://shop.example/item");
    const kept = await pageWithPreview("https://news.example.com/story");
    const res = await call("/web-capture-policy/excluded-domains", browserToken, {
      method: "POST",
      body: JSON.stringify({ domain: "shop.example", purge: true }),
    });
    expect(res.status).toBe(200);
    expect(store.describe(purged)).toBeNull();
    expect(store.describe(kept)).not.toBeNull();
  });

  test("on a whole-source delete", async () => {
    const id = await pageWithPreview("https://news.example.com/story");
    const res = await call("/documents/delete-all/source/web", adminToken, { method: "POST" });
    expect(res.status).toBe(200);
    expect(store.describe(id)).toBeNull();
    expect(store.count()).toBe(0);
  });

  test("on removing the source, through its post-removal sweep", async () => {
    const id = await pageWithPreview("https://news.example.com/story");
    const res = await call("/admin/sources/web", adminToken, { method: "DELETE" });
    expect(res.status, await res.clone().text()).toBe(200);
    const deadline = Date.now() + 10_000;
    while (
      (store.describe(id) !== null || isSourceCleanupPending(db, SourceId("web"))) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(store.describe(id)).toBeNull();
  });

  test("on a pushed tombstone", async () => {
    const id = await pageWithPreview("https://news.example.com/story");
    const res = await call("/documents/delete", browserToken, {
      method: "POST",
      body: JSON.stringify({
        providerId: "web",
        sourceId: "web",
        externalIds: [externalIdFor("https://news.example.com/story")],
      }),
    });
    expect(res.status).toBe(200);
    expect(store.describe(id)).toBeNull();
  });
});

describe("a gateway whose preview store is unavailable", () => {
  test("refuses uploads with a code a client does not retry, and reports screenshots unavailable", async () => {
    const without = createServer(db, undefined, { analyticsDb });
    const send = (path: string, init: RequestInit = {}) =>
      without.request(path, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${browserToken}`,
          ...(init.headers ?? {}),
        },
      });
    await pushPage("https://news.example.com/story");
    const on = await send("/web-capture-policy/screenshots", {
      method: "PUT",
      body: JSON.stringify({ enabled: true }),
    });
    expect(on.status).toBe(200);
    expect(((await on.json()) as { screenshots: unknown }).screenshots).toEqual({
      enabled: false,
      available: false,
    });
    expect(
      ((await (await send("/web-capture-policy")).json()) as { screenshots: unknown }).screenshots,
    ).toEqual({ enabled: false, available: false });

    const upload = await send("/documents/preview", {
      method: "PUT",
      body: JSON.stringify(uploadBody("https://news.example.com/story")),
    });
    expect(upload.status).toBe(409);
    expect(((await upload.json()) as { code: string }).code).toBe("PREVIEWS_UNAVAILABLE");

    const id = documentIdFor("https://news.example.com/story");
    expect(
      (
        await without.request(`/documents/${id}/preview`, {
          headers: { Authorization: `Bearer ${readToken}` },
        })
      ).status,
    ).toBe(404);
  });

  test("a store that fails at runtime costs only the previews", async () => {
    await setScreenshots(true);
    await pushPage("https://news.example.com/story");
    expect((await upload("https://news.example.com/story")).status).toBe(200);
    const id = documentIdFor("https://news.example.com/story");
    store.close();

    const shown = await call(`/documents/${id}`, readToken);
    expect(shown.status).toBe(200);
    expect(await shown.json()).not.toHaveProperty("preview");
    const recent = await call("/sources/web/recent?limit=10", readToken);
    expect(recent.status).toBe(200);
    expect((await call(`/documents/${id}/preview`, readToken)).status).toBe(404);

    const deleted = await call(`/documents/${id}`, browserToken, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(db.prepare("SELECT 1 FROM documents WHERE id = ?").get(id)).toBeUndefined();

    store = DocumentPreviewStore.open(previewPath, null);
  });
});

describe("previews a collector's source declares", () => {
  const PHOTOS = "photos-synth:maya@example.com";
  const PARENT = "chat-1:2026-03-04";
  const CHILD = `${PARENT}/att/a1b2c3d4`;

  function collector(
    descriptors: Array<Record<string, unknown>> | "never",
    multiDeviceModes?: Record<string, "replicated">,
  ) {
    const dev = createDevice(db, {
      name: `collector-${randomUUID()}`,
      kind: "collector",
      capabilities: {
        hostableSourceTypes: [SourceType("photos-synth")],
        memberScopedParams: { "photos-synth": [] },
        ...(multiDeviceModes ? { multiDeviceModes, syncLease: true } : {}),
      },
    });
    descriptorAnswers.set(
      dev.id,
      descriptors === "never" ? new Promise(() => {}) : Promise.resolve({ descriptors }),
    );
    return {
      deviceId: dev.id,
      token: createToken(db, dev.id, [writeScope(SourceType("photos-synth")), SCOPE_READ]).token,
    };
  }

  const declaring = (multiDeviceModes?: Record<string, "replicated">) =>
    collector(
      [
        { id: "photos-synth", name: "Photos", documentPreviews: true },
        { id: "notes-synth", name: "Notes" },
      ],
      multiDeviceModes,
    );

  async function pushDay(token: string) {
    const doc = (externalId: string, title: string) => ({
      providerId: PHOTOS,
      sourceId: PHOTOS,
      externalId,
      title,
      content: `${title}, an invented record for preview tests.`,
      contentHash: `hash-${externalId}`,
      metadata: {},
      sourceCreatedAt: "2026-03-04T08:12:00Z",
      sourceUpdatedAt: "2026-03-04T08:12:00Z",
    });
    const res = await call("/documents", token, {
      method: "POST",
      body: JSON.stringify({
        documents: [doc(PARENT, "A day of messages"), doc(CHILD, "Photo sent by Maya Reeves")],
      }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  }

  function uploadAs(token: string, externalId = CHILD) {
    const form = new FormData();
    form.set("providerId", PHOTOS);
    form.set("sourceId", PHOTOS);
    form.set("externalId", externalId);
    form.set("width", "512");
    form.set("height", "384");
    form.set("capturedAt", "2026-03-04T08:13:00.000Z");
    form.set("image", new Blob([jpeg(96)], { type: "image/jpeg" }), "preview.jpg");
    return app.request("/documents/preview", {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
  }

  function idOf(externalId: string): string {
    return db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE external_id = ?")
      .get(externalId)!.id;
  }

  test("are stored and carried on the document and in its parent's attachments", async () => {
    const mac = declaring();
    await pushDay(mac.token);
    const stored = await uploadAs(mac.token);
    expect(stored.status, await stored.clone().text()).toBe(200);
    const childId = idOf(CHILD);
    expect(store.describe(childId)).toMatchObject({ contentType: "image/jpeg", width: 512 });

    const shown = (await (await call(`/documents/${childId}`, readToken)).json()) as {
      preview?: { url: string };
    };
    expect(shown.preview?.url).toBe(`/documents/${childId}/preview`);

    const attachments = (await (
      await call(`/documents/${idOf(PARENT)}/attachments`, readToken)
    ).json()) as { attachments: Array<{ id: string; preview?: { url: string; width: number } }> };
    expect(attachments.attachments).toHaveLength(1);
    expect(attachments.attachments[0]).toMatchObject({
      id: childId,
      preview: { url: `/documents/${childId}/preview`, width: 512 },
    });
  });

  test("an attachment without a preview carries none", async () => {
    const mac = declaring();
    await pushDay(mac.token);
    const attachments = (await (
      await call(`/documents/${idOf(PARENT)}/attachments`, readToken)
    ).json()) as { attachments: Array<Record<string, unknown>> };
    expect(attachments.attachments[0]).not.toHaveProperty("preview");
  });

  test("are refused from a collector whose descriptors do not declare them", async () => {
    const mac = declaring();
    await pushDay(mac.token);
    const other = collector([{ id: "photos-synth", name: "Photos" }]);
    const res = await uploadAs(other.token);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("PREVIEWS_NOT_ACCEPTED");
    expect(store.count()).toBe(0);
  });

  test("are refused from a collector that does not host a shared source", async () => {
    const replicated = { "photos-synth": "replicated" } as const;
    const owner = declaring(replicated);
    const source = createSource(db, {
      type: SourceType("photos-synth"),
      accountId: AccountId("maya@example.com"),
      deviceId: owner.deviceId,
      multiDeviceMode: "replicated",
    });
    expect(source.id).toBe(PHOTOS);
    await pushDay(owner.token);
    const outsider = declaring(replicated);
    const refused = await uploadAs(outsider.token);
    expect(refused.status).toBe(403);
    expect(store.count()).toBe(0);
    expect((await uploadAs(owner.token)).status).toBe(200);
  });

  test("are refused from a device that is not a collector", async () => {
    const mac = declaring();
    await pushDay(mac.token);
    const cli = mintToken("cli", [writeScope(SourceType("photos-synth"))]);
    const res = await uploadAs(cli);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("PREVIEWS_NOT_ACCEPTED");
  });

  test("wait, retriably, for a collector whose descriptors have not arrived", async () => {
    const mac = declaring();
    await pushDay(mac.token);
    const slow = collector("never");
    const res = await uploadAs(slow.token);
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect(((await res.json()) as { code: string }).code).toBe("PREVIEW_ADMISSION_PENDING");
    expect(store.count()).toBe(0);
  });

  test("are 404 for a document not pushed yet", async () => {
    const mac = declaring();
    await pushDay(mac.token);
    const res = await uploadAs(mac.token, `${PARENT}/att/not-yet`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe("PREVIEW_DOCUMENT_NOT_FOUND");
  });

  test("the admission refuses no device and an unknown source, and waits on a silent collector", async () => {
    const mac = declaring();
    await pushDay(mac.token);
    const slow = collector("never");
    const admission = createDeclaredPreviewAdmission({
      db,
      descriptors: descriptorCache(),
      imageUnderstanding: () => false,
      attachmentPreviews: () => undefined,
    });
    expect(await admission.check(PHOTOS, null)).toBe("not-declared");
    expect(await admission.check(PHOTOS, undefined)).toBe("not-declared");
    expect(await admission.check("unknown-synth:x", mac.deviceId as DeviceId)).toBe("not-declared");
    expect(await admission.check(PHOTOS, mac.deviceId as DeviceId)).toBe("accepted");
    expect(await admission.check(PHOTOS, slow.deviceId as DeviceId)).toBe("pending");
    // A source that saves previews of its own accord goes on showing them.
    expect(admission.hides(PHOTOS)).toBe(false);
  });
});

describe("previews of a source's attachments", () => {
  const MAIL = "mail-synth:maya@example.com";
  const described = (fields: Record<string, unknown>) => {
    const dev = createDevice(db, {
      name: `collector-${randomUUID()}`,
      kind: "collector",
      capabilities: { hostableSourceTypes: [SourceType("mail-synth")] },
    });
    createSource(db, {
      type: SourceType("mail-synth"),
      accountId: AccountId("maya@example.com"),
      deviceId: dev.id,
    });
    const descriptors = [{ id: "mail-synth", name: "Mail", ...fields }] as never;
    return {
      deviceId: dev.id,
      admission: (setting: boolean | undefined, imageUnderstanding = false) =>
        createDeclaredPreviewAdmission({
          db,
          descriptors: {
            descriptorsFor: () => Promise.resolve(descriptors),
            allLastReported: () => new Map([[dev.id, descriptors]]),
          },
          imageUnderstanding: () => imageUnderstanding,
          attachmentPreviews: () => setting,
        }),
    };
  };

  test("are accepted without Image Understanding, and shown once the owner decided", async () => {
    const { deviceId, admission } = described({ attachmentPreviews: true, pictureCopies: true });
    expect(await admission(true).check(MAIL, deviceId)).toBe("accepted");
    expect(admission(true).hides(MAIL)).toBe(false);
    // Turned off again, the saved ones stay in view.
    expect(admission(false).hides(MAIL)).toBe(false);
    // Never asked for: what the experiment left stays out of sight.
    expect(admission(undefined).hides(MAIL)).toBe(true);
    expect(admission(undefined, true).hides(MAIL)).toBe(false);
  });

  test("change nothing for a collector that does not know the setting", async () => {
    const { deviceId, admission } = described({ pictureCopies: true });
    expect(await admission(true).check(MAIL, deviceId)).toBe("not-declared");
    expect(admission(true).hides(MAIL)).toBe(true);
  });
});

describe("small copies from a phone", () => {
  beforeEach(understandImages);

  const PHOTOS = "phone-photos:local";

  function phone(kind: "ios" | "android" = "ios") {
    const dev = createDevice(db, {
      name: `phone-${randomUUID()}`,
      kind,
      capabilities: {
        hostableSourceTypes: [SourceType("phone-photos")],
        memberScopedParams: { "phone-photos": [] },
        multiDeviceModes: { "phone-photos": "partitioned" },
      },
    });
    return {
      deviceId: dev.id,
      token: createToken(db, dev.id, [writeScope(SourceType("phone-photos"))]).token,
    };
  }

  function host(owner: DeviceId, members: DeviceId[] = []) {
    const source = createSource(db, {
      type: SourceType("phone-photos"),
      accountId: AccountId("local"),
      deviceId: owner,
      multiDeviceMode: "partitioned",
    });
    for (const member of members) addSourceMember(db, source.id, member);
  }

  async function pushPhoto(token: string, externalId: string) {
    const res = await call("/documents", token, {
      method: "POST",
      body: JSON.stringify({
        documents: [
          {
            providerId: PHOTOS,
            sourceId: PHOTOS,
            externalId,
            title: "Photo",
            content: "An invented photo of a lighthouse.",
            contentHash: `hash-${externalId}`,
            metadata: {},
            sourceCreatedAt: "2026-03-04T08:12:00Z",
            sourceUpdatedAt: "2026-03-04T08:12:00Z",
          },
        ],
      }),
    });
    expect(res.status, await res.clone().text()).toBe(200);
  }

  const uploadPhoto = (token: string, externalId: string) =>
    call("/documents/preview", token, {
      method: "PUT",
      body: JSON.stringify({
        providerId: PHOTOS,
        sourceId: PHOTOS,
        externalId,
        contentType: "image/jpeg",
        width: 768,
        height: 576,
        capturedAt: "2026-03-04T08:12:00.000Z",
        image: Buffer.from(jpeg(96)).toString("base64"),
      }),
    });

  const erase = (token: string) =>
    call(`/documents/previews?sourceId=${encodeURIComponent(PHOTOS)}`, token, { method: "DELETE" });

  test.each(["ios", "android"] as const)(
    "are kept for an %s phone that hosts the source",
    async (kind) => {
      const mine = phone(kind);
      host(mine.deviceId);
      await pushPhoto(mine.token, "p1");
      const res = await uploadPhoto(mine.token, "p1");
      expect(res.status, await res.clone().text()).toBe(200);
      expect(store.count()).toBe(1);
    },
  );

  test("are refused while Image Understanding is off, as from a gateway without it", async () => {
    setLabFlag(db, "imageUnderstanding", false);
    const dev = phone();
    host(dev.deviceId);
    await pushPhoto(dev.token, "p1");
    const refused = await uploadPhoto(dev.token, "p1");
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("PREVIEWS_NOT_ACCEPTED");
  });

  test("are kept unseen while Image Understanding is off", async () => {
    const dev = phone();
    host(dev.deviceId);
    await pushPhoto(dev.token, "p1");
    expect((await uploadPhoto(dev.token, "p1")).status).toBe(200);
    const id = db.prepare("SELECT id FROM documents").pluck().get() as string;
    const shown = async () => (await call(`/documents/${id}`, readToken)).json();
    expect(await shown()).toHaveProperty("preview");
    setLabFlag(db, "imageUnderstanding", false);
    expect(await shown()).not.toHaveProperty("preview");
    expect(store.count()).toBe(1);
    setLabFlag(db, "imageUnderstanding", true);
    expect(await shown()).toHaveProperty("preview");
  });

  test("are refused from a phone that does not host the source", async () => {
    const mine = phone();
    host(mine.deviceId);
    await pushPhoto(mine.token, "p1");
    const res = await uploadPhoto(phone().token, "p1");
    expect(res.status).toBe(403);
    expect(store.count()).toBe(0);
  });

  test("a phone deletes its own copies and keeps its photos and another phone's copies", async () => {
    const mine = phone();
    const partner = phone("android");
    host(mine.deviceId, [partner.deviceId]);
    for (const device of [mine, partner]) {
      await pushPhoto(device.token, "p1");
      await pushPhoto(device.token, "p2");
      expect((await uploadPhoto(device.token, "p1")).status).toBe(200);
      expect((await uploadPhoto(device.token, "p2")).status).toBe(200);
    }
    expect(store.count()).toBe(4);
    const res = await erase(mine.token);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({ deleted: 2 });
    expect(store.count()).toBe(2);
    expect(db.prepare("SELECT COUNT(*) AS n FROM documents").get()).toEqual({ n: 4 });

    expect((await erase(phone().token)).status).toBe(403);
    expect((await erase(readToken)).status).toBe(403);
    expect(store.count()).toBe(2);

    expect(await (await erase(adminToken)).json()).toEqual({ deleted: 2 });
    expect(store.count()).toBe(0);
  });

  test("come with a bulk read, so an answer's sources can show them", async () => {
    const mine = phone();
    host(mine.deviceId);
    await pushPhoto(mine.token, "p1");
    await pushPhoto(mine.token, "p2");
    await uploadPhoto(mine.token, "p1");
    const ids = db
      .prepare<[], { id: string }>("SELECT id FROM documents ORDER BY external_id")
      .all()
      .map((row) => row.id);
    const res = await call("/documents/bulk", readToken, {
      method: "POST",
      body: JSON.stringify({ ids, summary: true }),
    });
    const { docs } = (await res.json()) as { docs: Record<string, { preview?: { url: string } }> };
    expect(docs[ids[0]!]!.preview?.url).toBe(`/documents/${ids[0]}/preview`);
    expect(docs[ids[1]!]).not.toHaveProperty("preview");
  });
});

describe("rows that name another document", () => {
  beforeEach(understandImages);

  const plain = "https://news.example.com/no-copy";
  const pictured = "https://news.example.com/story";

  beforeEach(async () => {
    await setScreenshots(true);
    await pushPage(plain);
    await pushPage(pictured);
    expect((await upload(pictured)).status).toBe(200);
  });

  const read = async <T>(path: string) => {
    const res = await call(path, readToken);
    expect(res.status).toBe(200);
    return (await res.json()) as T;
  };
  type Row = { preview?: { url: string } };

  test("links carry the preview of the document they lead to, in each direction", async () => {
    const from = documentIdFor(plain);
    const to = documentIdFor(pictured);
    const insert = db.prepare(
      `INSERT INTO document_links (source_doc_id, target_doc_id, link_type, raw_target, normalized_target, created_at)
       VALUES (?, ?, 'url', ?, ?, 0)`,
    );
    insert.run(from, to, pictured, pictured);
    insert.run(from, null, "https://elsewhere.example.org/", "https://elsewhere.example.org/");
    insert.run(to, from, plain, plain);

    const url = `/documents/${to}/preview`;
    const refs = await read<{ outbound: Row[]; inbound: Row[] }>(`/documents/${from}/refs`);
    expect(refs.outbound.map((row) => row.preview?.url)).toEqual([url, undefined]);
    expect(refs.inbound.map((row) => row.preview?.url)).toEqual([url]);
    const page = await read<{ items: Row[] }>(`/documents/${from}/refs/outbound`);
    expect(page.items.map((row) => row.preview?.url)).toEqual([url, undefined]);
    const back = await read<{ items: Row[] }>(`/documents/${to}/refs/inbound`);
    expect(back.items).toHaveLength(1);
    expect(back.items[0]).not.toHaveProperty("preview");
  });

  test("similar documents carry theirs", async () => {
    const [a, b] = [documentIdFor(plain), documentIdFor(pictured)].sort() as [string, string];
    setActiveAlgoVersion(db, "v1");
    db.prepare(
      `INSERT INTO near_dup_edges (doc_a, doc_b, algo_version, jaccard,
         pair_unique_df2, pair_unique_df5, containment_min, gate_family, computed_at)
       VALUES (?, ?, 'v1', 0.9, 5, 10, 0.95, 'web', 0)`,
    ).run(a, b);
    const near = await read<{ edges: Row[] }>(`/documents/${documentIdFor(plain)}/near-dupes`);
    expect(near.edges.map((row) => row.preview?.url)).toEqual([
      `/documents/${documentIdFor(pictured)}/preview`,
    ]);
    const other = await read<{ edges: Row[] }>(`/documents/${documentIdFor(pictured)}/near-dupes`);
    expect(other.edges[0]).not.toHaveProperty("preview");
  });
});
