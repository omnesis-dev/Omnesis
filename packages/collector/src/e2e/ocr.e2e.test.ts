// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * OCR E2E — the collector↔gateway recognition round-trip against a real spawned
 * gateway.
 *
 * This is the contract the shared attachment extractor relies on to turn an
 * image / scanned PDF into searchable text: the collector's `GatewayClient.ocr`
 * POSTs the image bytes to the gateway's `/inference/ocr`, which runs the
 * assigned OCR backend and returns the recognized text. We boot the gateway with
 * `ocrBackend: "replay"` — the deterministic synthetic backend that decodes the
 * bytes as UTF-8 — so the whole path (real HTTP, auth scope, InferenceRegistry
 * resolution, OcrService, capability) is exercised without an OCR model or any
 * native dependency.
 *
 * The shared-extractor seam (image branch + scanned-PDF fallback) is covered by
 * the collector unit tests; this proves the gateway-side service end-to-end.
 */

import "./synth-env.js";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { describe, test, expect, beforeAll, afterAll, vi } from "vitest";
import { HttpGatewayClient } from "@omnesis/gateway-client";
import { SyntheticE2EHarness } from "./synth-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import type { AddressInfo } from "node:net";

describe("OCR round-trip (E2E)", () => {
  let harness: SyntheticE2EHarness;
  let client: HttpGatewayClient;

  beforeAll(async () => {
    harness = new SyntheticE2EHarness({ gatewayMode: "stable", ocrBackend: "replay" });
    await harness.start();
    client = new HttpGatewayClient(harness.gatewayUrl, harness.apiKey);
  }, gatewayBootBudgetMs() + 60_000);

  afterAll(async () => {
    await harness.destroy();
  });

  test("recognizes image bytes through the gateway", async () => {
    const result = await client.ocr(enc("INVOICE #42\nTotal: $128.00"), "image/png");
    expect(result).not.toBeNull();
    expect(result?.text).toBe("INVOICE #42\nTotal: $128.00");
  });

  test("round-trips multi-line recognized text verbatim", async () => {
    const text = "Receipt\nStudio Northstar\nTotal: $42.00\nThanks, Maya Reeves";
    const result = await client.ocr(enc(text), "image/jpeg");
    expect(result?.text).toBe(text);
  });

  test("forwards a language hint as a query parameter", async () => {
    const result = await client.ocr(enc("bonjour le monde"), "image/png", { language: "fr" });
    expect(result?.text).toBe("bonjour le monde");
    expect(result?.language).toBe("fr");
  });
});

/**
 * An HTTP vision backend whose API lives under a prefix other than `/v1`, as
 * the google preset's `/v1beta/openai` does. The stand-in answers only under
 * that prefix and 404s everywhere else, so an image read sent to `/v1` would
 * come back as empty text.
 */
