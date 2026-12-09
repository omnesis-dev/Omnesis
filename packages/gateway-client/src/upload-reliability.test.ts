// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server, type RequestListener } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { ProviderId, SourceId } from "@omnesis/types";
import { HttpGatewayClient } from "./http-gateway-client.js";

let server: Server;
afterEach(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});
async function clientFor(
  handle: RequestListener,
  timeouts?: { transcribeRequestTimeoutMs?: number },
) {
  server = createServer(handle);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = new HttpGatewayClient(
    `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    "fixture-key",
    { ocrResponseGraceMs: 0, ...timeouts },
  );
  client.setUploadDeviceName("Example collector");
  return client;
}

test("both JSON and inference upload timeouts name the collector connection, not a model backend", async () => {
  let requests = 0;
  const client = await clientFor((request, response) => {
    requests++;
    request.resume();
    request.on("end", () => {
      response.writeHead(408, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: "UPLOAD_TIMEOUT", timeoutSeconds: 300 }));
    });
  });
  const wanted = /Uploads from Example collector to the gateway.*300 s/;
  await expect(
    client.upsertWithCursor({
      providerId: ProviderId("test"),
      sourceId: SourceId("test:source"),
      documents: [],
      cursor: {},
      hasMore: false,
    }),
  ).rejects.toThrow(wanted);
  await expect(client.transcribe(new Uint8Array([1]), "audio/wav")).rejects.toThrow(wanted);
  await expect(client.ocr(new Uint8Array([2]), "image/png")).rejects.toThrow(wanted);
  expect(requests).toBe(3);
});

test("a bare 408 from an older gateway remains a useful transient upload error", async () => {
  const client = await clientFor((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(408);
      response.end();
    });
  });
  await expect(client.transcribe(new Uint8Array([1]), "audio/wav")).rejects.toMatchObject({
    kind: "transient",
    message: expect.stringContaining("Uploads from Example collector"),
  });
});

test("the upload budget bounds concurrent document requests and can be changed live", async () => {
  let started = 0;
  const releases: Array<() => void> = [];
  const client = await clientFor((request, response) => {
    request.resume();
    request.on("end", () => {
      started++;
      releases.push(() => {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ ingested: 0, reconciledDeleted: 0 }));
      });
    });
  });
  client.setUploadConcurrency(1);
  const send = () =>
    client.upsertWithCursor({
      providerId: ProviderId("test"),
      sourceId: SourceId("test:source"),
      documents: [],
      cursor: {},
      hasMore: false,
    });
  const pending = [send(), send(), send()];
  await vi.waitFor(() => expect(started).toBe(1));
  client.setUploadConcurrency(2);
  await vi.waitFor(() => expect(started).toBe(2));
  releases.shift()!();
  await vi.waitFor(() => expect(started).toBe(3));
  releases.splice(0).forEach((release) => release());
  await Promise.all(pending);
});

test("waiting for the upload budget does not consume an OCR model deadline", async () => {
  let release!: () => void;
  const client = await clientFor((request, response) => {
    request.resume();
    request.on("end", () => {
      if (request.url === "/documents/with-cursor")
        release = () => {
          response.setHeader("Content-Type", "application/json");
          response.end('{"ingested":0}');
        };
      else {
        response.setHeader("Content-Type", "application/json");
        response.end('{"available":true,"text":"Fictional exhibit"}');
      }
    });
  });
  client.setUploadConcurrency(1);
  client.setOcrRequestTimeoutMs(40);
  const pendingPage = client.upsertWithCursor({
    providerId: ProviderId("test"),
    sourceId: SourceId("test:source"),
    documents: [],
    cursor: {},
    hasMore: false,
  });
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  const recognition = client.ocr(new Uint8Array([1]), "image/png");
  const result = recognition.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  release();
  await pendingPage;
  expect(await result).toMatchObject({ value: { text: "Fictional exhibit" } });
});

test("configured collectors leave model deadlines to the gateway and bound its whole response", async () => {
  const client = await clientFor((request, response) => {
    request.resume();
    request.on("end", () =>
      setTimeout(() => {
        response.setHeader("Content-Type", "application/json");
        response.end('{"available":true,"text":"Fictional exhibit"}');
      }, 100),
    );
  });
  client.setOcrRequestTimeoutMs(40);
  client.setUploadTimeouts(1000, 500);
  expect(await client.ocr(new Uint8Array([1]), "image/png")).toMatchObject({
    text: "Fictional exhibit",
  });
});

test("a shorter response budget preserves the long-recording transcription guard", async () => {
  const client = await clientFor(
    (request, response) => {
      request.resume();
      request.on("end", () =>
        setTimeout(() => {
          response.setHeader("Content-Type", "application/json");
          response.end('{"available":true,"text":"Fictional lecture"}');
        }, 100),
      );
    },
    { transcribeRequestTimeoutMs: 200 },
  );
  client.setUploadTimeouts(1000, 40);
  expect(await client.transcribe(new Uint8Array([1]), "audio/wav")).toMatchObject({
    text: "Fictional lecture",
  });
});
