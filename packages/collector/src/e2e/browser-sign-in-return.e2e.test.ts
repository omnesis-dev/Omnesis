// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { TEST_EXTENSION_ID } from "@omnesis/extension/scripts/test-manifest";
import {
  extensionBrowserAvailable,
  launchExtension,
  type ExtensionBrowser,
} from "./extension-browser.js";
import {
  FakeOAuthProvider,
  serveProvider,
  type FakeOAuthClient,
  type TestServer,
} from "./fake-oauth-provider.js";
import {
  MultiCollectorHarness,
  getFreePort,
  type PairedCollector,
} from "./multi-collector-harness.js";
import type { AddressInfo } from "node:net";
import type { Page, Worker } from "playwright";

/**
 * The extension bringing a sign-in back from a `localhost` address the browser
 * cannot open: the built extension in a real Chromium, the portal of a real
 * gateway, and a provider that checks the code it is given. The first two
 * sign-ins go through the portal's Add source page; the others start several
 * at once through the module that page uses, `portal/js/lib/sign-in-bridge.js`.
 */

declare const chrome: {
  storage: { session: { get(key: null): Promise<Record<string, unknown>> } };
  tabs: { query(query: object): Promise<Array<{ id?: number; url?: string }>> };
};

const available = extensionBrowserAvailable("browser-sign-in-return.e2e");
const SOURCE = "example-files";
const WAIT = { timeout: 30_000 };
const SIGN_IN_PAGE = `chrome-extension://${TEST_EXTENSION_ID}/sign-in.html`;

/** Starts sign-ins from a portal page as its Add source page does, any number at a time. */
const PORTAL_DRIVER = `
import { apiFetch } from "/portal/js/api.js";
import { watchSignIn } from "/portal/js/lib/sign-in-bridge.js";
import { catchPlan, readReturnAddress } from "/portal/vendor/omnesis-sign-in-return.js";

export const signIns = new Map();

export async function answered(url) {
  const watch = await watchSignIn(url, () => {});
  watch?.cancel();
  return watch !== null;
}

export async function signIn(flowId, url) {
  const watch = await watchSignIn(url, (address) => finish(flowId, url, address).then(watch.finish));
  if (!watch) return false;
  signIns.set(flowId, watch);
  window.open(url, "_blank", "noopener");
  return true;
}

async function finish(flowId, url, address) {
  const api = "/admin/auth-flows/" + flowId;
  const post = (path, body) =>
    apiFetch(api + path, {
      method: "POST",
      body: JSON.stringify(body),
    });
  const back = readReturnAddress(catchPlan(url), address);
  if (back.kind === "refused") {
    return (await post("/cancel", { reason: "denied" })).ok ? "refused" : "failed";
  }
  if (!(await post("/code", { code: back.code, scope: back.scope })).ok) return "failed";
  for (;;) {
    const { state } = await (await apiFetch(api)).json();
    if (state === "completed") return "done";
    if (state === "error") return "failed";
    // stability-ok: the pause between two reads of the state this loop waits for.
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
`;

interface DrivenWindow {
  driver: {
    signIns: Map<string, { finish(outcome: string): void }>;
    answered(url: string): Promise<boolean>;
    signIn(flowId: string, url: string): Promise<boolean>;
  };
}

