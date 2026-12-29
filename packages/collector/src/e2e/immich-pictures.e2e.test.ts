// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The pictures of an Immich library, from the photo server to the search
 * result: the real Immich source behind a real collector, over the simulated
 * Immich server, with a scripted model that describes pictures.
 *
 * Added as it comes, the source reads text only and asks Immich for no
 * picture. Once the owner turns copies on, a new photo gets one by itself and
 * those from before are offered; including them copies, describes and finds
 * them. Keeping the photos from the description model leaves the copies as
 * they are. With image understanding off again, a new photo is text only.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { writeProviderAccountCredentials } from "@omnesis/core";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import { buildImmichProvider, type ImmichAsset } from "@omnesis/provider-immich";
import { SimulatedImmich } from "@omnesis/provider-immich/testing";
import { SourceType, type ContentPassStatus, type ResyncContentSupport } from "@omnesis/types";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { createCommandDispatch } from "../ws-command-dispatch.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { colourOf } from "./image-embed-server.js";
import { MultiCollectorHarness } from "./multi-collector-harness.js";
import type { AddressInfo } from "node:net";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 60_000 });

const WAIT = { timeout: 30_000, interval: 100 };
const ACCOUNT = "maya.reeves@example.com";
const SOURCE_ID = `immich:${ACCOUNT}`;
const USER_ID = "8a1d2c3e-0000-4000-8000-00000000a001";
const DESCRIPTIONS = {
  blue: "A turquoise kayak rests on a pebble shore.",
  yellow: "A brass telescope points at a cloudy sky.",
};

const assetId = (n: number) => `5c3f4e5a-0000-4000-8000-00000000c00${n}`;

function asset(n: number): ImmichAsset {
  return {
    id: assetId(n),
    ownerId: USER_ID,
    type: "IMAGE",
    originalFileName: `IMG_000${n}.HEIC`,
    fileCreatedAt: `2026-05-0${n}T09:00:00.000Z`,
    updatedAt: `2026-05-0${n}T10:00:00.000Z`,
    visibility: "timeline",
    checksum: `checksum-${n}`,
    thumbhash: `thumbhash-${n}`,
  };
}

const photo = (background: string) =>
  sharp({ create: { width: 1440, height: 1080, channels: 3, background } })
    .jpeg()
    .toBuffer();

