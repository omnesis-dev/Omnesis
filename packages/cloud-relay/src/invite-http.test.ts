// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer } from "node:http";
import { afterEach, expect, test } from "vitest";
import { closeServer, listen } from "../test/support.js";
import { InviteHttp } from "./invite-http.js";
import type { RelayError } from "./tunnels.js";

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await closeServer(server);
});

async function serve() {
  const pages = new InviteHttp("https://relay.example.test");
  const server = createServer((req, res) => {
    try {
      if (!pages.handle(req, res)) res.writeHead(404).end();
    } catch (error) {
      res.writeHead((error as RelayError).status).end();
    }
  });
  servers.push(server);
  return listen(server);
}

test("the invite page and its script are served with a strict policy, and nothing else is", async () => {
  const url = await serve();
  const page = await fetch(`${url}/invite`);
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(page.headers.get("cache-control")).toBe("no-store");
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  const html = await page.text();
  expect(html).toContain('<script type="module" src="/invite/script.js">');
  expect(html).toContain("Settings, then Connectivity, then Omnesis account");
  // The script shows one of the two states once it has read the fragment; neither shows before.
  expect(html).toContain('<div id="invite-missing" hidden><h1>This link has no invite in it</h1>');
  expect(html).toContain(
    '<div id="invite-found"><h1 id="invite-heading">You\'re invited to Omnesis</h1>',
  );
  // As served it describes an invite-only relay; the closed notice waits for the relay to say so,
  // and links to where news of accounts reopening is posted.
  expect(html).toContain('<div id="invite-closed" hidden><p>Omnesis accounts are closed for now.');
  expect(html).toContain('<a href="https://omnesis.dev" rel="noopener noreferrer">omnesis.dev</a>');
  expect(html).toContain('<div id="invite-use"><h2 id="invite-use-heading">Use it</h2>');
  expect(html).toContain('<code id="invite-command"></code>');
  // A small copy button sits beside the invite and beside the command, not a large one below.
  expect(html).toContain(
    '<p id="invite-value" class="code long"></p><button type="button" id="invite-copy" class="copy" aria-label="Copy invite link"',
  );
  expect(html).toContain(
    '<code id="invite-command"></code></p><button type="button" id="command-copy" class="copy" aria-label="Copy command"',
  );
  expect(html).not.toContain(">Copy invite<");
  // The terminal's way stands apart from the portal's steps.
  expect(html).toContain(
    '<p class="terminal">Or, on the computer that runs your gateway, connect from a terminal:</p>',
  );
  expect(html).toContain('<link rel="stylesheet" href="/invite/style.css">');
  const style = await fetch(`${url}/invite/style.css`);
  expect(style.headers.get("content-type")).toBe("text/css; charset=utf-8");
  expect(style.headers.get("content-security-policy")).toContain("style-src 'self'");
  const css = await style.text();
  expect(css).toContain(".terminal{margin-top:2.5rem}");
  // A hidden part stays hidden, even a copy row whose own rule makes it a flex box.
  expect(css).toContain("[hidden]{display:none!important}");
  expect(css).toContain("button.copy{");
  const script = await fetch(`${url}/invite/script.js`);
  expect(script.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
  expect(await script.text()).toMatch(/^\(function installInviteUI\(\)/);
  expect((await fetch(`${url}/invite`, { method: "POST" })).status).toBe(405);
  expect((await fetch(`${url}/invite/other`)).status).toBe(404);
  expect((await fetch(`${url}/invites`)).status).toBe(404);
});