describe("OCR through an HTTP vision backend with its own API path prefix (E2E)", () => {
  // A real 1×1 PNG: the gateway only hands a vision backend a decodable raster.
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  );
  const PREFIX = "/v1beta/openai";
  const MODEL = "vision-example-7b";
  const READ_TEXT = "Invoice 7781\nPaid in full\nTotal: $96.50";
  let harness: SyntheticE2EHarness;
  let client: HttpGatewayClient;
  let server: Server;
  let serverUrl = "";
  let outcome: "read" | "empty" | "reject" = "read";
  const requests: { method: string; path: string; model?: string; image?: string }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (part: Buffer) => (raw += part.toString("utf8")));
      req.on("end", () => {
        const path = (req.url ?? "").split("?")[0];
        const body = raw ? (JSON.parse(raw) as VisionRequest) : undefined;
        const image = body?.messages?.[0]?.content?.find((c) => c.type === "image_url");
        requests.push({
          method: req.method ?? "",
          path,
          model: body?.model,
          image: image?.image_url?.url,
        });
        res.setHeader("Content-Type", "application/json");
        if (req.method === "GET" && path === `${PREFIX}/models`) {
          res.end(JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model" }] }));
        } else if (req.method === "POST" && path === `${PREFIX}/chat/completions`) {
          if (outcome === "reject") {
            res.writeHead(422).end(JSON.stringify({ error: { message: "Image unreadable" } }));
            return;
          }
          res.end(
            JSON.stringify({
              id: "chatcmpl-example",
              object: "chat.completion",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: outcome === "empty" ? "" : READ_TEXT },
                },
              ],
            }),
          );
        } else {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: { message: "not found" } }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    harness = new SyntheticE2EHarness({
      gatewayMode: "stable",
      extraInference: {
        backends: { vision: { type: "http", url: serverUrl, apiPathPrefix: PREFIX } },
        assignments: { ocr: `vision/${MODEL}` },
      },
    });
    await harness.start();
    client = new HttpGatewayClient(harness.gatewayUrl, harness.apiKey);
  }, gatewayBootBudgetMs() + 60_000);

  afterAll(async () => {
    await harness?.destroy();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  test("reads an image at the backend's prefix and returns its text", async () => {
    const first = requests.length;
    const result = await client.ocr(image, "image/png");
    expect(result?.text).toBe(READ_TEXT);
    const reads = requests.slice(first).filter((r) => r.method === "POST");
    expect(reads.map((r) => r.path)).toEqual([`${PREFIX}/chat/completions`]);
    expect(reads[0].model).toBe(MODEL);
    expect(reads[0].image).toBe(`data:image/png;base64,${Buffer.from(image).toString("base64")}`);
    expect(requests.some((r) => r.path.startsWith("/v1/"))).toBe(false);
  });

  // Both native composers normally send a re-encoded JPEG. A generic
  // file provider can still send an untyped PNG and a stale retention flag.
  const jpeg = Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAAAAAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
    "base64",
  );
  test.each([
    { name: "capture.png", bytes: image, mime: "image/png", result: "read" },
    { name: "capture.jpg", bytes: jpeg, mime: "image/jpeg", result: "read" },
    { name: "capture.jpg", bytes: jpeg, mime: "image/jpeg", result: "empty" },
    { name: "capture.png", bytes: image, mime: "image/png", result: "reject" },
  ] as const)(
    "discards $name after OCR ($result)",
    async ({ name, bytes, mime, result }) => {
      const declared = bytes === jpeg ? mime : "application/octet-stream";
      const id = randomUUID();
      const first = requests.length;
      const form = new FormData();
      form.set(
        "note",
        JSON.stringify({
          id,
          capturedAt: "2026-05-01T11:00:00Z",
          surface: "android-share",
          text: "Check the invoice",
          items: [
            {
              kind: "file",
              name,
              mimeType: declared,
              keepOriginal: true,
            },
            { kind: "text", text: "Keep the accompanying quote" },
          ],
        }),
      );
      form.set("item0", new Blob([bytes], { type: declared }), name);
      const encoded = new Response(form);
      const path = "/notes/share/" + id;
      outcome = result;
      try {
        const upload = await harness.gatewayFetch("/notes/share", {
          method: "POST",
          headers: { "Content-Type": encoded.headers.get("content-type")! },
          body: await encoded.arrayBuffer(),
        });
        expect(upload.status, await upload.clone().text()).toBe(202);
        await vi.waitFor(
          async () => {
            const receipt = await harness.gatewayJson(path);
            expect(receipt).toMatchObject({
              status: result === "read" ? "ready" : "partial",
              items: [
                { mimeType: mime, hasOriginal: false, text: result === "read" ? READ_TEXT : "" },
                { text: "Keep the accompanying quote", status: "ready" },
              ],
            });
            expect(await readdir(join(harness.getConfigDir(), "share-cache", "incoming"))).toEqual(
              [],
            );
            if (result === "read") {
              const hits = await harness.gatewayJson<{ results: { source_id: string }[] }>(
                "/documents/search?q=7781",
              );
              expect(hits.results.some((hit) => hit.source_id === "omnesis-notes")).toBe(true);
            }
          },
          { timeout: 30000, interval: 250 },
        );
        const reads = requests.slice(first).filter((r) => r.method === "POST");
        expect(reads.map((r) => r.image)).toContain(
          "data:" + mime + ";base64," + bytes.toString("base64"),
        );
        expect((await harness.gatewayFetch(path + "/original/0")).status).toBe(404);
      } finally {
        outcome = "read";
        await harness.gatewayFetch("/notes/" + id, { method: "DELETE" });
      }
    },
    45000,
  );
});

interface VisionRequest {
  model?: string;
  messages?: { content?: { type: string; image_url?: { url: string } }[] }[];
}

function enc(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}
