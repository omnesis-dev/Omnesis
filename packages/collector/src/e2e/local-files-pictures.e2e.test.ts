// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The pictures in a folder on disk, from the file to the search result: the
 * real local-files source behind a real collector, with a scripted model that
 * describes pictures.
 *
 * Added as it comes, the source passes pictures over. Once the owner turns
 * copies on, the pictures already in the folder become documents: one holding
 * text is found by it, one holding none by its description, and an icon is
 * left out. Turned off again, they stay and a new picture is passed over.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import definition from "@omnesis/provider-local-files";
import { SourceType } from "@omnesis/types";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { createCommandDispatch } from "../ws-command-dispatch.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { MultiCollectorHarness } from "./multi-collector-harness.js";
import { startVisionModel } from "./native-live-pictures.js";
import type { AttachmentExtractFn } from "@omnesis/core";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 60_000 });

const WAIT = { timeout: 30_000, interval: 100 };
const SOURCE_ID = "local-files:local";
const descriptors = extractDescriptors(definition);

/** Noise does not compress, so the file is as large as a photo and not as an icon. */
const photo = (width = 1440, height = 1080) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: "#3a9ac4",
      noise: { type: "gaussian", mean: 128, sigma: 30 },
    },
  })
    .jpeg()
    .toBuffer();

interface Stored {
  id: string;
  title: string;
  content: string;
  caption?: { text: string };
  preview?: { url: string };
}

