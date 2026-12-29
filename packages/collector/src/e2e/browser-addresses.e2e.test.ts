// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { TEST_EXTENSION_ID } from "@omnesis/extension/scripts/test-manifest";
import {
  extensionBrowserAvailable,
  launchExtension,
  type ExtensionBrowser,
} from "./extension-browser.js";
import { AddressForward, FakeHostTailscale } from "./fake-host-tailscale.js";
import { getFreePort } from "./multi-collector-harness.js";
import { SyntheticE2EHarness } from "./synth-harness.js";
import type { Page } from "playwright";

/**
 * The built extension in a real Chromium, following its gateway from one
 * address to another: paired at A, it learns B from the gateway, which gets it
 * later; A goes away and a page read then arrives through B, once; the portal at
 * B can bring a `localhost` sign-in back and is never captured; A returns and is
 * used again; unpairing forgets both.
 *
 * Both names resolve to this computer inside Chromium alone, each to a port that
 * forwards to the one gateway, and B is found through a stand-in for the
 * `tailscale` command. Nothing leaves the computer. The Omnesis relay itself has
 * no part here: to the extension it is one more address the gateway lists.
 */

declare const chrome: {
  storage: { local: { get(key: null): Promise<Record<string, unknown>> } };
};

const available = extensionBrowserAvailable("browser-addresses.e2e");
const PAIRED_NAME = "paired.gateway.example.com";
const LATER_NAME = "study.tailnet.example.com";
const FIXTURE = "https://fixture.example.test";
const WAIT = { timeout: 45_000, interval: 250 };
const optionsUrl = `chrome-extension://${TEST_EXTENSION_ID}/options.html`;
const popupUrl = `chrome-extension://${TEST_EXTENSION_ID}/popup.html`;

const article = (name: string) =>
  `<!doctype html><title>${name} (fictional)</title><main><h1>${name} (fictional)</h1><p>An invented harbour logbook entry called ${name}, with enough readable prose for the extractor to keep: a calm morning, a repaired lantern, and a slow walk along the pier.</p><p>These additional fictional sentences make extraction stable for the headless browser.</p></main>`;

