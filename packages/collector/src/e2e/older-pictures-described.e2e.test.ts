// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Older pictures, from the mail folder to the search result: the real Maildir
 * source behind a real collector, with a scripted server as the model that
 * describes pictures.
 *
 * The mail is read while the source keeps no small copies, so its pictures
 * cannot be described. Turning copies on offers them; including them fetches
 * a copy of each, the model describes it, and the picture is found by a word
 * that only its description holds. Nothing that was there moves.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import maildirDefinition from "@omnesis/provider-maildir";
import { createMailbox, deliverMessage } from "@omnesis/provider-maildir/testing";
import { SourceType, type ContentPassStatus } from "@omnesis/types";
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
const DESCRIPTIONS = {
  blue: "A turquoise kayak rests on a pebble shore.",
  yellow: "A brass telescope points at a cloudy sky.",
};
const descriptors = extractDescriptors(maildirDefinition);

/** One colour with grain: a flat one would compress to the size of an icon, which is not kept. */
async function photo(background: string): Promise<Buffer> {
  const size = { width: 1600, height: 1200, channels: 3 as const };
  const grain = await sharp({
    create: { ...size, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 40 } },
  })
    .png()
    .toBuffer();
  return await sharp({ create: { ...size, background } })
    .composite([{ input: grain, blend: "soft-light" }])
    .jpeg({ quality: 90 })
    .toBuffer();
}

