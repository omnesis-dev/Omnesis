// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, request, type Server } from "node:http";
import { afterEach, describe, expect, test } from "vitest";
import { catchSignIn, catcherHtml, type SignInCatcher } from "./sign-in-catcher.js";
import type { AddressInfo } from "node:net";

const pages = {
  done: { title: "Signed in", text: "You can close this tab." },
  refused: { title: "Not signed in", text: "Nothing was connected." },
};
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function listening(server: Server, port = 0): Promise<number> {
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  cleanups.push(() => server.close());
  return (server.address() as AddressInfo).port;
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listening(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function open(lifetimeMs?: number): Promise<{ port: number; catcher: SignInCatcher }> {
  const port = await freePort();
  const catcher = await catchSignIn(
    { host: "localhost", port, path: "/cb", state: "s-1" },
    pages,
    lifetimeMs,
  );
  if (!catcher) throw new Error("the port was taken");
  cleanups.push(() => catcher.close());
  return { port, catcher };
}

function get(port: number, path: string, host = `localhost:${port}`) {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>(
    (resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      });
      req.on("error", reject);
      req.end();
    },
  );
}

describe("catching a sign-in on the browser's own computer", () => {
  test("ignores everything else, then hands over the code once", async () => {
    const { port, catcher } = await open();
    expect((await get(port, "/favicon.ico")).status).toBe(404);
    expect((await get(port, "/cb?code=x&state=other")).status).toBe(404);
    expect((await get(port, "/cb?code=x&state=s-1", `rebound.example.com:${port}`)).status).toBe(
      404,
    );
    const answer = await get(port, "/cb?code=abc&state=s-1&scope=read");
    expect(answer.status).toBe(200);
    expect(answer.body).toContain("Signed in");
    expect(answer.body).not.toContain("abc");
    expect(answer.headers).toMatchObject({
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    });
    await get(port, "/cb?code=second&state=s-1");
    expect(await catcher.result).toEqual({ kind: "code", code: "abc", scope: "read" });
  });

  test("reports a refusal", async () => {
    const { port, catcher } = await open();
    expect((await get(port, "/cb?error=access_denied&state=s-1")).body).toContain("Not signed in");
    expect(await catcher.result).toEqual({ kind: "refused", denied: true });
  });

  test("leaves the address to whoever holds it, and holds nothing itself", async () => {
    const server = createServer((_req, res) => res.end("collector"));
    const port = await listening(server);
    expect(
      await catchSignIn({ host: "localhost", port, path: "/cb", state: "s-1" }, pages),
    ).toBeNull();
    expect((await get(port, "/cb")).body).toBe("collector");
  });

  test("frees the address when closed and when its time is up", async () => {
    const { port, catcher } = await open();
    catcher.close();
    expect(await catcher.result).toBeNull();
    await listening(createServer(), port);

    const short = await open(20);
    expect(await short.catcher.result).toBeNull();
    await listening(createServer(), short.port);
  });

  test("escapes the page's text", () => {
    expect(catcherHtml({ title: "<b>", text: '"&' })).not.toMatch(/<b>|"&/);
  });
});
