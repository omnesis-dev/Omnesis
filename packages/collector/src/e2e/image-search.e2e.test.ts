// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Image search on a real gateway: two phones host one photo library source and
 * send small copies, a scripted model server embeds them, and searches find
 * photos by what they show. Covers choosing, changing and removing the model,
 * a restart, a model server that goes away, deleting one phone's copies, and the
 * assistant citing a photo it was offered, which is how the owner gets to see it.
 */

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { MultiCollectorHarness } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { runAgentTurn } from "./agent-turn-helpers.js";
import { writePictureCassette } from "./picture-stage.js";
import {
  pictureOf,
  startImageEmbedServer,
  type ImageEmbedServer,
  type Subject,
} from "./image-embed-server.js";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 60_000 });

const PHOTOS = "photos:local";
const WAIT = { timeout: 30_000, interval: 100 };

interface Phone {
  id: string;
  token: string;
}
interface ImageStatus {
  state: string;
  model: string | null;
  images: number;
  embedded: number;
  failed: number;
  bytes: number;
  servingPrevious?: boolean;
}
interface Hit {
  documentId: string;
  title: string;
  imageMatch?: true;
  preview?: { url: string };
}

let harness: MultiCollectorHarness;
let server: ImageEmbedServer;
let iphone: Phone;
let android: Phone;
let cassettes: string;

const call = (path: string, token: string, init?: RequestInit) =>
  fetch(`${harness.gatewayUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });

async function json<T>(path: string, init?: RequestInit, token = harness.bootstrapToken) {
  const response = await call(path, token, init);
  if (!response.ok) throw new Error(`${path} → ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}
const post = <T>(path: string, body: unknown, token?: string) =>
  json<T>(path, { method: "POST", body: JSON.stringify(body) }, token);

async function pair(kind: "ios" | "android"): Promise<Phone> {
  const { pairingCode } = await post<{ pairingCode: string }>("/admin/devices/pair", { kind });
  const paired = await post<{ device: { id: string }; token: string }>("/devices/pair", {
    pairingCode,
    capabilities: {
      platform: kind,
      installId: `fictional-install-${kind}`,
      suggestedName: `Fictional ${kind} phone`,
      hostableSourceTypes: ["photos"],
      pushBasedSourceTypes: ["photos"],
      multiDeviceModes: { photos: "partitioned" },
    },
  });
  const phone = { id: paired.device.id, token: paired.token };
  await post(
    "/devices/sources/bulk-upsert",
    { sources: [{ type: "photos", accountId: "local", enabled: true }] },
    phone.token,
  );
  return phone;
}

/** Push a photo whose text says nothing about its subject, then its small copy. */
async function takePhoto(phone: Phone, externalId: string, subject: Subject): Promise<void> {
  const content = `Photo ${externalId}`;
  await post(
    "/documents",
    {
      documents: [
        {
          providerId: "photos",
          sourceId: PHOTOS,
          externalId,
          title: `IMG_${externalId}`,
          content,
          contentHash: `sha256:${createHash("sha256").update(content).digest("hex")}`,
          metadata: { documentType: "photo" },
          sourceCreatedAt: "2026-05-02T12:00:00.000Z",
          sourceUpdatedAt: "2026-05-02T12:00:00.000Z",
        },
      ],
    },
    phone.token,
  );
  const upload = await call("/documents/preview", phone.token, {
    method: "PUT",
    body: JSON.stringify({
      providerId: "photos",
      sourceId: PHOTOS,
      externalId,
      contentType: "image/jpeg",
      width: 768,
      height: 576,
      capturedAt: "2026-05-02T12:00:00.000Z",
      image: pictureOf(subject).toString("base64"),
    }),
  });
  expect(upload.status, await upload.clone().text()).toBe(200);
}

const imageStatus = async () => (await json<{ imageSearch: ImageStatus }>("/status")).imageSearch;
const reaches = (expected: Partial<ImageStatus>) =>
  vi.waitFor(async () => expect(await imageStatus()).toMatchObject(expected), WAIT);
const assign = (model: string | null) =>
  json("/admin/config", {
    method: "PATCH",
    body: JSON.stringify({ inference: { assignments: { "image-embedder": model } } }),
  });
const search = async (text: string) =>
  (await post<{ results: Hit[] }>("/search", { text })).results;
