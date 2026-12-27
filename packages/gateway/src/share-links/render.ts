// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { checkPage, checkText, readPublic, Refused } from "./public.js";

export function checkScript(page: URL, url: URL): void {
  if (url.origin !== page.origin || !/\.m?js$/i.test(url.pathname)) throw new Refused();
  checkPage(url);
}

// All browser networking fails closed. Feed the main document from the
// validated response and serve only bounded same-origin JS via our transport.
// Chromium's own sandbox is required; if unavailable, retain the static result.
export async function renderPage(url: URL, html: string): Promise<string> {
  const installed = [
    process.env.OMNESIS_SHARE_CHROMIUM_BIN,
    chromium.executablePath(),
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find((path) => path && existsSync(path));
  const browser = await chromium.launch({
    executablePath: installed,
    headless: true,
    chromiumSandbox: true,
    timeout: 5000,
    args: [
      "--proxy-server=http://proxy.invalid:1",
      "--proxy-bypass-list=<-loopback>",
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--disable-quic",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      "--disable-background-networking",
      "--disable-extensions",
      "--disable-sync",
      "--js-flags=--max-old-space-size=128",
    ],
  });
  try {
    const context = await browser.newContext({
      acceptDownloads: false,
      serviceWorkers: "block",
      permissions: [],
    });
    const signal = AbortSignal.timeout(6000);
    const page = await context.newPage();
    let loaded = false,
      remaining = 12;
    await context.routeWebSocket(/.*/, (socket) => socket.close());
    await context.route("**/*", async (route) => {
      try {
        const req = route.request();
        if (req.method() !== "GET" || req.frame() !== page.mainFrame()) throw new Refused();
        if (!loaded && req.resourceType() === "document" && req.url() === url.href) {
          loaded = true;
          await route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: html,
            headers: {
              "Content-Security-Policy":
                "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
              "Referrer-Policy": "no-referrer",
            },
          });
          return;
        }
        if (req.resourceType() !== "script" || --remaining < 0) throw new Refused();
        const { body } = await readPublic(new URL(req.url()), {
          signal,
          check: (candidate) => checkScript(url, candidate),
          limit: (type) =>
            ["application/javascript", "text/javascript"].includes(type) ? 512 * 1024 : 0,
        });
        checkText(body);
        await route.fulfill({ status: 200, contentType: "text/javascript", body });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 6000 });
    await page
      .waitForFunction("document.body && document.body.innerText.trim().length>120", undefined, {
        timeout: 1000,
      })
      .catch(() => {});
    return await page.evaluate<string>("document.documentElement.outerHTML.slice(0, 2000000)");
  } finally {
    await browser.close();
  }
}
