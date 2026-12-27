// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { installVerified } from "./helper.js";
import { withMediaProxy } from "./media-proxy.js";
import { Refused, type ReadPublic } from "./public.js";

const bytes = Buffer.from("fixture");
const asset = ["fixture", createHash("sha256").update(bytes).digest("hex")] as const;
const signal = new AbortController().signal;
describe("pinned helper cache", () => {
  it("checks the digest before installing and before reuse, without trusting redirects", async () => {
    const dir = await mkdtemp(join(tmpdir(), "share-helper-"));
    const read = vi.fn<ReadPublic>(async (url, { check }) => {
      expect(() => check!(url)).not.toThrow();
      expect(() => check!(new URL("https://example.org/asset"))).toThrow(Refused);
      return { body: bytes, url, type: "application/octet-stream" };
    });
    try {
      const path = await installVerified(dir, asset, signal, read);
      expect(await readFile(path)).toEqual(bytes);
      expect(await installVerified(dir, asset, signal, read)).toBe(path);
      await writeFile(path, "modified");
      await expect(installVerified(dir, asset, signal, read)).rejects.toThrow("Invalid helper");
      expect(read).toHaveBeenCalledOnce();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("leaves no partial executable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "share-helper-"));
    try {
      await expect(
        installVerified(dir, asset, signal, async (url) => ({
          url,
          body: Buffer.from("wrong"),
          type: "application/octet-stream",
        })),
      ).rejects.toThrow("digest");
      expect(await readdir(join(dir, "share-media"))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

function attempt(proxy: string, target: string, auth = true): Promise<void> {
  const url = new URL(proxy);
  return new Promise((resolve, reject) => {
    const req = request({
      host: url.hostname,
      port: url.port,
      path: target,
      method: "CONNECT",
      headers: auth
        ? {
            "Proxy-Authorization":
              "Basic " + Buffer.from(url.username + ":" + url.password).toString("base64"),
          }
        : {},
    });
    req.on("error", () => resolve());
    req.on("connect", (_res, socket) => {
      socket.destroy();
      reject(new Error("unexpected tunnel"));
    });
    req.end();
  });
}
it("requires per-process credentials, an exact host and TLS port, and fresh public DNS before any connect", async () => {
  const pin = vi.fn().mockRejectedValue(new Refused());
  const dial = vi.fn(() => {
    throw new Error("Unexpected connection");
  });
  await withMediaProxy(
    ["photos.example.org"],
    signal,
    async (proxy) => {
      await attempt(proxy, "photos.example.org:443", false);
      await attempt(proxy, "photos.example.org:80");
      await attempt(proxy, "photos.example.org.example.com:443");
      expect(pin).not.toHaveBeenCalled();
      await attempt(proxy, "photos.example.org:443");
    },
    { pin, connect: dial },
  );
  expect(pin).toHaveBeenCalledExactlyOnceWith("photos.example.org", signal);
  expect(dial).not.toHaveBeenCalled();
});