/** Answers the gateway's check of the model, and says what a photo shows by its main colour. */
async function startVisionServer() {
  let photosSeen = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => void respond());
    const respond = async () => {
      const send = (body: unknown) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET") return send({ data: [{ id: "sees", object: "model" }] });
      const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as {
        messages: Array<{ content: Array<{ image_url?: { url: string } }> }>;
      };
      const { url } = messages[0]!.content.find((part) => part.image_url)!.image_url!;
      const bytes = Buffer.from(url.split(",")[1]!, "base64");
      let answer: string;
      if (url.startsWith("data:image/png")) {
        answer = colourOf(bytes);
      } else {
        photosSeen += 1;
        const [red, , blue] = (await sharp(bytes).stats()).channels;
        answer = blue!.mean > red!.mean ? DESCRIPTIONS.blue : DESCRIPTIONS.yellow;
      }
      send({
        choices: [{ message: { content: answer }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      });
    };
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    photosSeen: () => photosSeen,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface Stored {
  id: string;
  title: string;
  caption?: { text: string };
  preview?: { url: string };
}

describe("the pictures of an Immich library", () => {
  let harness: MultiCollectorHarness;
  let scratch: string;
  let vision: Awaited<ReturnType<typeof startVisionServer>>;
  let engine: SyncEngine;
  let ws: GatewayWsClient;
  const immich = new SimulatedImmich({
    users: [{ id: USER_ID, email: ACCOUNT, name: "Maya Reeves" }],
    keys: [
      {
        key: "invented-key",
        userId: USER_ID,
        permissions: ["asset.read", "album.read", "user.read", "asset.view"],
      },
    ],
    assets: [asset(1), asset(2)],
  });
  const definition = buildImmichProvider({ fetchImpl: immich.fetch });
  const descriptors = extractDescriptors(definition);

  const send = <T>(method: string, path: string, body: unknown) =>
    harness.json<T>(path, { method, body: JSON.stringify(body) });
  const source = () => `/admin/sources/${encodeURIComponent(SOURCE_ID)}`;
  const listed = async () =>
    (
      await harness.json<{
        items: Array<{
          id: string;
          contentPasses?: ContentPassStatus[];
          resyncContents?: ResyncContentSupport[];
        }>;
      }>("/admin/sources")
    ).items.find(({ id }) => id === SOURCE_ID)!;
  /** The stored photos by asset number. */
  const stored = async (): Promise<Map<number, Stored>> => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    const rows = db
      .prepare<[string], { id: string; external_id: string }>(
        "SELECT id, external_id FROM documents WHERE source_id = ? ORDER BY external_id",
      )
      .all(SOURCE_ID);
    db.close();
    return new Map(
      await Promise.all(
        rows.map(
          async ({ id, external_id }) =>
            [
              Number(external_id.slice(-1)),
              await harness.json<Stored>(`/documents/${id}`),
            ] as const,
        ),
      ),
    );
  };
  const picturesAsked = () => immich.calls.filter(({ path }) => path.includes("/thumbnail")).length;
  const sync = () => engine.syncSource(engine.getSourcesById(SOURCE_ID)[0]!);

  const startCollector = async (deviceToken: string): Promise<void> => {
    const configDir = join(scratch, "collector-config");
    await writeProviderAccountCredentials(
      "immich",
      ACCOUNT,
      { base_url: "http://immich.example.com:2283", api_key: "invented-key", user_id: USER_ID },
      configDir,
    );
    const gateway = new HttpGatewayClient(harness.gatewayUrl, deviceToken);
    engine = new SyncEngine(gateway);
    const manager = new SourceManager(
      engine,
      gateway,
      { sources: {}, defaultSyncInterval: "999999s" },
      { definitions: [definition], descriptors, configDir },
    );
    const commands = createCommandDispatch();
    const merge = async (
      added: Parameters<typeof manager.applySourcesSnapshot>[0][number] | null | undefined,
    ) => {
      if (added) await manager.applySourcesSnapshot([added], { merge: true });
      return { ok: true, applied: Boolean(added) };
    };
    commands.register("sources.snapshot", async ({ sources, lab }) => {
      await manager.setImageUnderstanding(lab?.imageUnderstanding === true);
      await manager.applySourcesSnapshot(sources);
      return { ok: true, applied: sources.length };
    });
    commands.register("source.added", ({ source: added }) => merge(added));
    commands.register("source.updated", ({ source: updated }) => merge(updated));
    commands.register("source.sync", ({ sourceId, restart }) => {
      const result = engine.triggerSync(sourceId, { restart: restart === true });
      return {
        ok: !result.error,
        triggered: result.triggered.length,
        skipped: result.skipped.length,
        disabled: result.disabled.length,
        restarting: result.restarting.length,
      };
    });
    ws = new GatewayWsClient(harness.gatewayUrl, deviceToken, {
      capabilities: {
        hostname: "photo-host.example.com",
        platform: "linux",
        hostableSourceTypes: [SourceType("immich")],
        sourceSettings: true,
        memberScopedParams: { immich: [] },
        resyncContents: Object.fromEntries(
          descriptors.map((d) => [d.id, [...(d.resyncContents ?? [])]]),
        ),
      },
    });
    const sourceHandlers = createSourceWsHandlers({
      sourceManager: manager,
      gateway,
      emitEvent: (type, payload) => ws.emitEvent(type, payload),
    });
    ws.onCommand(async (command) => {
      const handled = sourceHandlers.handle(command) ?? commands.handle(command);
      if (handled === undefined) throw new Error(`Unhandled collector command ${command.type}`);
      return handled;
    });
    ws.connect();
    await vi.waitFor(() => expect(ws.isAuthenticated()).toBe(true), WAIT);
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-immich-pictures-e2e-"));
    immich.pictures.set(assetId(1), await photo("#3a9ac4"));
    immich.pictures.set(assetId(2), await photo("#c49a3a"));
    immich.pictures.set(assetId(3), await photo("#3a9ac4"));
    immich.pictures.set(assetId(4), await photo("#3a9ac4"));
    immich.pictures.set(assetId(5), await photo("#c49a3a"));
    vision = await startVisionServer();
    harness = new MultiCollectorHarness({ labFeatures: ["imageUnderstanding"] });
    await harness.start();
    await send("PATCH", "/admin/config", {
      inference: { backends: { vision: { type: "http", url: vision.url } } },
    });
    await send("PATCH", "/admin/config", {
      inference: { assignments: { "image-captioner": "vision/sees" } },
    });
    const { device, token } = await send<{ device: { id: string }; token: string }>(
      "POST",
      "/admin/devices",
      { name: "photo-host", kind: "collector", scopes: ["read", "write:*", "admin"] },
    );
    await startCollector(token);
    await send("POST", "/admin/sources/add", {
      deviceId: device.id,
      descriptorId: "immich",
      accountIds: [ACCOUNT],
    });
    await vi.waitFor(async () => expect((await stored()).size).toBe(2), WAIT);
  }, gatewayBootBudgetMs() + 120_000);

  afterAll(async () => {
    ws?.disconnect();
    await engine?.stopSyncLoopAndDrain();
    for (const { source: registered } of engine?.registeredSources() ?? [])
      await registered.instance.dispose?.();
    await harness?.destroy();
    await vision?.close();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }, 60_000);

  test("are left alone until the owner turns copies on", async () => {
    await sync();
    expect(picturesAsked()).toBe(0);
    expect([...(await stored()).values()].some(({ preview }) => preview)).toBe(false);
    // Nor can older ones be asked for while the source would keep none.
    expect(await listed()).not.toHaveProperty("resyncContents");
    expect(await listed()).not.toHaveProperty("contentPasses");
    const settings = await harness.json<{
      shared: Record<string, { value: unknown; origin: string }>;
    }>(`${source()}/settings`);
    expect(settings.shared.documentPreviews).toEqual({ value: false, origin: "default" });
  });

  test("turned on, a new photo gets a copy by itself and the older ones are offered", async () => {
    const { revision } = await harness.json<{ revision: string }>(`${source()}/settings`);
    await send("PATCH", `${source()}/settings`, {
      expectedRevision: revision,
      set: { documentPreviews: true },
    });
    await vi.waitFor(
      async () =>
        expect(await listed()).toMatchObject({
          resyncContents: [{ content: "pictures", narrow: true }],
          contentPasses: [{ content: "pictures", state: "offered" }],
        }),
      WAIT,
    );
    immich.upsertAsset(asset(3));
    await vi.waitFor(async () => {
      await sync();
      expect((await stored()).get(3)?.preview).toBeDefined();
    }, WAIT);
    const photos = await stored();
    expect([photos.get(1)!.preview, photos.get(2)!.preview]).toEqual([undefined, undefined]);
  });

  test("asked for, the older ones are copied, described and found by what they show", async () => {
    const before = await stored();
    await send("POST", `${source()}/resync`, { mode: "in-place", content: "pictures" });
    await vi.waitFor(
      async () =>
        expect((await listed()).contentPasses).toMatchObject([
          { state: "done", seen: 3, failed: 0 },
        ]),
      WAIT,
    );
    const { results } = await vi.waitFor(async () => {
      const found = await send<{ results: Array<{ documentId: string }> }>("POST", "/search", {
        text: "telescope",
      });
      expect(found.results).toHaveLength(1);
      return found;
    }, WAIT);
    const photos = await stored();
    expect(photos.get(2)).toMatchObject({
      id: results[0]!.documentId,
      caption: { text: DESCRIPTIONS.yellow },
    });
    expect([...photos].map(([n, { id }]) => [n, id])).toEqual(
      [...before].map(([n, { id }]) => [n, id]),
    );
    const copy = await fetch(`${harness.gatewayUrl}${photos.get(2)!.preview!.url}`, {
      headers: { Authorization: `Bearer ${harness.bootstrapToken}` },
    });
    expect(await sharp(Buffer.from(await copy.arrayBuffer())).metadata()).toMatchObject({
      format: "jpeg",
      width: 768,
      height: 576,
    });
  });

  test("kept from the description model, a new photo still gets its copy, and Immich's own words", async () => {
    const { revision } = await harness.json<{ revision: string }>(`${source()}/settings`);
    await send("PATCH", `${source()}/settings`, {
      expectedRevision: revision,
      set: { describePictures: false },
    });
    const { shared } = await harness.json<{ shared: Record<string, unknown> }>(
      `${source()}/settings`,
    );
    expect(shared.describePictures).toEqual({ value: false, origin: "source" });
    const seen = vision.photosSeen();
    immich.upsertAsset({ ...asset(5), exifInfo: { description: "A heron beside the canal" } });
    await vi.waitFor(async () => {
      await sync();
      expect((await stored()).get(5)?.preview).toBeDefined();
    }, WAIT);
    // The queue has taken the new picture in once a described one can be asked for again.
    await send("POST", "/admin/image-captions/redescribe", {});
    await vi.waitFor(
      async () =>
        expect(await harness.json("/admin/image-captions")).toMatchObject({
          state: "ready",
          images: 3,
          described: 3,
          waiting: 0,
        }),
      WAIT,
    );
    const photos = await stored();
    expect(photos.get(5)).toMatchObject({ title: "A heron beside the canal" });
    expect(photos.get(5)).not.toHaveProperty("caption");
    expect(photos.get(2)!.caption!.text).toBe(DESCRIPTIONS.yellow);
    expect(vision.photosSeen()).toBe(seen);
  });

  test("with image understanding off, a new photo is text only", async () => {
    await send("PUT", "/admin/lab/imageUnderstanding", { enabled: false });
    const asked = await vi.waitFor(async () => {
      const [registered] = engine.getSourcesById(SOURCE_ID);
      expect(registered!.instance.onPushEvent).toBeUndefined();
      return picturesAsked();
    }, WAIT);
    immich.upsertAsset(asset(4));
    await sync();
    const photos = await stored();
    expect(photos.has(4)).toBe(true);
    expect(photos.get(4)).not.toHaveProperty("preview");
    expect(picturesAsked()).toBe(asked);
  });
});
