// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { once } from "node:events";
import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { LibraryApi } from "./api.js";
import type { AddressInfo } from "node:net";

const token = "test-token";

describe("the connection to a library", () => {
  it("goes through this computer's own proxy when the library is elsewhere", async () => {
    const seen: (string | undefined)[] = [];
    const proxy = createServer((request, response) => {
      seen.push(request.url, request.headers.authorization);
      response.setHeader("content-type", "application/json");
      response.end('{"ok":true}');
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const { port } = proxy.address() as AddressInfo;
    const api = new LibraryApi({
      url: `http://127.0.0.1:${port}`,
      token,
      certificatePEM: "the library's, which the proxy checks",
      capture: { url: "https://library.example.com" },
    });
    try {
      expect(await api.json("GET", "/status", z.object({ ok: z.boolean() }))).toEqual({ ok: true });
      expect(seen).toEqual(["/status", `Bearer ${token}`]);
      api.renew({ ...api.connection, token: "another" });
      await api.json("GET", "/status", z.object({ ok: z.boolean() }));
      expect(seen.at(-1)).toBe("Bearer another");
    } finally {
      api.close();
      proxy.close();
    }
  });

  it.each([
    "http://library.example.com",
    "http://192.0.2.10:17600",
    "http://127.0.0.1.example.com",
    "ftp://127.0.0.1",
  ])("refuses to send a credential to %s in the clear", (url) => {
    expect(() => new LibraryApi({ url, token })).toThrow("requires an encrypted connection");
  });

  it("asks a read again when the library closed its kept-alive connection under it", async () => {
    // The library drops the second request on a connection, as it does when a request reaches a
    // connection it is closing for having been idle.
    const seen: { method: string | undefined; connection: number }[] = [];
    const connections = new Map<object, number>();
    const library = createServer((request, response) => {
      const { socket } = request;
      if (!connections.has(socket)) connections.set(socket, connections.size + 1);
      const connection = connections.get(socket)!;
      seen.push({ method: request.method, connection });
      if (seen.filter((entry) => entry.connection === connection).length === 2) {
        socket.resetAndDestroy();
        return;
      }
      response.setHeader("content-type", "application/json");
      response.end('{"ok":true}');
    });
    library.listen(0, "127.0.0.1");
    await once(library, "listening");
    const { port } = library.address() as AddressInfo;
    const api = new LibraryApi({ url: `http://127.0.0.1:${port}`, token });
    const ok = z.object({ ok: z.boolean() });
    try {
      await api.json("GET", "/status", ok);
      expect(await api.json("GET", "/status", ok)).toEqual({ ok: true });
      expect(seen).toEqual([
        { method: "GET", connection: 1 },
        { method: "GET", connection: 1 },
        { method: "GET", connection: 2 },
      ]);
      // A change may have been carried out before the connection ended, so it is never repeated.
      await expect(api.json("PATCH", "/status", ok, { body: {} })).rejects.toMatchObject({
        code: "ECONNRESET",
      });
      expect(seen.slice(3)).toEqual([{ method: "PATCH", connection: 2 }]);
    } finally {
      api.close();
      library.close();
    }
  });

  it("opens web pages at the library's own address, not at the proxy", () => {
    const here = new LibraryApi({ url: "https://localhost:17600", token });
    expect(here.webPage("/portal/watches")).toBe("https://localhost:17600/portal/watches");
    const elsewhere = new LibraryApi({
      url: "http://127.0.0.1:50000",
      token,
      capture: { url: "https://library.example.com" },
    });
    expect(elsewhere.webPage("/portal/watches")).toBe("https://library.example.com/portal/watches");
    here.close();
    elsewhere.close();
  });
});
