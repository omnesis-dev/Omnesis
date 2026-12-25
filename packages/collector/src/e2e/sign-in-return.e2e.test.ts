// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A provider's sign-in, from the portal's button to the added source, in a
 * real Chromium: the real portal and gateway, the real collector command
 * channel and sign-in subprocess, and the shipped Google, Google Activity,
 * Notion, Strava and Outlook code. Only the providers' own servers are
 * replaced, by one that refuses what they refuse.
 *
 * The browser runs as on a computer other than the collector's: `localhost`
 * is dead in it unless a test says otherwise.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import { DEFAULT_SIGN_IN_PAGE, readProviderCredentials } from "@omnesis/core";
import googleActivityDefinition from "@omnesis/provider-google-activity";
import googleDefinition from "@omnesis/provider-google";
import notionDefinition from "@omnesis/provider-notion";
import outlookDefinition from "@omnesis/provider-outlook";
import stravaDefinition from "@omnesis/provider-strava";
import { SourceType } from "@omnesis/types";
import { extractDescriptors } from "../source-descriptors.js";
import { SourceManager } from "../source-manager.js";
import { createSourceWsHandlers } from "../source-ws-handlers.js";
import { SyncEngine } from "../sync-engine.js";
import { FakeOAuthProvider, signInPageFile, type FakeAnswer } from "./fake-oauth-provider.js";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import type { AddressInfo } from "node:net";
import type { CollectorInternalConfig } from "../internal-config.js";

const DEFINITIONS = [
  googleDefinition,
  googleActivityDefinition,
  notionDefinition,
  stravaDefinition,
  outlookDefinition,
];
const DESCRIPTORS = DEFINITIONS.flatMap((definition) => extractDescriptors(definition));
const CAPABILITIES = {
  hostname: "study.example.com",
  platform: "linux",
  hostableSourceTypes: DESCRIPTORS.map((d) => SourceType(d.id)),
};
const browserAvailable = existsSync(chromium.executablePath());
if (!browserAvailable && process.env.CI) {
  throw new Error("sign-in-return.e2e: Chromium is required in CI");
}

const jwt = (claims: Record<string, unknown>) =>
  [{ alg: "none", typ: "JWT" }, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".") + ".";

const GOOGLE_ACCOUNT = "maya.reeves@example.com";
const OUTLOOK_ACCOUNT = "maya.outlook@example.com";
const NOTION_WORKSPACE = "11111111-2222-4333-8444-555555555555";
const STRAVA_ATHLETE = 555010;
const OUTLOOK_CLIENT = "00000000-0000-4000-8000-000000000001";

const CREDENTIALS = {
  google: {
    client_id: "555010-fictional.apps.googleusercontent.com",
    client_secret: "GOCSPX-fictional_secret_000000000",
  },
  "google-activity": {
    client_id: "555011-fictional.apps.googleusercontent.com",
    client_secret: "GOCSPX-fictional_secret_000000001",
  },
  notion: { client_id: "fictional-integration", client_secret: "secret_fictional" },
  strava: { client_id: "555010", client_secret: "ab".repeat(20) },
};

