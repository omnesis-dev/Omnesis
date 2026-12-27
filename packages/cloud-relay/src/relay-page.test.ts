// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { listen } from "../test/support.js";
import { AccountEnrollmentAuthority } from "./account-enrollment-proof.js";
import { listenForCompletion } from "./account-desktop-client.js";
import { RelayAccounts } from "./accounts.js";
import { RelaySessions } from "./identity.js";
import { brand, omnesisMark, pageStyle } from "./relay-page.js";
import { createCloudRelay } from "./server.js";

test("relay pages open with the portal's own mark, inline and decorative", async () => {
  const portal = await readFile(
    join(import.meta.dirname, "../../gateway/portal/img/omnesis-mark.svg"),
    "utf8",
  );
  const attribute = (source: string, name: string) =>
    new RegExp(` ${name}="([^"]+)"`).exec(source)![1];
  // The same drawing as the portal's sidebar, so the two cannot drift apart unnoticed.
  expect(attribute(omnesisMark, "d")).toBe(attribute(portal, "d"));
  expect(attribute(omnesisMark, "viewBox")).toBe(attribute(portal, "viewBox"));
  expect(omnesisMark).toContain('aria-hidden="true"');
  // Nothing a strict Content-Security-Policy would refuse or fetch: no style, script or link.
  expect(omnesisMark).not.toMatch(/style=|<style|<script|href=|url\(/);
  expect(brand).toBe(`<p class="brand">${omnesisMark}Omnesis</p>`);
});

test("every page a person sees carries the mark before the name, under an unchanged strict policy", async () => {
  const origin = "https://relay.example.test";
  const accounts = new RelayAccounts(":memory:");
  const relay = createCloudRelay({
    accounts,
    sessions: new RelaySessions(randomBytes(32)),
    controlOrigin: origin,
    accountSignIn: {
      enrollmentAuthority: new AccountEnrollmentAuthority(
        origin,
        generateKeyPairSync("ed25519").privateKey,
      ),
      signup: { policy: "open" },
    },
  });
  const url = await listen(relay.server);
  const loopback = await listenForCompletion();
  try {
    for (const path of [
      "/_relay/account",
      "/_relay/connect",
      "/_relay/v3/signup/complete",
      "/_relay/v3/desktop/complete",
    ]) {
      const response = await fetch(url + path),
        page = await response.text();
      expect(response.status, path).toBe(200);
      expect(page, path).toContain(`<main>${brand}`);
      const policy = response.headers.get("content-security-policy")!;
      expect(policy, path).toContain("default-src 'none'");
      expect(policy, path).toContain("style-src 'self'");
      expect(policy, path).not.toMatch(/unsafe-inline|data:|https?:/);
    }
    const style = await (await fetch(url + "/_relay/account/style.css")).text();
    // Centred over the column and sized to the name beside it, in the portal's blue for either
    // colour scheme.
    expect(style).toMatch(/\.brand\{[^}]*justify-content:center[^}]*font-size:1\.5rem[^}]*\}/);
    expect(style).toContain(".brand-mark{flex:none;width:2rem;height:2rem}");
    // A narrow column for a sign-in or a notice, the full one for the account, 16px from the edge.
    expect(style).toMatch(/main\{[^}]*max-width:28rem[^}]*padding:var\(--top\) 1rem 4rem\}/);
    expect(style).toContain("main.wide{max-width:calc(768px + 2rem)}");
    // A line between two items of a list, and none before the first or after the last.
    expect(style).toContain(
      ".gateway-item+.gateway-item,.confirm+.gateway-item,.credential+.credential{border-top:1px solid var(--line)}",
    );
    expect(style).not.toMatch(/\.list\{|border-bottom/);
    // A gateway row's "…" is lighter than the account's: smaller dots in the muted colour, darker
    // on hover, focus or while open, on the same 44px target. The account's own "…" is unchanged.
    expect(style).toContain(
      ".row-more>button.more-button{margin:0;gap:.125rem;color:var(--muted)}.row-more>button.more-button span{width:.1875rem;height:.1875rem}",
    );
    expect(style).toContain(
      ".row-more>button.more-button:hover,.row-more>button.more-button:focus-visible,.row-more>button.more-button[aria-expanded=true]{color:var(--fg)}",
    );
    expect(style).toMatch(
      /button\.more-button\{width:2\.75rem;min-height:2\.75rem;margin:0 -\.75rem 0 0;[^}]*gap:\.1875rem;[^}]*color:var\(--fg\)\}/,
    );
    expect(style).toContain(".more-button span{width:.3125rem;height:.3125rem;");
    expect(style).toContain(".brand-mark path{fill:var(--mark)}");
    expect(style.match(/--mark:#[0-9a-f]{6}/g)).toEqual(["--mark:#1f6feb", "--mark:#58a6ff"]);
    // The page a desktop sign-in ends on is served by the device itself, carrying the same style.
    const local = await fetch(`http://127.0.0.1:${loopback.port}/`);
    const page = await local.text();
    expect(page).toContain(`<style>${pageStyle}</style>`);
    expect(page).toContain(`<main>${brand}`);
    expect(style.startsWith(pageStyle)).toBe(true);
    expect(local.headers.get("content-security-policy")).not.toMatch(
      /unsafe-inline|'self'|data:|https?:/,
    );
  } finally {
    loopback.close();
    await relay.close();
    accounts.close();
  }
});

test("the page a sign-in ends on sends the person back to whichever Omnesis started it", async () => {
  const loopback = await listenForCompletion();
  try {
    const operationId = randomUUID(),
      completion = randomBytes(32).toString("base64url");
    loopback.expect(operationId);
    const page = await fetch(
      `http://127.0.0.1:${loopback.port}/omnesis/callback?${new URLSearchParams({ operationId, completion })}`,
    );
    expect(page.status).toBe(200);
    expect(loopback.completion()).toBe(completion);
    const text = await page.text();
    expect(text).toContain("go back to Omnesis");
    expect(text).not.toContain("terminal");
  } finally {
    loopback.close();
  }
});