describe.skipIf(!available)("the extension follows its gateway between addresses", () => {
  const tailscale = new FakeHostTailscale();
  const harness = new SyntheticE2EHarness({
    gatewayMode: "stable",
    extraGatewayEnv: tailscale.env,
  });
  let browser: ExtensionBrowser;
  let a: AddressForward;
  let b: AddressForward;
  let paired: string;
  let later: string;

  beforeAll(async () => {
    await harness.start();
    a = new AddressForward(harness.gatewayPort);
    b = new AddressForward(harness.gatewayPort);
    await a.up();
    await b.up();
    paired = `https://${PAIRED_NAME}:${a.port}`;
    browser = await launchExtension({
      args: [`--host-resolver-rules=MAP ${PAIRED_NAME} 127.0.0.1, MAP ${LATER_NAME} 127.0.0.1`],
    });
    await browser.context.route(`${FIXTURE}/**`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: article(new URL(route.request().url()).pathname.slice(1)),
      }),
    );
  }, 240_000);

  afterAll(async () => {
    await browser?.close();
    await a?.down();
    await b?.down();
    await harness.destroy();
    tailscale.remove();
  }, 60_000);

  async function open(url: string): Promise<Page> {
    const page = await browser.context.newPage();
    await page.goto(url);
    return page;
  }

  async function storage(): Promise<Record<string, unknown>> {
    const worker =
      browser.context.serviceWorkers()[0] ?? (await browser.context.waitForEvent("serviceworker"));
    return worker.evaluate(() => chrome.storage.local.get(null));
  }

  const route = async () => {
    const stored = (await storage())["omnesis.gateway.route.v1"];
    return typeof stored === "string"
      ? (JSON.parse(stored) as { active: string; addresses: Array<{ origin: string }> })
      : null;
  };

  /** Opening the popup checks the gateway, as it does for a person. */
  async function openPopup(): Promise<void> {
    const popup = await open(popupUrl);
    await expect
      .poll(() => popup.locator("#state").getAttribute("data-state"), WAIT)
      .toMatch(/^(ready|syncing)$/);
    await popup.close();
  }

  const documents = async () =>
    (await harness.gatewayJson<{ count: number }>("/documents/count/web")).count;

  async function readPage(name: string): Promise<void> {
    const before = await documents();
    const page = await open(`${FIXTURE}/${name}`);
    await page.bringToFront();
    await expect.poll(documents, WAIT).toBe(before + 1);
    await page.close();
  }

  test("paired at one address, it learns the one the gateway gets later", async () => {
    const { pairingCode } = await harness.gatewayJson<{ pairingCode: string }>(
      "/admin/devices/pair",
      { method: "POST", body: JSON.stringify({ name: "Study browser", kind: "browser" }) },
    );
    const options = await open(optionsUrl);
    await options.fill("#gateway-url", paired);
    await options.fill("#pairing-code", pairingCode);
    await options.click("#pair-submit");
    await options.fill("#profile-label", "Personal");
    await options.check("#capture-consent");
    await options.click("#capture-start");
    await options.locator("#paired").waitFor({ state: "visible", timeout: 30_000 });
    await options.close();
    expect((await route())?.addresses ?? []).toEqual([]);

    later = tailscale.serve(LATER_NAME, b.port, harness.gatewayPort);
    await expect
      .poll(async () => {
        await openPopup();
        return (await route())?.addresses.map(({ origin }) => origin);
      }, WAIT)
      .toEqual([later]);
    expect((await route())?.active).toBe(paired);
  }, 90_000);

  test("a page read while the paired address is gone arrives through the other one, once", async () => {
    const pairing = (await storage())["omnesis.pairing.v1"];
    await a.down();
    await readPage("harbour-away");
    expect((await route())?.active).toBe(later);
    expect((await storage())["omnesis.pairing.v1"]).toBe(pairing);
    await openPopup();
  }, 90_000);

  test("a worker Chrome stopped goes on using the address that works", async () => {
    await browser.stopWorker();
    await readPage("harbour-restarted");
    expect((await route())?.active).toBe(later);
  }, 90_000);

  test("the portal at the other address brings a localhost sign-in back and is not captured", async () => {
    const before = await documents();
    const portal = await open(`${later}/portal/?token=${encodeURIComponent(harness.apiKey)}`);
    await portal.waitForLoadState("domcontentloaded");
    const dead = `http://localhost:${await getFreePort()}/callback`;
    const state = "invented-state";
    const signIn = `https://accounts.example.com/authorize?state=${state}&redirect_uri=${encodeURIComponent(dead)}`;
    // A string, because Vitest rewrites an `import()` written in a function.
    const watching = await portal.evaluate(
      `import("/portal/js/lib/sign-in-bridge.js").then(async ({ watchSignIn }) => {
        const watch = await watchSignIn(${JSON.stringify(signIn)}, (address) => { window.returned = address; });
        return watch !== null;
      })`,
    );
    expect(watching).toBe(true);
    const back = `${dead}?code=invented-code&state=${state}`;
    const provider = await browser.context.newPage();
    await provider.goto(back).catch(() => undefined);
    await expect.poll(() => portal.evaluate("window.returned"), WAIT).toBe(back);
    await provider.close();

    // Longer than a page is read for before it is captured.
    await portal.bringToFront();
    // stability-ok: the wait is the dwell a capture would need; no event marks one that never comes.
    await portal.waitForTimeout(8_000);
    expect(await documents()).toBe(before);
    await portal.close();
  }, 90_000);

  test("the paired address is used again once it answers", async () => {
    await a.up();
    await openPopup();
    await expect.poll(async () => (await route())?.active, WAIT).toBe(paired);
    await b.down();
    await readPage("harbour-home");
  }, 90_000);

  test("unpairing forgets every address", async () => {
    const options = await open(optionsUrl);
    await options.locator("#unpair").click();
    await expect.poll(route, WAIT).toBeNull();
    await options.close();
  }, 60_000);
});