/** The providers, by the host their sign-in page is on. */
function makeProviders() {
  const page = DEFAULT_SIGN_IN_PAGE;
  const client = (key: keyof typeof CREDENTIALS, ...redirectUris: string[]) => ({
    id: CREDENTIALS[key].client_id,
    secret: CREDENTIALS[key].client_secret,
    redirectUris,
  });
  const now = Math.floor(Date.now() / 1000);
  return {
    "accounts.google.com": new FakeOAuthProvider(
      [
        client("google", "http://localhost:3000/oauth2callback", page),
        client("google-activity", "http://localhost:3004/oauth2callback", page),
      ],
      { refresh_token_expires_in: 180 * 86_400 },
    ),
    "api.notion.com": new FakeOAuthProvider(
      [client("notion", "http://localhost:3002/oauth2callback", page)],
      { workspace_id: NOTION_WORKSPACE, workspace_name: "Riverside", bot_id: "fictional-bot" },
    ),
    "www.strava.com": new FakeOAuthProvider(
      [client("strava", "http://localhost:3003/oauth2callback", page)],
      {
        expires_at: now + 21_600,
        athlete: { id: STRAVA_ATHLETE, firstname: "Maya", lastname: "Reeves" },
      },
    ),
    "login.microsoftonline.com": new FakeOAuthProvider(
      [{ id: OUTLOOK_CLIENT, redirectUris: ["http://localhost:3001/auth/callback"] }],
      {
        id_token: jwt({
          iss: "https://login.microsoftonline.com/fictional-tenant/v2.0",
          aud: OUTLOOK_CLIENT,
          sub: "fictional-subject",
          oid: "fictional-object",
          tid: "fictional-tenant",
          preferred_username: OUTLOOK_ACCOUNT,
          iat: now,
          exp: now + 3600,
        }),
        client_info: Buffer.from(
          JSON.stringify({ uid: "fictional-object", utid: "fictional-tenant" }),
        ).toString("base64url"),
      },
    ),
  };
}
type Providers = ReturnType<typeof makeProviders>;

/** What the providers' APIs answer the sign-in subprocess. */
function providerApi(
  providers: Providers,
  host: string,
  path: string,
  body: string,
  headers: Record<string, string>,
): FakeAnswer {
  const json = (value: unknown, status = 200): FakeAnswer => ({
    status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  });
  const tokenHosts: Record<string, keyof Providers> = {
    "oauth2.googleapis.com/token": "accounts.google.com",
    "api.notion.com/v1/oauth/token": "api.notion.com",
    "www.strava.com/oauth/token": "www.strava.com",
    "login.microsoftonline.com/consumers/oauth2/v2.0/token": "login.microsoftonline.com",
  };
  const issuer = tokenHosts[`${host}${path}`];
  if (issuer) return providers[issuer].exchange(body, headers);
  if (path === "/gmail/v1/users/me/profile") return json({ emailAddress: GOOGLE_ACCOUNT });
  if (host === "dataportability.googleapis.com" && path.endsWith("/accessType:check")) {
    return json({});
  }
  if (path === "/consumers/v2.0/.well-known/openid-configuration") {
    const base = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
    return json({
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      issuer: "https://login.microsoftonline.com/{tenantid}/v2.0",
      jwks_uri: "https://login.microsoftonline.com/consumers/discovery/v2.0/keys",
    });
  }
  return json({ error: `unexpected request to ${host}${path}` }, 404);
}

