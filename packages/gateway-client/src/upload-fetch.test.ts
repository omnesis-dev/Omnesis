// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server, type RequestListener } from "node:http";
import { afterEach, expect, test } from "vitest";
import { fetchUpload } from "./upload-fetch.js";

let server: Server;
afterEach(async () => {
  server?.closeAllConnections();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});
async function listen(handler: RequestListener) {
  server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/upload`;
}

test("large uploads drain through bounded chunks and preserve every byte", async () => {
  const bytes = new Uint8Array(32 * 1024 * 1024).fill(42);
  let received = 0;
  let uploaded = false;
  const url = await listen((request, response) => {
    expect(request.headers["content-length"]).toBe(String(bytes.byteLength));
    request.on("data", (chunk: Buffer) => {
      received += chunk.byteLength;
      expect(chunk.every((byte) => byte === 42)).toBe(true);
      request.pause();
      setTimeout(() => request.resume(), 2);
    });
    request.on("end", () => response.end(JSON.stringify({ received })));
  });
  const startedAt = Date.now();
  const response = await fetchUpload(
    url,
    { method: "POST" },
    {
      bytes,
      deviceName: "Example collector",
      idleTimeoutMs: 2000,
      responseTimeoutMs: 300,
      onUploaded: () => {
        uploaded = true;
      },
    },
  );
  expect(Date.now() - startedAt).toBeGreaterThan(300);
  expect(uploaded).toBe(true);
  expect(await response.json()).toEqual({ received: bytes.byteLength });
});

test("a gateway response that stops mid-body stays bounded after uploading", async () => {
  const url = await listen((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(200);
      response.write('{"pending":');
    });
  });
  await expect(
    fetchUpload(
      url,
      { method: "POST" },
      {
        bytes: new Uint8Array([1]),
        deviceName: "Example collector",
        idleTimeoutMs: 1000,
        responseTimeoutMs: 40,
      },
    ),
  ).rejects.toThrow("after the upload completed");
});

test("a transport that stops draining gets an upload error instead of a backend error", async () => {
  const url = await listen((request) => {
    request.on("error", () => {});
    request.pause();
  });
  await expect(
    fetchUpload(
      url,
      { method: "POST" },
      {
        bytes: new Uint8Array(16 * 1024 * 1024),
        deviceName: "Example collector",
        idleTimeoutMs: 80,
      },
    ),
  ).rejects.toMatchObject({
    kind: "transient",
    message: expect.stringContaining("Uploads from Example collector"),
  });
});

test("upload redirects remain inspectable without replaying a streaming mutation", async () => {
  const destination = "https://access-login.example.com/login";
  const url = await listen((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(302, { Location: destination });
      response.end("Sign in");
    });
  });
  const response = await fetchUpload(
    url,
    { method: "POST" },
    {
      bytes: new Uint8Array([1]),
      deviceName: "Example collector",
      idleTimeoutMs: 1000,
      responseTimeoutMs: 1000,
    },
  );
  expect(response.status).toBe(302);
  expect(response.url).toBe(url);
  expect(response.headers.get("location")).toBe(destination);
  expect(await response.text()).toBe("Sign in");
});