const byPicture = async (text: string) =>
  (await search(text))
    .filter((hit) => hit.imageMatch)
    .map((hit) => hit.title)
    .sort();
const finds = (text: string, titles: string[]) =>
  vi.waitFor(async () => expect(await byPicture(text)).toEqual(titles), WAIT);

const PICTURE_NOTE = "May show the bicycle you asked about";

describe("image search", () => {
  beforeAll(async () => {
    server = await startImageEmbedServer(["pictures-one", "pictures-two"]);
    cassettes = mkdtempSync(join(tmpdir(), "omnesis-picture-cassettes-"));
    writePictureCassette(cassettes, "1002", PICTURE_NOTE);
    harness = new MultiCollectorHarness({
      labFeatures: ["imageUnderstanding"],
      extraGatewayEnv: { OMNESIS_AGENT_FIXTURE: cassettes },
      gatewayConfig: { inference: { assignments: { agent: "replay" } } },
    });
    await harness.start();
    iphone = await pair("ios");
    android = await pair("android");
    await takePhoto(iphone, "1001", "lighthouse");
    await takePhoto(iphone, "1002", "bicycle");
    // Both phones number their photos alike; they are different photos.
    await takePhoto(android, "1001", "pancakes");
  }, gatewayBootBudgetMs() + 60_000);

  afterAll(async () => {
    await harness?.destroy();
    await server?.close();
    rmSync(cassettes, { recursive: true, force: true });
  }, 15_000);

  test("keeps the copies and embeds nothing until a model is chosen", async () => {
    expect(await imageStatus()).toMatchObject({ state: "off", model: null, images: 3 });
    expect(await byPicture("lighthouse")).toEqual([]);
    expect(server.pictures).toEqual([]);
  });

  test("finds photos by what they show once a model is chosen", async () => {
    await json("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({
        inference: { backends: { vision: { type: "http", url: server.url } } },
      }),
    });
    await assign("vision/pictures-one");
    await reaches({ state: "ready", model: "vision/pictures-one", embedded: 3, failed: 0 });
    await finds("a lighthouse at dusk", ["IMG_1001"]);
    const [hit] = (await search("pancakes for breakfast")).filter((result) => result.imageMatch);
    const image = await call(hit!.preview!.url, harness.bootstrapToken);
    expect(Buffer.from(await image.arrayBuffer())).toEqual(pictureOf("pancakes"));
    expect(await byPicture("reset my password")).toEqual([]);

    const overview = await json<{
      state: string;
      sources: Array<{ sourceId: string; images: number; bytes: number }>;
    }>("/admin/image-search");
    expect(overview).toMatchObject({ state: "ready", images: 3, embedded: 3, remote: false });
    expect(overview.sources).toEqual([
      { sourceId: PHOTOS, images: 3, bytes: expect.any(Number) as number },
    ]);
  });

  test("a search for pictures only leaves out everything else that matches", async () => {
    const content = "The lighthouse tour leaves at nine.";
    await post("/documents", {
      documents: [
        {
          providerId: "notes",
          sourceId: "notes:local",
          externalId: "tour",
          title: "Lighthouse tour",
          content,
          contentHash: `sha256:${createHash("sha256").update(content).digest("hex")}`,
          metadata: { documentType: "note" },
          sourceCreatedAt: "2026-05-02T12:00:00.000Z",
          sourceUpdatedAt: "2026-05-02T12:00:00.000Z",
        },
      ],
    });
    const titles = async (text: string, imagesOnly: boolean) =>
      (await post<{ results: Hit[] }>("/search", { text, imagesOnly })).results
        .map((hit) => hit.title)
        .sort();
    await vi.waitFor(
      async () =>
        expect(await titles("lighthouse", false)).toEqual(["IMG_1001", "Lighthouse tour"]),
      WAIT,
    );
    expect(await titles("lighthouse", true)).toEqual(["IMG_1001"]);
    // Found by its name, not by what it shows.
    expect(await titles("1002", true)).toEqual(["IMG_1002"]);
    expect(await titles("source:notes", true)).toEqual([]);
    expect(await titles("source:photos", true)).toEqual(["IMG_1001", "IMG_1001", "IMG_1002"]);
    expect(await titles("", true)).toEqual(["IMG_1001", "IMG_1001", "IMG_1002"]);
    const wordless = await call("/search", harness.bootstrapToken, {
      method: "POST",
      body: JSON.stringify({ text: "" }),
    });
    expect(wordless.status).toBe(400);
  });

  test("a photo taken later is found without any request", async () => {
    await takePhoto(android, "1003", "tractor");
    await finds("tractor", ["IMG_1003"]);
  });

  test("the assistant cites a photo whose text says nothing, and the client can show it", async () => {
    const { events } = await runAgentTurn(
      { gatewayUrl: harness.gatewayUrl, apiKey: harness.bootstrapToken },
      "Is there a photo of a bicycle?",
    );
    const found = events.find(
      (event) => event.type === "agent.tool.result" && event.payload.toolCallId === "find",
    );
    expect(JSON.stringify(found?.payload)).toContain("cite each picture you mention");

    const citations = events.filter((event) => event.type === "agent.citation");
    expect(citations).toHaveLength(1);
    const [citation] = citations;
    expect(citation!.payload).toMatchObject({ note: PICTURE_NOTE, ref: { title: "IMG_1002" } });
    expect(citation!.payload.quote).toBeUndefined();

    const cited = citation!.payload.documentId as string;
    const { docs } = await post<{ docs: Record<string, { preview?: { url: string } }> }>(
      "/documents/bulk",
      { ids: [cited], summary: true },
    );
    const image = await call(docs[cited]!.preview!.url, harness.bootstrapToken);
    expect(Buffer.from(await image.arrayBuffer())).toEqual(pictureOf("bicycle"));
  });

  test("changing the model embeds the kept copies again while searches keep working", async () => {
    server.pictures.length = 0;
    server.hold(true);
    await assign("vision/pictures-two");
    await reaches({ state: "indexing", model: "vision/pictures-two", servingPrevious: true });
    expect(await byPicture("lighthouse")).toEqual(["IMG_1001"]);
    server.hold(false);
    await reaches({ state: "ready", embedded: 4 });
    expect(new Set(server.pictures)).toEqual(new Set(["pictures-two"]));
    await finds("bicycle", ["IMG_1002"]);
  });

  test("a restart asks the model about no photo again", async () => {
    server.pictures.length = 0;
    await harness.restartGateway();
    await reaches({ state: "ready", embedded: 4 });
    await finds("lighthouse", ["IMG_1001"]);
    expect(server.pictures).toEqual([]);
  });

  test("switched off in Omnesis Lab, photos are found by their text alone, and on again as before", async () => {
    server.pictures.length = 0;
    await harness.setLabFeature("imageUnderstanding", false);
    expect(await imageStatus()).toBeUndefined();
    await finds("lighthouse", []);
    expect((await search("IMG_1001")).map((hit) => hit.title)).toContain("IMG_1001");
    await harness.setLabFeature("imageUnderstanding", true);
    await reaches({ state: "ready", embedded: 4 });
    await finds("lighthouse", ["IMG_1001"]);
    expect(server.pictures).toEqual([]);
  });

  test("the owner can have every photo read again", async () => {
    server.pictures.length = 0;
    expect(
      (await call("/admin/image-search/reembed", harness.bootstrapToken, { method: "POST" }))
        .status,
    ).toBe(202);
    await vi.waitFor(() => expect(server.pictures).toHaveLength(4), WAIT);
    await reaches({ state: "ready", embedded: 4 });
  });

  test("one phone deletes its copies; its photos and the other phone's copies stay", async () => {
    const path = `/documents/previews?sourceId=${encodeURIComponent(PHOTOS)}`;
    expect(await json(path, { method: "DELETE" }, android.token)).toEqual({ deleted: 2 });
    await reaches({ state: "ready", images: 2, embedded: 2 });
    expect(await byPicture("tractor")).toEqual([]);
    expect(await byPicture("lighthouse")).toEqual(["IMG_1001"]);
    expect((await search("1003")).map((hit) => hit.title)).toContain("IMG_1003");
  });

  test("text results still come when the model server is gone, and turning off is quiet", async () => {
    await server.close();
    expect((await search("1002")).map((hit) => hit.title)).toContain("IMG_1002");
    await assign(null);
    await reaches({ state: "off", model: null, images: 2 });
    expect(await byPicture("lighthouse")).toEqual([]);
  });
});