describe.skipIf(!browserAvailable)("a sign-in brought back to the portal", () => {
  const providers = makeProviders();
  const unexpected: string[] = [];
  let harness: MultiCollectorHarness;
  let scratch: string;
  let api: Server;
  let ws: GatewayWsClient;
  let engine: SyncEngine;
  let dispose: (() => Promise<void>) | undefined;
  let away: Browser;
  let here: Browser;
  let contexts: BrowserContext[] = [];

  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(`${harness.gatewayUrl}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${harness.bootstrapToken}`,
        "content-type": "application/json",
      },
    });
    if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };
  const configDir = () => join(scratch, "collector-config");
  const saveCredentials = (fileKey: keyof typeof CREDENTIALS, signInPage?: string) =>
    call(`/admin/credentials/${fileKey}`, {
      method: "POST",
      body: JSON.stringify({
        fields: { ...CREDENTIALS[fileKey], ...(signInPage ? { sign_in_page: signInPage } : {}) },
      }),
    });
  const sourceIds = async () =>
    (await call<{ items: Array<{ id: string }> }>("/admin/sources")).items.map(({ id }) => id);

  /** A signed-out browser profile that reaches the providers and the sign-in page. */
  async function profile(
    browser: Browser,
    { page: isPageUp = true }: { page?: boolean } = {},
  ): Promise<BrowserContext> {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: "en-US" });
    contexts.push(context);
    context.setDefaultTimeout(15_000);
    await context.route(/^https:\/\/(?!localhost)/, (route) => {
      const url = new URL(route.request().url());
      const provider = providers[url.host as keyof Providers];
      if (provider) return route.fulfill(provider.authorize(url.toString()));
      if (url.origin === new URL(DEFAULT_SIGN_IN_PAGE).origin && isPageUp) {
        return route.fulfill(signInPageFile(url.pathname));
      }
      if (url.origin !== new URL(DEFAULT_SIGN_IN_PAGE).origin) unexpected.push(url.host);
      return route.abort("connectionrefused");
    });
    return context;
  }

  async function openPortal(context: BrowserContext): Promise<Page> {
    const page = await context.newPage();
    await page.goto(
      `${harness.gatewayUrl}/portal/?token=${encodeURIComponent(harness.bootstrapToken)}`,
    );
    await page.locator("nav.sidebar-nav").waitFor();
    return page;
  }

  async function startAdding(portal: Page, type: string): Promise<void> {
    await portal.goto(`${harness.gatewayUrl}/portal/sources/add/${type}`);
  }

  /** The tab that opens when `click` runs. */
  async function tabOf(portal: Page, click: () => Promise<void>): Promise<Page> {
    const [tab] = await Promise.all([portal.context().waitForEvent("page"), click()]);
    await tab.waitForLoadState("domcontentloaded").catch(() => {});
    return tab;
  }
  const signIn = (portal: Page) =>
    tabOf(portal, () => portal.getByRole("link", { name: "Sign in", exact: true }).click());

  const expectAdded = (id: string) =>
    waitForCondition(async () => (await sourceIds()).includes(id), 20_000, `${id} was added`);

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), "omnesis-sign-in-e2e-"));
    mkdirSync(configDir());
    api = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const headers = req.headers as Record<string, string>;
        const host = headers["x-meant-for"] ?? "";
        const { pathname } = new URL(req.url ?? "/", "http://localhost");
        const answer = providerApi(
          providers,
          host,
          pathname,
          Buffer.concat(chunks).toString(),
          headers,
        );
        if (answer.status === 404) unexpected.push(`${host}${pathname}`);
        res.writeHead(answer.status, answer.headers).end(answer.body);
      });
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    const network = new URL("./fake-provider-network.mjs", import.meta.url);
    network.searchParams.set("to", `http://127.0.0.1:${(api.address() as AddressInfo).port}`);

    harness = new MultiCollectorHarness();
    await harness.start();
    const paired = await call<{ token: string }>("/admin/devices", {
      method: "POST",
      body: JSON.stringify({
        name: "study computer",
        kind: "collector",
        scopes: ["read", "write:*", "admin"],
        capabilities: CAPABILITIES,
      }),
    });
    const gateway = new HttpGatewayClient(harness.gatewayUrl, paired.token);
    engine = new SyncEngine(gateway);
    const manager = new SourceManager(
      engine,
      gateway,
      { sources: {}, defaultSyncInterval: "999999s" } satisfies CollectorInternalConfig,
      { definitions: DEFINITIONS, descriptors: DESCRIPTORS, configDir: configDir() },
    );
    const handlers = createSourceWsHandlers({
      sourceManager: manager,
      gateway,
      emitEvent: (type, payload) => ws.emitEvent(type, payload),
      authNodeArgs: ["--import", network.href],
    });
    ws = new GatewayWsClient(harness.gatewayUrl, paired.token, { capabilities: CAPABILITIES });
    ws.onCommand(async (command) => {
      const handled = handlers.handle(command);
      if (handled !== undefined) return handled;
      // An added source stays on the gateway: syncing it is another suite's
      // subject and would call the real provider from this process.
      return { ok: true };
    });
    ws.connect();
    await waitForCondition(() => Promise.resolve(ws.isAuthenticated()), 10_000, "connected");
    dispose = async () => {
      ws.disconnect();
      await engine.stopSyncLoopAndDrain();
    };
    await call("/admin/credentials/outlook", {
      method: "POST",
      body: JSON.stringify({ fields: { client_id: OUTLOOK_CLIENT } }),
    });
    const callbackPorts = [3000, 3001, 3002, 3003, 3004];
    [away, here] = await Promise.all([
      chromium.launch({
        args: [
          `--host-resolver-rules=${callbackPorts.map((p) => `MAP localhost:${p} 127.0.0.1:9`).join(",")}`,
        ],
      }),
      chromium.launch(),
    ]);
  }, 120_000);

  afterEach(async ({ task }) => {
    const shots = process.env.OMNESIS_E2E_SHOTS;
    if (shots && task.result?.state === "fail") {
      const pages = contexts.flatMap((context) => context.pages());
      for (const [index, page] of pages.entries()) {
        await page.screenshot({ path: join(shots, `${task.name.slice(0, 30)}-${index}.png`) });
      }
    }
    await Promise.all(contexts.map((context) => context.close()));
    contexts = [];
    expect(unexpected.splice(0)).toEqual([]);
  });

  afterAll(async () => {
    await Promise.all([away?.close(), here?.close()]);
    await dispose?.();
    await harness?.destroy();
    await new Promise((resolve) => (api ? api.close(resolve) : resolve(undefined)));
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }, 30_000);

  test.each([
    ["gmail", "google", `gmail:${GOOGLE_ACCOUNT}`],
    ["notion-pages", "notion", `notion-pages:${NOTION_WORKSPACE}`],
    ["strava-activities", "strava", `strava-activities:${STRAVA_ATHLETE}`],
  ] as const)("%s comes back through the sign-in page", async (type, fileKey, sourceId) => {
    await saveCredentials(fileKey, DEFAULT_SIGN_IN_PAGE);
    const portal = await openPortal(await profile(away));
    await startAdding(portal, type);
    const tab = await signIn(portal);
    await tab.locator("#approve").click();
    await tab.waitForURL(`${harness.gatewayUrl}/oauth/callback?**`);
    await expectAdded(sourceId);
  });

  test("Google Activity comes back through the sign-in page", async () => {
    await saveCredentials("google-activity", DEFAULT_SIGN_IN_PAGE);
    const type = DESCRIPTORS.find((d) => d.provider.id === "google-activity")!.id;
    const portal = await openPortal(await profile(away));
    await startAdding(portal, type);
    await portal.locator(".add-source-auth-card input").fill(GOOGLE_ACCOUNT);
    await portal.getByRole("button", { name: "Continue" }).click();
    const tab = await signIn(portal);
    await tab.locator("#approve").click();
    await tab.waitForURL(`${harness.gatewayUrl}/oauth/callback?**`);
    await expectAdded(`${type}:${GOOGLE_ACCOUNT}`);
  });

  test("declining at the provider says so in the portal and adds nothing", async () => {
    await saveCredentials("google", DEFAULT_SIGN_IN_PAGE);
    const before = await sourceIds();
    const portal = await openPortal(await profile(away));
    await startAdding(portal, "google-calendar");
    const tab = await signIn(portal);
    await tab.locator("#decline").click();
    await tab.waitForURL(`${harness.gatewayUrl}/oauth/callback?**`);
    await portal.locator(".sources-banner-v2.error").waitFor();
    expect(await sourceIds()).toEqual(before);
  });

  test("finished in another browser, the page gives an address to paste", async () => {
    await saveCredentials("google", DEFAULT_SIGN_IN_PAGE);
    const portal = await openPortal(await profile(away));
    await startAdding(portal, "google-drive");
    const link = await portal
      .getByRole("link", { name: "Sign in", exact: true })
      .getAttribute("href");
    const next = new URLSearchParams(new URL(link!).hash.slice(1)).get("next")!;
    const other = await (await profile(away)).newPage();
    await other.goto(next);
    await other.locator("#approve").click();
    await other.locator("#lost").waitFor();
    const address = await other.locator("#address").inputValue();
    await portal.getByText("It did not come back?").click();
    await portal.getByPlaceholder(/./).last().fill(address);
    await portal.getByRole("button", { name: "Submit code" }).click();
    await expectAdded(`google-drive:${GOOGLE_ACCOUNT}`);
  });

  test("with the page down, the other way pastes the localhost address", async () => {
    await saveCredentials("strava", DEFAULT_SIGN_IN_PAGE);
    const portal = await openPortal(await profile(away, { page: false }));
    await startAdding(portal, "strava-routes");
    const dead = await signIn(portal);
    expect(dead.url()).not.toContain("strava.com");
    await portal.getByText("It did not come back?").click();
    await portal.getByRole("button", { name: "Sign in another way" }).click();
    await portal.getByText("Continue here anyway").click();
    const tab = await tabOf(portal, () => portal.getByText("Open the sign-in page here").click());
    const failed = tab.waitForEvent("requestfailed");
    await tab.locator("#approve").click();
    const address = (await failed).url();
    expect(address).toContain("http://localhost:3003/oauth2callback?");
    await portal.locator(".add-source-auth-code-form input").fill(address);
    await portal.getByRole("button", { name: "Submit code" }).click();
    await expectAdded(`strava-routes:${STRAVA_ATHLETE}`);
  });

  test("credentials saved without the page gain it in place and keep the secret", async () => {
    await saveCredentials("notion");
    const portal = await openPortal(await profile(away));
    await startAdding(portal, "notion-databases");
    await portal.getByText("Make this sign-in come back by itself").click();
    await portal.getByRole("button", { name: "I added it, sign in again" }).click();
    const tab = await signIn(portal);
    await tab.locator("#approve").click();
    await expectAdded(`notion-databases:${NOTION_WORKSPACE}`);
    expect(await readProviderCredentials("notion", configDir())).toEqual({
      ...CREDENTIALS.notion,
      sign_in_page: DEFAULT_SIGN_IN_PAGE,
    });
  });

  test.each([
    ["outlook-email", undefined, `outlook-email:${OUTLOOK_ACCOUNT}`],
    ["google-contacts", "google", `google-contacts:${GOOGLE_ACCOUNT}`],
  ] as const)(
    "%s ends on localhost in a browser on the collector's computer",
    async (type, fileKey, sourceId) => {
      if (fileKey) await saveCredentials(fileKey);
      const portal = await openPortal(await profile(here));
      await startAdding(portal, type);
      const link = portal.locator(".add-source-auth-url-row a");
      const tab = await tabOf(portal, () => link.click());
      await tab.locator("#approve").click();
      await expectAdded(sourceId);
    },
  );

  test("Outlook is pasted from a browser on another computer", async () => {
    const portal = await openPortal(await profile(away));
    await startAdding(portal, "onedrive");
    const link = (await portal.locator(".add-source-auth-url-row a").getAttribute("href"))!;
    const tab = await portal.context().newPage();
    await tab.goto(link);
    const failed = tab.waitForEvent("requestfailed");
    await tab.locator("#approve").click();
    await portal.locator(".add-source-auth-code-form input").fill((await failed).url());
    await portal.getByRole("button", { name: "Submit code" }).click();
    await expectAdded(`onedrive:${OUTLOOK_ACCOUNT}`);
  });

  test("a client that cannot open the page is sent to localhost as before", async () => {
    await saveCredentials("notion", DEFAULT_SIGN_IN_PAGE);
    const { flowId } = await call<{ flowId: string }>("/admin/auth-flows", {
      method: "POST",
      body: JSON.stringify({ sourceType: "notion-pages", renders: ["redirect"] }),
    });
    let authUrl = "";
    await waitForCondition(
      async () => {
        const flow = await call<{ authUrl?: string }>(`/admin/auth-flows/${flowId}`);
        authUrl = flow.authUrl ?? "";
        return authUrl !== "";
      },
      15_000,
      "the sign-in address",
    );
    expect(new URL(authUrl).searchParams.get("redirect_uri")).toBe(
      "http://localhost:3002/oauth2callback",
    );
    await call(`/admin/auth-flows/${flowId}/cancel`, { method: "POST" });
  });
});
