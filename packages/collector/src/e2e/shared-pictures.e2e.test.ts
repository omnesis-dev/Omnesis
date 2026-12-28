// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Pictures shared from a phone's share sheet, on a real gateway: a picture with
 * no words in it is found by what it shows, through its description and through
 * image search, is shown wherever its document is, survives a restart, and is
 * gone with its note. Of the picture itself only the small copy is kept.
 */

import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { MultiCollectorHarness } from "./multi-collector-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import { colourOf } from "./image-embed-server.js";
import type { AddressInfo } from "node:net";

vi.setConfig({ testTimeout: gatewayBootBudgetMs() + 60_000 });

const WAIT = { timeout: 30_000, interval: 100 };
const DESCRIPTION = "A copper weathervane turns above a barn.";

let harness: MultiCollectorHarness;
let server: { url: string; close(): Promise<void> };
/** Sizes of the pictures each model was sent, as `model width×height`. */
const seen: string[] = [];

/** One server for both models: it describes a picture, and places pictures and words in one space. */
async function startModels() {
  const http = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      void (async () => {
        const send = (body: unknown) => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        };
        if (req.method === "GET") {
          send({ data: ["describes", "embeds"].map((id) => ({ id, object: "model" })) });
          return;
        }
        const { model, messages } = JSON.parse(Buffer.concat(chunks).toString()) as {
          model: string;
          messages: Array<{ content: Array<{ text?: string; image_url?: { url: string } }> }>;
        };
        const parts = messages[0]!.content;
        const picture = parts.find((part) => part.image_url)?.image_url?.url;
        const bytes = picture && Buffer.from(picture.split(",")[1]!, "base64");
        const photo = picture?.startsWith("data:image/jpeg") ?? false;
        if (bytes && photo) {
          const { width, height } = await sharp(bytes).metadata();
          seen.push(`${model} ${width}×${height}`);
        }
        const says = photo ? DESCRIPTION : bytes ? colourOf(bytes) : (parts[0]!.text ?? "");
        if (model === "describes") {
          send({
            choices: [{ message: { content: says }, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 10 },
          });
          return;
        }
        // Words that name no subject still differ a little from each other.
        const wobble = (i: number) => (bytes ? 0 : (((says.length * (i + 3)) % 7) - 3) / 60);
        const embedding = [
          ...["weathervane", "red", "green", "blue", "yellow"].map((word, i) =>
            says.includes(word) ? 1 : wobble(i),
          ),
          bytes ? 0.1 : 0.5,
        ];
        send({ object: "list", model, data: [{ object: "embedding", index: 0, embedding }] });
      })();
    });
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    close() {
      http.closeAllConnections();
      return new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

const call = (path: string, init: RequestInit = {}) =>
  fetch(`${harness.gatewayUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${harness.bootstrapToken}`, ...init.headers },
  });
async function json<T>(path: string, method = "GET", body?: unknown) {
  const response = await call(path, {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
  if (!response.ok) throw new Error(`${path} → ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

async function share(id: string, surface: string, picture: Buffer) {
  const form = new FormData();
  form.set(
    "note",
    JSON.stringify({
      id,
      capturedAt: "2026-05-02T12:30:00Z",
      surface,
      items: [{ kind: "file", name: "IMG_2041.png", mimeType: "image/png" }],
    }),
  );
  form.set("item0", new Blob([new Uint8Array(picture)], { type: "image/png" }), "IMG_2041.png");
  const response = await call("/notes/share", { method: "POST", body: form });
  expect(response.status, await response.clone().text()).toBe(202);
}

interface Receipt {
  status: string;
  items: Array<{ documentId: string; hasOriginal: boolean; preview?: { url: string } }>;
}
interface Hit {
  documentId: string;
  imageMatch?: true;
  preview?: { url: string };
}
const search = async (text: string) =>
  (await json<{ results: Hit[] }>("/search", "POST", { text })).results;
const received = (id: string) =>
  vi.waitFor(async () => {
    const receipt = await json<Receipt>(`/notes/share/${id}?summary=1`);
    expect(receipt.status).not.toBe("pending");
    return receipt.items[0]!;
  }, WAIT);

beforeAll(async () => {
  server = await startModels();
  harness = new MultiCollectorHarness({ labFeatures: ["imageUnderstanding"] });
  await harness.start();
  await json("/admin/config", "PATCH", {
    inference: { backends: { models: { type: "http", url: server.url } } },
  });
  await json("/admin/config", "PATCH", {
    inference: {
      assignments: { "image-captioner": "models/describes", "image-embedder": "models/embeds" },
    },
  });
}, gatewayBootBudgetMs() + 60_000);

afterAll(async () => {
  await harness?.destroy();
  await server?.close();
}, 15_000);

test.each(["ios-share", "android-share"])(
  "a picture shared from %s is found by what it shows, and goes with its note",
  async (surface) => {
    seen.length = 0;
    const picture = await sharp({
      create: { width: 1600, height: 1200, channels: 3, background: "#b87333" },
    })
      .png()
      .toBuffer();
    const id = randomUUID();
    await share(id, surface, picture);
    const item = await received(id);
    expect(item).toMatchObject({ hasOriginal: false, preview: { url: expect.any(String) } });

    const hit = await vi.waitFor(async () => {
      const found = (await search("weathervane")).find((r) => r.documentId === item.documentId);
      expect(found).toMatchObject({ imageMatch: true, preview: { url: item.preview!.url } });
      return found!;
    }, WAIT);
    await vi.waitFor(
      async () =>
        expect(await json(`/documents/${hit.documentId}`)).toMatchObject({
          caption: { text: DESCRIPTION, model: "describes" },
        }),
      WAIT,
    );
    // The models were shown the small copy, once each, and never the picture.
    expect([...seen].sort()).toEqual(["describes 768×576", "embeds 768×576"]);
    const copy = await call(item.preview!.url);
    expect(copy.headers.get("content-type")).toBe("image/jpeg");
    expect(await sharp(Buffer.from(await copy.arrayBuffer())).metadata()).toMatchObject({
      width: 768,
      height: 576,
    });
    expect((await call(`/notes/share/${id}/original/0`)).status).toBe(404);
    expect(await readdir(join(harness.gatewayConfigDir, "share-cache", "incoming"))).toEqual([]);

    await harness.restartGateway();
    expect((await call(item.preview!.url)).status).toBe(200);

    expect((await call(`/notes/${id}`, { method: "DELETE" })).status).toBe(204);
    await vi.waitFor(async () => {
      expect((await call(item.preview!.url)).status).toBe(404);
      expect(await search("weathervane")).toEqual([]);
    }, WAIT);
  },
);