/** Answers the gateway's check of the model, and says what each photo shows by its main colour. */
async function startVisionServer() {
  let described = 0;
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
        described++;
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
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    described: () => described,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface Stored {
  id: string;
  title: string;
  content: string;
  caption?: { text: string };
  preview?: { url: string; contentType: string };
}
interface OlderPictures {
  sourceId: string;
  narrow: boolean;
  state: string;
  seen: number;
  added: number;
  failed: number;
}

describe("older pictures", () => {
  let harness: MultiCollectorHarness;
  let scratch: string;
  let vision: Awaited<ReturnType<typeof startVisionServer>>;
  let engine: SyncEngine;
  let ws: GatewayWsClient;
  let sourceId: string;
  /** The picture that carries no words, so nothing of it is stored before it has a copy. */
  let wordless: Buffer;

  const send = <T>(method: string, path: string, body: unknown) =>
    harness.json<T>(path, { method, body: JSON.stringify(body) });
  const source = () => `/admin/sources/${encodeURIComponent(sourceId)}`;
  const stored = async (): Promise<Stored[]> => {
    const db = new Database(harness.getDbPath(), { readonly: true });
    const ids = db
      .prepare<[string], string>("SELECT id FROM documents WHERE source_id = ?")
      .pluck()
      .all(sourceId);
    db.close();
    const documents = await Promise.all(ids.map((id) => harness.json<Stored>(`/documents/${id}`)));
    return documents.sort((a, b) => (a.title < b.title ? -1 : 1));
  };
  const older = async () =>
    (await harness.json<{ olderPictures: OlderPictures[] }>("/admin/image-search")).olderPictures;
  const pass = async () =>
    (
      await harness.json<{ items: Array<{ id: string; contentPasses?: ContentPassStatus[] }> }>(
        "/admin/sources",
      )
    ).items
      .find(({ id }) => id === sourceId)
      ?.contentPasses?.find(({ content }) => content === "pictures");
  const search = async (text: string) =>
    (
      await send<{ results: Array<{ documentId: string; title: string }> }>("POST", "/search", {
        text,
      })
    ).results;

  const startCollector = async (deviceToken: string): Promise<void> => {
    const gateway = new HttpGatewayClient(harness.gatewayUrl, deviceToken);
    engine = new SyncEngine(gateway);
    const manager = new SourceManager(
      engine,
      gateway,
      { sources: {}, defaultSyncInterval: "999999s" },
      {
        definitions: [maildirDefinition],
        descriptors,
        configDir: join(scratch, "collector-config"),
        extractAttachment: (data) =>
          Promise.resolve(
            Buffer.from(data).equals(wordless)
              ? null
              : { text: "Invented words on a photo", truncated: false },
          ),
      },
    );
    const commands = createCommandDispatch();
    const merge = async (
      source: Parameters<typeof manager.applySourcesSnapshot>[0][number] | null | undefined,
    ) => {
      if (source) await manager.applySourcesSnapshot([source], { merge: true });
      return { ok: true, applied: Boolean(source) };
    };
    commands.register("sources.snapshot", async ({ sources, lab }) => {
      await manager.setImageUnderstanding(lab?.imageUnderstanding === true);
      await manager.applySourcesSnapshot(sources);
      return { ok: true, applied: sources.length };
    });
    commands.register("source.added", ({ source: added }) => merge(added));
    commands.register("source.updated", ({ source: updated }) => merge(updated));
    commands.register("source.sync", ({ sourceId: target, restart }) => {
      const result = engine.triggerSync(target, { restart: restart === true });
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
        hostname: "mail-host.example.com",
        platform: "linux",
        hostableSourceTypes: [SourceType("maildir")],
        sourceSettings: true,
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
    scratch = mkdtempSync(join(tmpdir(), "omnesis-older-pictures-e2e-"));
    vision = await startVisionServer();
    harness = new MultiCollectorHarness({ labFeatures: ["imageUnderstanding"] });
    await harness.start();
    await send("PATCH", "/admin/config", {
      inference: { backends: { vision: { type: "http", url: vision.url } } },
    });
    await send("PATCH", "/admin/config", {
      inference: { assignments: { "image-captioner": "vision/sees" } },
    });

    const inbox = join(scratch, "Mail", "INBOX");
    createMailbox(inbox);
    wordless = await photo("#c49a3a");
    const pictures = [
      ["Weekend plans", "weekend.jpg", await photo("#3a9ac4")],
      ["Rooftop evening", "rooftop.jpg", wordless],
    ] as const;
    for (const [i, [subject, filename, content]] of pictures.entries()) {
      deliverMessage(
        inbox,
        `1772443800.${i}.host`,
        {
          messageId: `message-${i}@example.org`,
          from: { name: "Example Sender", address: "sender@example.org" },
          to: [{ name: "Example Owner", address: "owner@example.com" }],
          subject,
          date: "2026-03-02T09:30:00Z",
          text: "Fictional test content.",
          attachments: [{ filename, mimeType: "image/jpeg", content }],
        },
        { flags: "S" },
      );
    }

    const { device, token } = await send<{ device: { id: string }; token: string }>(
      "POST",
      "/admin/devices",
      { name: "mail-host", kind: "collector", scopes: ["read", "write:*", "admin"] },
    );
    await startCollector(token);
    const target = {
      deviceId: device.id,
      descriptorId: "maildir",
      params: { path: join(scratch, "Mail") },
    };
    const { accountId } = await send<{ accountId: string }>(
      "POST",
      "/admin/sources/resolve-account",
      target,
    );
    sourceId = `maildir:${accountId}`;
    await send("POST", "/admin/sources/add", {
      ...target,
      accountIds: [accountId],
      settings: { documentPreviews: false },
    });
    await vi.waitFor(async () => expect(await stored()).toHaveLength(3), WAIT);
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

  test("are offered, fetched, described and found by what they show, and nothing else moves", async () => {
    const before = await stored();
    expect(before.map(({ title }) => title)).toEqual([
      "Rooftop evening",
      "Weekend plans",
      "weekend.jpg",
    ]);
    expect(before.some(({ preview, caption }) => preview || caption)).toBe(false);
    expect(await search("kayak")).toEqual([]);

    const { revision } = await harness.json<{ revision: string }>(`${source()}/settings`);
    await send("PATCH", `${source()}/settings`, {
      expectedRevision: revision,
      set: { documentPreviews: true },
    });
    await vi.waitFor(
      async () =>
        expect(await older()).toEqual([
          { sourceId, narrow: true, state: "offered", seen: 0, added: 0, failed: 0 },
        ]),
      WAIT,
    );
    expect(vision.described()).toBe(0);

    await send("POST", `${source()}/resync`, { mode: "in-place", content: "pictures" });
    await vi.waitFor(
      async () =>
        expect(await pass()).toMatchObject({ state: "done", seen: 2, added: 2, failed: 0 }),
      WAIT,
    );

    for (const [word, title, description] of [
      ["kayak", "weekend.jpg", DESCRIPTIONS.blue],
      ["telescope", "rooftop.jpg", DESCRIPTIONS.yellow],
    ] as const) {
      const hit = await vi.waitFor(async () => {
        const found = (await search(word)).find((result) => result.title === title);
        expect(found, `"${word}" finds ${title}`).toBeDefined();
        return found!;
      }, WAIT);
      const picture = await harness.json<Stored>(`/documents/${hit.documentId}`);
      expect(picture.content).not.toContain(word);
      expect(picture.caption?.text).toBe(description);
      const copy = await fetch(`${harness.gatewayUrl}${picture.preview!.url}`, {
        headers: { Authorization: `Bearer ${harness.bootstrapToken}` },
      });
      expect(copy.status).toBe(200);
      expect(copy.headers.get("content-type")).toBe(picture.preview!.contentType);
      expect((await sharp(Buffer.from(await copy.arrayBuffer())).metadata()).width).toBeGreaterThan(
        200,
      );
    }

    const after = await stored();
    expect(after).toHaveLength(4);
    for (const { id, title, content } of before)
      expect(after.find((document) => document.id === id)).toMatchObject({ title, content });
    expect(vision.described()).toBe(2);
  });

  test("asked for again, they add nothing and are not described again", async () => {
    const ids = (await stored()).map(({ id }) => id);
    await send("POST", `${source()}/resync`, { mode: "in-place", content: "pictures" });
    await vi.waitFor(
      async () =>
        expect(await pass()).toMatchObject({ state: "done", seen: 2, added: 0, failed: 0 }),
      WAIT,
    );
    expect((await stored()).map(({ id }) => id)).toEqual(ids);
    expect(vision.described()).toBe(2);
  });

  test("their copies deleted, they are offered again and come back only when asked for", async () => {
    const before = await stored();
    const { deleted } = await send<{ deleted: number }>(
      "DELETE",
      `/documents/previews?sourceId=${encodeURIComponent(sourceId)}`,
      undefined,
    );
    expect(deleted).toBe(2);
    expect(await pass()).toEqual({
      content: "pictures",
      state: "offered",
      seen: 0,
      added: 0,
      failed: 0,
    });
    // An ordinary sync fetches nothing: the offer waits for the owner.
    await engine.syncSource(engine.getSourcesById(sourceId)[0]!);
    const bare = await stored();
    expect(bare.map(({ id, title, content }) => ({ id, title, content }))).toEqual(
      before.map(({ id, title, content }) => ({ id, title, content })),
    );
    expect(bare.some(({ preview }) => preview)).toBe(false);
    expect(await pass()).toMatchObject({ state: "offered" });

    await send("POST", `${source()}/resync`, { mode: "in-place", content: "pictures" });
    await vi.waitFor(
      async () =>
        expect(await pass()).toMatchObject({ state: "done", seen: 2, added: 2, failed: 0 }),
      WAIT,
    );
    const after = await stored();
    expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
    expect(after.filter(({ preview }) => preview)).toHaveLength(2);
  });
});