describe("the pictures in a folder of the local-files source", () => {
  let harness: MultiCollectorHarness;
  let scratch: string;
  let root: string;
  let vision: Awaited<ReturnType<typeof startVisionModel>>;
  let engine: SyncEngine;
  let ws: GatewayWsClient;
  let receipt: Buffer;

  const send = <T>(method: string, path: string, body: unknown) =>
    harness.json<T>(path, { method, body: JSON.stringify(body) });
  const source = `/admin/sources/${encodeURIComponent(SOURCE_ID)}`;
  const sync = () => engine.syncSource(engine.getSourcesById(SOURCE_ID)[0]!);
  const stored = async (): Promise<Map<string, Stored>> => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    const rows = db
      .prepare<[string], { id: string }>("SELECT id FROM documents WHERE source_id = ?")
      .all(SOURCE_ID);
    db.close();
    const documents = await Promise.all(
      rows.map(({ id }) => harness.json<Stored>(`/documents/${id}`)),
    );
    return new Map(documents.map((doc) => [doc.title, doc]));
  };
  const keepCopies = async (documentPreviews: boolean) => {
    const { revision } = await harness.json<{ revision: string }>(`${source}/settings`);
    await send("PATCH", `${source}/settings`, {
      expectedRevision: revision,
      set: { documentPreviews },
    });
    await vi.waitFor(
      () =>
        expect(
          engine.getSourcesById(SOURCE_ID)[0]?.instance.watchFileExtensions?.includes(".png"),
        ).toBe(documentPreviews),
      WAIT,
    );
  };
  const find = async (text: string) =>
    (await send<{ results: Array<{ documentId: string }> }>("POST", "/search", { text })).results;

  /** Reads the one picture that holds text, as an OCR model would. */
  const readText: AttachmentExtractFn = (data) =>
    Promise.resolve(
      receipt.equals(data)
        ? { text: "Receipt: one pair of headphones", truncated: false }
        : { text: "", truncated: false, noText: true },
    );

  const startCollector = async (deviceToken: string): Promise<void> => {
    const gateway = new HttpGatewayClient(harness.gatewayUrl, deviceToken);
    engine = new SyncEngine(gateway);
    const manager = new SourceManager(
      engine,
      gateway,
      { sources: {}, defaultSyncInterval: "999999s" },
      {
        definitions: [definition],
        descriptors,
        configDir: join(scratch, "collector-config"),
        extractAttachment: readText,
      },
    );
    const commands = createCommandDispatch();
    commands.register("sources.snapshot", async ({ sources, lab }) => {
      await manager.setImageUnderstanding(lab?.imageUnderstanding === true);
      await manager.applySourcesSnapshot(sources);
      return { ok: true, applied: sources.length };
    });
    for (const type of ["source.added", "source.updated"] as const) {
      commands.register(type, async ({ source: changed }) => {
        if (changed) await manager.applySourcesSnapshot([changed], { merge: true });
        return { ok: true, applied: Boolean(changed) };
      });
    }
    ws = new GatewayWsClient(harness.gatewayUrl, deviceToken, {
      capabilities: {
        hostname: "files-host.example.com",
        platform: "linux",
        hostableSourceTypes: [SourceType("local-files")],
        sourceSettings: true,
        multiDeviceModes: { "local-files": "partitioned" },
        memberScopedParams: Object.fromEntries(
          descriptors.map((d) => [d.id, d.memberScopedParamNames ?? []]),
        ),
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
    // Windows keeps its temporary folder under the protected AppData.
    scratch = realpathSync(
      mkdtempSync(
        join(process.platform === "win32" ? homedir() : tmpdir(), "omnesis-file-pictures-e2e-"),
      ),
    );
    root = join(scratch, "Documents");
    mkdirSync(root);
    receipt = await photo(1000, 1400);
    writeFileSync(join(root, "note.txt"), "An invented note about a garden.");
    writeFileSync(join(root, "receipt.jpg"), receipt);
    writeFileSync(join(root, "IMG_0001.jpg"), await photo());
    writeFileSync(join(root, "badge.jpg"), await photo(150, 150));

    vision = await startVisionModel();
    harness = new MultiCollectorHarness({ labFeatures: ["imageUnderstanding"] });
    await harness.start();
    await send("PATCH", "/admin/config", {
      inference: { backends: { vision: { type: "http", url: vision.url } } },
    });
    await send("PATCH", "/admin/config", {
      inference: { assignments: { "image-captioner": `vision/${vision.modelId}` } },
    });
    const { device, token } = await send<{ device: { id: string }; token: string }>(
      "POST",
      "/admin/devices",
      { name: "files-host", kind: "collector", scopes: ["read", "write:*", "admin"] },
    );
    await startCollector(token);
    await send("POST", "/admin/sources/add", {
      deviceId: device.id,
      descriptorId: "local-files",
      accountIds: ["local"],
      params: { roots: root },
    });
    await vi.waitFor(async () => expect((await stored()).size).toBe(1), WAIT);
  }, gatewayBootBudgetMs() + 120_000);

  afterAll(async () => {
    ws?.disconnect();
    await engine?.stopSyncLoopAndDrain();
    await harness?.destroy();
    await vision?.close();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }, 60_000);

  test("are passed over until the owner turns copies on", async () => {
    await sync();
    expect([...(await stored()).keys()]).toEqual(["note.txt"]);
    const { shared } = await harness.json<{ shared: Record<string, unknown> }>(
      `${source}/settings`,
    );
    expect(shared.documentPreviews).toEqual({ value: false, origin: "default" });
  });

  test("turned on, those already there are read, copied, described and found", async () => {
    await keepCopies(true);
    await vi.waitFor(async () => {
      await sync();
      const files = await stored();
      expect([...files.keys()].sort()).toEqual(["IMG_0001.jpg", "note.txt", "receipt.jpg"]);
      expect(files.get("IMG_0001.jpg")?.preview).toBeDefined();
      expect(files.get("receipt.jpg")?.preview).toBeDefined();
      expect(files.get("IMG_0001.jpg")?.caption?.text).toBeTruthy();
    }, WAIT);
    const files = await stored();
    expect(files.get("receipt.jpg")!.content).toContain("one pair of headphones");
    await vi.waitFor(async () => {
      expect((await find("headphones")).map(({ documentId }) => documentId)).toContain(
        files.get("receipt.jpg")!.id,
      );
      const { text } = files.get("IMG_0001.jpg")!.caption!;
      expect((await find(text)).map(({ documentId }) => documentId)).toContain(
        files.get("IMG_0001.jpg")!.id,
      );
    }, WAIT);
  });

  test("turned off again, they stay, and a new one is passed over", async () => {
    const before = await stored();
    await keepCopies(false);
    writeFileSync(join(root, "IMG_0002.jpg"), await photo(1200, 900));
    writeFileSync(join(root, "later.txt"), "Another invented note, about a pond.");
    await vi.waitFor(async () => {
      await sync();
      expect((await stored()).has("later.txt")).toBe(true);
    }, WAIT);
    const after = await stored();
    expect(after.has("IMG_0002.jpg")).toBe(false);
    for (const [title, { id }] of before) expect(after.get(title)?.id).toBe(id);
  });
});
