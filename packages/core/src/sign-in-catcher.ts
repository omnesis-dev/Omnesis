// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server } from "node:http";
import { readReturn, type CatchPlan, type SignInReturn } from "./sign-in-return.js";

const LIFETIME_MS = 15 * 60_000;

/** What the browser shows once the sign-in has come back, in the application's language. */
export interface CatcherPage {
  title: string;
  text: string;
}

export interface SignInCatcher {
  /** The first redirect that belongs to this sign-in, or null once closed or out of time. */
  readonly result: Promise<Exclude<SignInReturn, { kind: "ignored" }> | null>;
  close(): void;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The page answered to the browser. It holds no script and names no address. */
export function catcherHtml({ title, text }: CatcherPage): string {
  return (
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    `<title>${escapeHtml(title)}</title><style>:root{color-scheme:light dark}` +
    `body{font:17px/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto 0;padding:0 1.5rem}` +
    `h1{font-size:1.5rem}</style><h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`
  );
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port, host, exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

/**
 * Listens for the redirect of one sign-in, or answers null when the address is
 * taken. A collector on this computer holds it for a sign-in of its own, so a
 * taken address needs no message: the collector is already waiting there.
 *
 * `localhost` is both an IPv4 and an IPv6 address and a browser may try either,
 * so both have to be free. A computer without IPv6 has only the first.
 */
export async function catchSignIn(
  plan: CatchPlan,
  pages: { done: CatcherPage; refused: CatcherPage },
  lifetimeMs: number = LIFETIME_MS,
): Promise<SignInCatcher | null> {
  const servers: Server[] = [];
  let settle!: (value: Exclude<SignInReturn, { kind: "ignored" }> | null) => void;
  const result = new Promise<Exclude<SignInReturn, { kind: "ignored" }> | null>((resolve) => {
    settle = resolve;
  });
  let isClosed = false;
  const close = (): void => {
    if (isClosed) return;
    isClosed = true;
    clearTimeout(deadline);
    settle(null);
    for (const server of servers) {
      server.close();
      // The page that ended the sign-in may still be on its way to the browser.
      setTimeout(() => server.closeAllConnections(), 500).unref();
    }
  };
  const deadline = setTimeout(close, lifetimeMs);
  deadline.unref();

  const hosts =
    plan.host === "localhost"
      ? ["127.0.0.1", "::1"]
      : [plan.host === "[::1]" ? "::1" : "127.0.0.1"];
  for (const host of hosts) {
    const server = createServer({ maxHeaderSize: 16_384, requestTimeout: 10_000 }, (req, res) => {
      const answer = readReturn(plan, {
        method: req.method ?? "",
        host: req.headers.host,
        target: req.url ?? "",
      });
      const page = answer.kind === "refused" ? pages.refused : pages.done;
      res.writeHead(answer.kind === "ignored" ? 404 : 200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        Connection: "close",
      });
      res.end(answer.kind === "ignored" ? "" : catcherHtml(page));
      if (answer.kind !== "ignored") settle(answer);
    });
    server.maxConnections = 16;
    try {
      await listen(server, plan.port, host);
      server.on("error", close);
      servers.push(server);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (host === "::1" && servers.length > 0 && code !== "EADDRINUSE" && code !== "EACCES") {
        continue;
      }
      close();
      return null;
    }
  }
  return { result, close };
}
