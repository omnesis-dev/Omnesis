// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { once } from "node:events";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { LibraryApi } from "./api.js";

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

  it("follows the proxy to another port, and nothing to another library", async () => {
    const ports: number[] = [];
    const servers = [0, 1].map((index) =>
      createServer((_, response) => {
        ports.push(index);
        response.setHeader("content-type", "application/json");
        response.end('{"ok":true}');
      }),
    );
    for (const server of servers) {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    }
    const [first, second] = servers.map(
      (server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
    const api = new LibraryApi({ url: first!, token, deviceId: "d1" });
    const ok = z.object({ ok: z.boolean() });
    try {
      await api.json("GET", "/status", ok);
      api.renew({ url: second!, token, deviceId: "d1" });
      await api.json("GET", "/status", ok);
      expect(ports).toEqual([0, 1]);
      for (const other of [
        { url: first!, token, deviceId: "d2" },
        { url: first!, token },
        { url: "https://library.example.com", token, deviceId: "d1" },
      ]) {
        expect(() => api.renew(other)).toThrow("another address");
      }
    } finally {
      api.close();
      for (const server of servers) server.close();
    }
  });

  it("sends what goes under the owner's session to the library's own address, not the proxy", async () => {
    const asked = { proxy: [] as string[], library: [] as unknown[] };
    const proxy = createServer((request, response) => {
      asked.proxy.push(request.url!);
      response.setHeader("content-type", "application/json");
      response.end('{"ok":true}');
    });
    const library = createServer((request, response) => {
      const { host, authorization, cookie } = request.headers;
      asked.library.push({ url: request.url, host, authorization, cookie });
      response.setHeader("content-type", "application/json");
      response.end('{"ok":true}');
    });
    for (const server of [proxy, library]) {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
    }
    const reached: (string | undefined)[] = [];
    const api = new LibraryApi(
      {
        url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
        token,
        capture: { url: "https://library.example.com" },
      },
      (connection) => {
        reached.push(connection.token);
        return Promise.resolve(connect((library.address() as AddressInfo).port, "127.0.0.1"));
      },
    );
    const ok = z.object({ ok: z.boolean() });
    try {
      await api.json("GET", "/status", ok);
      await api.json("POST", "/sign-in", ok, { credential: "none", body: {} });
      api.renew({ ...api.connection, token: "another" });
      await api.json("GET", "/owner", ok, { credential: { cookie: "session=1", csrfToken: "c" } });
      expect(asked.proxy).toEqual(["/status"]);
      const host = "library.example.com";
      expect(asked.library).toEqual([
        { url: "/sign-in", host, authorization: undefined, cookie: undefined },
        { url: "/owner", host, authorization: undefined, cookie: "session=1" },
      ]);
      expect(reached).toEqual([token, "another"]);
    } finally {
      api.close();
      proxy.close();
      library.close();
    }
  });

  it("says so when what answers at the library's own address is not the library", async () => {
    const api = new LibraryApi(
      { url: "http://127.0.0.1:9", token, capture: { url: "https://library.example.com" } },
      () => Promise.reject(new Error("The gateway certificate does not match its pin.")),
    );
    await expect(
      api.json("POST", "/sign-in", z.unknown(), { credential: "none" }),
    ).rejects.toThrow();
    api.close();
  });

  it.each([
    "http://library.example.com",
    "http://192.0.2.10:17600",
    "http://127.0.0.1.example.com",
    "ftp://127.0.0.1",
  ])("refuses to send a credential to %s in the clear", (url) => {
    expect(() => new LibraryApi({ url, token })).toThrow("requires an encrypted connection");
  });

  it("asks a read again when its kept-alive connection closed, and sends a change on a new one", async () => {
    // The library drops the second request on a connection, as it does when a request reaches a
    // connection it is closing for having been idle, and every request to /lost.
    const seen: { method: string | undefined; url: string | undefined; connection: number }[] = [];
    const connections = new Map<object, number>();
    const library = createServer((request, response) => {
      const { socket } = request;
      if (!connections.has(socket)) connections.set(socket, connections.size + 1);
      const connection = connections.get(socket)!;
      seen.push({ method: request.method, url: request.url, connection });
      if (
        request.url === "/lost" ||
        seen.filter((entry) => entry.connection === connection).length === 2
      ) {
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
        { method: "GET", url: "/status", connection: 1 },
        { method: "GET", url: "/status", connection: 1 },
        { method: "GET", url: "/status", connection: 2 },
      ]);
      // A change never goes on a kept connection, which may be the one the library is closing.
      await api.send("PATCH", "/config", { body: {} });
      await api.send("PATCH", "/config", { body: {} });
      expect(seen.slice(3)).toEqual([
        { method: "PATCH", url: "/config", connection: 3 },
        { method: "PATCH", url: "/config", connection: 4 },
      ]);
      // A change may have been carried out before its connection ended, so it is never repeated.
      await expect(api.send("PATCH", "/lost", { body: {} })).rejects.toMatchObject({
        code: "ECONNRESET",
      });
      expect(seen.slice(5)).toEqual([{ method: "PATCH", url: "/lost", connection: 5 }]);
      // Reads still go on the kept connection, and are asked again when it was closing.
      expect(await api.json("GET", "/status", ok)).toEqual({ ok: true });
      expect(seen.slice(6)).toEqual([
        { method: "GET", url: "/status", connection: 2 },
        { method: "GET", url: "/status", connection: 6 },
      ]);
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