describe.skipIf(!available)("a sign-in brought back by the browser extension", () => {
  const harness = new MultiCollectorHarness({
    extraGatewayEnv: { OMNESIS_EXPERIMENTAL: "1" },
  });
  const client = {
    id: "fictional-files",
    secret: "fictional-secret",
    redirectUris: [] as string[],
  } satisfies FakeOAuthClient;
  const provider = new FakeOAuthProvider([client]);
  let providerServer: TestServer;
  let collector: PairedCollector;
  let browser: ExtensionBrowser;
  /** A redirect address nothing on this computer listens on. */
  let deadRedirect: string;
  const signedIn = new Set<string>();

  beforeAll(async () => {
    await harness.start();
    await signInAnywhere(true);
    collector = await harness.addCollector({
      name: "study",
      hostableSourceTypes: [SOURCE],
      descriptors: [
        {
          id: SOURCE,
          name: "Example Files",
          description: "Invented files",
          provider: { id: "files", name: "Files" },
          authType: "oauth",
          params: [],
          hasAuthFlow: true,
          acceptsAuthCode: true,
        },
      ],
    });
    providerServer = await serveProvider(provider);
    browser = await launchExtension();
    await browser.context.route("**/portal/sign-in-driver.js", (route) =>
      route.fulfill({ body: PORTAL_DRIVER, contentType: "text/javascript" }),
    );
    deadRedirect = `http://localhost:${await getFreePort()}/oauth2callback`;
    client.redirectUris.push(deadRedirect);
  }, 240_000);

  afterAll(async () => {
    await browser?.close();
    await providerServer?.close();
    await harness.destroy();
  }, 60_000);

  // A portal left open holds connections that a browser allows only a few of.
  afterEach(async () => {
    const [first, ...rest] = browser.context.pages();
    for (const page of rest) await page.close();
    await first?.goto("about:blank");
  });

  const signInAnywhere = (enabled: boolean) =>
    harness.json("/admin/lab/signInAnywhere", {
      method: "PUT",
      body: JSON.stringify({ enabled }),
    });
  const worker = async (): Promise<Worker> =>
    browser.context.serviceWorkers()[0] ?? browser.context.waitForEvent("serviceworker");
  const tabUrls = async () =>
    (await (await worker()).evaluate(() => chrome.tabs.query({}))).map(({ url }) => url ?? "");
  const sessionState = async () =>
    JSON.stringify(await (await worker()).evaluate(() => chrome.storage.session.get(null)));

  async function openPortal(origin = harness.gatewayUrl): Promise<Page> {
    const page = await browser.context.newPage();
    // One session for every tab: signing in again ends the one the others use.
    const token = signedIn.has(origin)
      ? ""
      : `?token=${encodeURIComponent(harness.bootstrapToken)}`;
    await page.goto(`${origin}/portal/${token}`);
    signedIn.add(origin);
    await expect
      .poll(
        () => page.evaluate(async () => (await fetch("/admin/auth-flows")).status).catch(() => 0),
        WAIT,
      )
      .toBe(200);
    return page;
  }

  async function pairExtension(): Promise<void> {
    const { pairingCode } = await harness.json<{ pairingCode: string }>("/admin/devices/pair", {
      method: "POST",
      body: JSON.stringify({ name: "Study browser", kind: "browser" }),
    });
    const options = await browser.context.newPage();
    await options.goto(`chrome-extension://${TEST_EXTENSION_ID}/options.html`);
    await options.fill("#gateway-url", harness.gatewayUrl);
    await options.fill("#pairing-code", pairingCode);
    await options.click("#pair-submit");
    await options.fill("#profile-label", "Personal");
    await options.check("#capture-consent");
    await options.click("#capture-start");
    await options.locator("#paired").waitFor({ state: "visible", timeout: 30_000 });
    await options.close();
  }

  /** Starts a sign-in on the collector and returns the address its page is at. */
  async function startFlow(redirectUri = deadRedirect): Promise<{ flowId: string; url: string }> {
    const { flowId } = await harness.json<{ flowId: string }>("/admin/auth-flows", {
      method: "POST",
      body: JSON.stringify({ deviceId: collector.deviceId, sourceType: SOURCE }),
    });
    return challenge(flowId, redirectUri);
  }

  /** The collector asks for the sign-in of `flowId`, ending at `redirectUri`. */
  async function challenge(flowId: string, redirectUri: string) {
    const url = new URL("/authorize", providerServer.origin);
    url.search = new URLSearchParams({
      client_id: client.id,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "files.read",
      state: flowId,
    }).toString();
    collector.ws.emitEvent("auth.update", {
      flowId,
      type: "challenge",
      id: "first",
      challenge: { kind: "redirect", title: "Sign in", url: url.toString(), via: "loopback" },
      expectsAnswer: true,
    });
    await expect.poll(async () => (await flow(flowId)).state, WAIT).toBe("awaiting-user");
    return { flowId, url: url.toString() };
  }

  const flow = (flowId: string) =>
    harness.json<{ state: string; errorDetail?: { code?: string } }>(`/admin/auth-flows/${flowId}`);

  /** Loads {@link PORTAL_DRIVER} into the portal; Vitest rewrites an `import()` in a function. */
  const driver = (portal: Page) =>
    portal.evaluate(`import("/portal/sign-in-driver.js").then((it) => { window.driver = it; })`);

  const signInFromPortal = async (portal: Page, started: { flowId: string; url: string }) => {
    await driver(portal);
    return portal.evaluate(
      (it) => (window as unknown as DrivenWindow).driver.signIn(it.flowId, it.url),
      started,
    );
  };

  /** The provider's page the portal opens for `started`. */
  async function openSignIn(portal: Page, started: { flowId: string; url: string }): Promise<Page> {
    const opened = browser.context.waitForEvent("page", {
      predicate: async (page) => {
        await page.waitForURL(started.url);
        return true;
      },
    });
    const [page, answered] = await Promise.all([opened, signInFromPortal(portal, started)]);
    expect(answered).toBe(true);
    return page;
  }

  /** Adds the source on the portal's own page and opens the sign-in it asks for. */
  async function signInOnAddPage(portal: Page): Promise<{ flowId: string; page: Page }> {
    const begun = () => collector.receivedCommands.filter(({ type }) => type === "auth.begin");
    const before = begun().length;
    await portal.goto(`${harness.gatewayUrl}/portal/sources/add/${SOURCE}`);
    await expect.poll(() => begun().length, WAIT).toBe(before + 1);
    const { flowId } = begun().at(-1)!.payload as { flowId: string };
    await challenge(flowId, deadRedirect);
    // Shown once the extension answered; without it the page asks to paste.
    const link = portal.getByRole("link", { name: "Sign in", exact: true });
    await link.waitFor(WAIT);
    const [page] = await Promise.all([browser.context.waitForEvent("page"), link.click()]);
    return { flowId, page };
  }

  /** Exchanges the code the collector received, as the real one would. */
  async function finishOnCollector(flowId: string): Promise<void> {
    const received = () =>
      collector.receivedCommands.find(
        ({ type, payload }) =>
          type === "auth.code" && (payload as { flowId: string }).flowId === flowId,
      )?.payload as { code: string; scope?: string } | undefined;
    await expect.poll(received, WAIT).toBeDefined();
    const ok = provider.spend(received()!.code, client, deadRedirect);
    collector.ws.emitEvent("auth.complete", {
      flowId,
      ok,
      accountId: "maya.files@example.com",
      accountIds: ["maya.files@example.com"],
    });
    expect(ok).toBe(true);
  }

  async function expectSignInPage(page: Page, state: string, title: string): Promise<void> {
    await page.waitForURL(`${SIGN_IN_PAGE}#*`, WAIT);
    await page.locator(`body[data-state="${state}"]`).waitFor(WAIT);
    expect(await page.locator("h1").textContent()).toBe(title);
  }

  test("an unpaired extension does not answer the portal", async () => {
    const portal = await openPortal();
    expect(await signInFromPortal(portal, await startFlow())).toBe(false);

    // Paired while that portal is open: it is answered without a reload.
    await pairExtension();
    await expect
      .poll(async () => {
        const { url } = await startFlow();
        return portal.evaluate(
          (address) => (window as unknown as DrivenWindow).driver.answered(address),
          url,
        );
      }, WAIT)
      .toBe(true);
  }, 120_000);

  test("approving adds the source and leaves a page that says so", async () => {
    const portal = await openPortal();
    const { flowId, page } = await signInOnAddPage(portal);
    await page.click("#approve");
    await expectSignInPage(page, "finishing", "Finishing your sign-in…");
    // Nothing of the sign-in is kept once the portal has it.
    expect(await sessionState()).not.toContain(flowId);
    await finishOnCollector(flowId);
    await expectSignInPage(page, "done", "Signed in");
    expect((await flow(flowId)).state).toBe("completed");
    expect(provider.exchanges.at(-1)).toMatchObject({ status: 200 });
    await expect
      .poll(() => [...collector.configuredSources], WAIT)
      .toContain(`${SOURCE}:maya.files@example.com`);
  }, 120_000);

  test("while the feature is off, the add page asks to paste, with the extension paired", async () => {
    await signInAnywhere(false);
    try {
      const portal = await openPortal();
      const begun = () => collector.receivedCommands.filter(({ type }) => type === "auth.begin");
      const before = begun().length;
      await portal.goto(`${harness.gatewayUrl}/portal/sources/add/${SOURCE}`);
      await expect.poll(() => begun().length, WAIT).toBe(before + 1);
      const { flowId } = begun().at(-1)!.payload as { flowId: string };
      const { url } = await challenge(flowId, deadRedirect);
      await portal.getByText("It did not come back?").click(WAIT);
      await portal.locator(".add-source-way", { hasText: "Paste it yourself" }).click();
      await portal.locator(".add-source-auth-code-form input").waitFor(WAIT);
      expect(await portal.getByRole("link", { name: "Sign in", exact: true }).count()).toBe(0);
      const page = await browser.context.newPage();
      await page.goto(url);
      await page.click("#approve").catch(() => undefined);
      await expect.poll(tabUrls, WAIT).toContainEqual(expect.stringContaining(`${deadRedirect}?`));
      expect((await flow(flowId)).state).toBe("awaiting-user");
      await harness.json(`/admin/auth-flows/${flowId}/cancel`, { method: "POST" });
    } finally {
      await signInAnywhere(true);
    }
  }, 120_000);

  test("declining says so in the tab and in the portal", async () => {
    const portal = await openPortal();
    const { flowId, page } = await signInOnAddPage(portal);
    await page.click("#decline");
    await expectSignInPage(page, "refused", "Sign-in declined");
    expect(await flow(flowId)).toMatchObject({ state: "error", errorDetail: { code: "denied" } });
    await portal.getByText("Sign-in cancelled").waitFor(WAIT);
    expect(await portal.locator(".sources-banner-v2.error").count()).toBe(0);
  }, 120_000);

  test("a worker stopped while the person signs in still brings it back", async () => {
    const portal = await openPortal();
    const started = await startFlow();
    const page = await openSignIn(portal, started);
    await (await worker()).evaluate(() => Object.assign(globalThis, { sameWorker: true }));
    await browser.stopWorker();
    await page.click("#approve");
    await finishOnCollector(started.flowId);
    await expectSignInPage(page, "done", "Signed in");
    expect(await (await worker()).evaluate(() => "sameWorker" in globalThis)).toBe(false);
  }, 120_000);

  test("other localhost pages are left alone, dead or not", async () => {
    const dev = await listen("<title>My dev server</title>");
    const portal = await openPortal();
    const started = await startFlow();
    const page = await openSignIn(portal, started);
    const port = new URL(deadRedirect).port;
    const others = [
      `http://localhost:${port}/`,
      `http://localhost:${port}/other?code=1&state=${started.flowId}`,
      `http://localhost:${port}/oauth2callback?code=1&state=someone-else`,
      `http://127.0.0.1:${port}/oauth2callback?code=1&state=${started.flowId}`,
      `${dev.origin}/oauth2callback?code=1&state=${started.flowId}`,
    ];
    for (const url of others) {
      const other = await browser.context.newPage();
      await other.goto(url).catch(() => undefined);
    }
    // The worker takes failures in order, so once the real one is done with,
    // these have been seen and passed over.
    await page.click("#approve");
    await finishOnCollector(started.flowId);
    await expectSignInPage(page, "done", "Signed in");
    expect(await tabUrls()).toEqual(expect.arrayContaining(others));
    expect(await sessionState()).not.toContain("someone-else");
    await dev.close();
  }, 120_000);

  test("a page that something on this computer serves is not touched", async () => {
    const taken = await listen("<title>Taken by the collector</title>");
    const redirect = `${taken.origin}/oauth2callback`;
    client.redirectUris.push(redirect);
    const portal = await openPortal();
    const started = await startFlow(redirect);
    const page = await openSignIn(portal, started);
    await page.click("#approve");
    await expect.poll(() => page.title(), WAIT).toBe("Taken by the collector");
    // The collector finished it itself, so the portal only reports the end.
    collector.ws.emitEvent("auth.complete", { flowId: started.flowId, ok: true });
    await portal.evaluate(
      (flowId) => (window as unknown as DrivenWindow).driver.signIns.get(flowId)!.finish("done"),
      started.flowId,
    );
    await expect.poll(sessionState, WAIT).not.toContain(started.flowId);
    expect(page.url().startsWith(redirect)).toBe(true);
    expect(taken.requests()).toBe(1);
    await taken.close();
  }, 120_000);

  test("two portal tabs each get their own sign-in back, and a closed one leaves the address", async () => {
    const portals = [await openPortal(), await openPortal(), await openPortal()] as const;
    const flows = [await startFlow(), await startFlow(), await startFlow()] as const;
    const pages: Page[] = [];
    for (const index of [0, 1, 2] as const) {
      pages.push(await openSignIn(portals[index], flows[index]));
    }
    await portals[2].close();
    await pages[2]!.click("#approve");
    await pages[1]!.click("#approve");
    await expectSignInPage(pages[1]!, "finishing", "Finishing your sign-in…");
    await finishOnCollector(flows[1].flowId);
    await expectSignInPage(pages[1]!, "done", "Signed in");
    expect((await flow(flows[0].flowId)).state).toBe("awaiting-user");
    await pages[0]!.click("#approve");
    await finishOnCollector(flows[0].flowId);
    await expectSignInPage(pages[0]!, "done", "Signed in");

    // Nobody was there to take the third: its address is still there to copy.
    expect(await tabUrls()).toContainEqual(expect.stringContaining(`state=${flows[2].flowId}`));
    expect((await flow(flows[2].flowId)).state).toBe("awaiting-user");
  }, 120_000);

  test("the portal at an address the extension is not paired with hears nothing", async () => {
    const portal = await openPortal(`https://127.0.0.1:${harness.gatewayPort}`);
    expect(await signInFromPortal(portal, await startFlow())).toBe(false);
  }, 120_000);

  test("no page of a sign-in was captured", async () => {
    const { count } = await harness.json<{ count: number }>("/documents/count/web");
    expect(count).toBe(0);
  });

  test("unpairing stops the answers, in a portal that is already open too", async () => {
    const portal = await openPortal();
    const options = await browser.context.newPage();
    options.on("dialog", (dialog) => void dialog.accept());
    await options.goto(`chrome-extension://${TEST_EXTENSION_ID}/options.html`);
    await options.click("#unpair");
    await options.locator("#onboarding-connect").waitFor({ state: "visible", timeout: 30_000 });
    expect(await signInFromPortal(portal, await startFlow())).toBe(false);
  }, 120_000);

  /** Something real listening on a port of this computer. */
  async function listen(body: string) {
    let count = 0;
    const server: Server = createServer((request, response) => {
      if (request.url?.startsWith("/oauth2callback")) count += 1;
      response.writeHead(200, { "content-type": "text/html" }).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
    return {
      origin: `http://localhost:${(server.address() as AddressInfo).port}`,
      requests: () => count,
      close: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    };
  }
});
