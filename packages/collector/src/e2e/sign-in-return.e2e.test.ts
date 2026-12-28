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
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { GatewayWsClient, HttpGatewayClient } from "@omnesis/gateway-client";
import {
  DEFAULT_SIGN_IN_PAGE,
  PASSED_OVER_ADDRESSES_FIELD,
  readProviderCredentials,
  RETURN_ADDRESSES_FIELD,
} from "@omnesis/core";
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

/** What the setup guides of these providers have their users register, in one saved value. */
const shownAddresses = async (
  call: <T>(path: string) => Promise<T>,
  fileKey: string,
): Promise<string> => {
  const { items } = await call<{
    items: Array<{ fileKey: string; spec: { fields: Array<{ name: string; default?: string }> } }>;
  }>("/admin/credentials");
  const { fields } = items.find((item) => item.fileKey === fileKey)!.spec;
  return fields.find(({ name }) => name === RETURN_ADDRESSES_FIELD)!.default!;
};

const DEFINITIONS = [
  googleDefinition,
  googleActivityDefinition,
  notionDefinition,
  stravaDefinition,
  outlookDefinition,
];
const DESCRIPTORS = DEFINITIONS.flatMap((definition) => extractDescriptors(definition));
const CAPABILITIES = {
  hostname: hostname(),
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
/** What the gateway's computer is called on the network, for a browser that is not on it. */
const GATEWAY_NAME = "study.example.com";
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

/** What is registered with each provider now. A test adds to it, as a user does in the console. */
const registered: Record<string, string[]> = {};

/** The providers, by the host their sign-in page is on. */
function makeProviders() {
  const page = DEFAULT_SIGN_IN_PAGE;
  const client = (key: keyof typeof CREDENTIALS, ...redirectUris: string[]) => ({
    id: CREDENTIALS[key].client_id,
    secret: CREDENTIALS[key].client_secret,
    redirectUris: (registered[key] = redirectUris),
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
  if (host === "api.notion.com" && path === "/v1/users") {
    return json({ object: "list", results: [], has_more: false, next_cursor: null });
  }
  if (host === "api.notion.com" && path === "/v1/users/me") {
    return json({ object: "user", id: "fictional-bot", type: "bot", bot: {} });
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
  const signInAnywhere = (enabled: boolean) =>
    call("/admin/lab/signInAnywhere", { method: "PUT", body: JSON.stringify({ enabled }) });
  const configDir = () => join(scratch, "collector-config");
  /** Saves what the guide would, or only the keys as an older collector did. */
  const saveCredentials = async (
    fileKey: keyof typeof CREDENTIALS,
    { list = true }: { list?: boolean } = {},
  ) =>
    call(`/admin/credentials/${fileKey}`, {
      method: "POST",
      body: JSON.stringify({
        fields: {
          ...CREDENTIALS[fileKey],
          ...(list ? { [RETURN_ADDRESSES_FIELD]: await shownAddresses(call, fileKey) } : {}),
        },
      }),
    });
  /** The address the portal is open on when away, as the owner's own domain. */
  const awayOrigin = () => originIn(away);
  const awayReturn = () => `${awayOrigin()}/oauth/callback`;
  const setDomain = (publicBaseUrl: string) =>
    call("/admin/config", {
      method: "PATCH",
      body: JSON.stringify({ gateway: { publicBaseUrl } }),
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
    await context.route(/^https:\/\/(?!localhost|study\.example\.com)/, (route) => {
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

  /** Where the portal is open in `browser`: under the gateway's network name when away. */
  const originIn = (browser: Browser | null) => {
    const url = new URL(harness.gatewayUrl);
    if (browser === away) url.hostname = GATEWAY_NAME;
    return url.origin;
  };
  const originOf = (page: Page) => originIn(page.context().browser());

  async function openPortal(context: BrowserContext): Promise<Page> {
    const page = await context.newPage();
    await page.goto(
      `${originOf(page)}/portal/?token=${encodeURIComponent(harness.bootstrapToken)}`,
    );
    await page.locator("nav.sidebar-nav").waitFor();
    return page;
  }

  async function startAdding(portal: Page, type: string): Promise<void> {
    await portal.goto(`${originOf(portal)}/portal/sources/add/${type}`);
    // A provider an earlier test signed in to offers that account first.
    const another = portal.getByText(/^\+ Connect a different/);
    await another.or(portal.locator(".add-source-auth-card")).first().waitFor();
    // Without one, the same step passes by itself while it looks for accounts.
    if (await another.isVisible()) await another.click({ timeout: 2_000 }).catch(() => {});
    await portal.locator(".add-source-auth-card").waitFor();
  }

  /** The tab that opens when `click` runs. */
  async function tabOf(portal: Page, click: () => Promise<void>): Promise<Page> {
    const [tab] = await Promise.all([portal.context().waitForEvent("page"), click()]);
    await tab.waitForLoadState("domcontentloaded").catch(() => {});
    return tab;
  }
  const signIn = (portal: Page) =>
    tabOf(portal, () => portal.getByRole("link", { name: "Sign in", exact: true }).click());

  /** Signs in where the browser cannot follow the redirect, and pastes the address it stopped at. */
  async function pasteFromHere(portal: Page): Promise<string> {
    const tab = await tabOf(portal, () =>
      portal.getByRole("link", { name: "Open the sign-in page" }).click(),
    );
    const failed = tab.waitForEvent("requestfailed");
    await tab.locator("#approve").click();
    const address = (await failed).url();
    await paste(portal, address);
    return address;
  }

  async function paste(portal: Page, address: string): Promise<void> {
    await portal.locator(".add-source-auth-code-form input").fill(address);
    await portal.locator(".add-source-auth-code-form button").click();
  }

  /** Leaves the sign-in on screen for the way called `name` in the list of ways. */
  async function pickWay(portal: Page, name: string | RegExp): Promise<void> {
    await portal.getByText("It did not come back?").click();
    await portal.locator(".add-source-way", { hasText: name }).click();
  }

  const expectAdded = (id: string) =>
    waitForCondition(async () => (await sourceIds()).includes(id), 20_000, `${id} was added`);

  beforeAll(async () => {
    // Google Activity is experimental: without this the sign-in subprocess does not know it.
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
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
    const preload = new URL("./fake-provider-network.mjs", import.meta.url);
    preload.searchParams.set("to", `http://127.0.0.1:${(api.address() as AddressInfo).port}`);

    harness = new MultiCollectorHarness({ extraGatewayEnv: { OMNESIS_EXPERIMENTAL: "1" } });
    await harness.start();
    await signInAnywhere(true);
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
    // A provider also looks things up from this process when its source is
    // added; those requests get the same answers as the sign-in subprocess.
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (["localhost", "127.0.0.1"].includes(url.hostname)) return realFetch(input, init);
      const answer = providerApi(providers, url.host, url.pathname, "", {});
      if (answer.status === 404) unexpected.push(`${url.host}${url.pathname}`);
      return Promise.resolve(new Response(answer.body, answer));
    });
    // Syncing an added source would call the real provider from this process.
    vi.spyOn(engine, "startSourceSyncLoops").mockResolvedValue(undefined);
    vi.spyOn(engine, "enableSource").mockResolvedValue(true);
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
      authNodeArgs: ["--import", preload.href],
    });
    ws = new GatewayWsClient(harness.gatewayUrl, paired.token, { capabilities: CAPABILITIES });
    ws.onCommand(async (command) => {
      const handled = handlers.handle(command);
      if (handled !== undefined) return handled;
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
    const network = [
      `MAP ${GATEWAY_NAME} 127.0.0.1`,
      ...callbackPorts.map((port) => `MAP localhost:${port} 127.0.0.1:9`),
    ];
    [away, here] = await Promise.all([
      chromium.launch({
        args: [`--host-resolver-rules=${network.join(",")}`],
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
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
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
  ] as const)(
    "%s comes back through the sign-in page, and again when signed in anew",
    async (type, fileKey, sourceId) => {
      await saveCredentials(fileKey);
      const portal = await openPortal(await profile(away));
      await startAdding(portal, type);
      const tab = await signIn(portal);
      await tab.locator("#approve").click();
      await tab.waitForURL(`${originOf(portal)}/oauth/callback?**`);
      await expectAdded(sourceId);

      ws.emitEvent("sync.status", {
        sourceId,
        providerId: sourceId.replace(type, fileKey),
        state: "needs-auth",
        errorMessage: "Sign in again.",
      });
      await portal.goto(`${originOf(portal)}/portal/sources`);
      await portal.getByRole("button", { name: "Reauthenticate" }).click();
      const again = await signIn(portal);
      await again.locator("#approve").click();
      await again.waitForURL(`${originOf(portal)}/oauth/callback?**`);
      await portal.getByText(/re-authenticated\.$/).waitFor();
      ws.emitEvent("sync.status", {
        sourceId,
        providerId: sourceId.replace(type, fileKey),
        state: "completed",
      });
    },
  );

  test("Google Activity comes back through the sign-in page", async () => {
    await saveCredentials("google-activity");
    const type = DESCRIPTORS.find((d) => d.provider.id === "google-activity")!.id;
    const portal = await openPortal(await profile(away));
    await startAdding(portal, type);
    await portal.locator(".add-source-auth-card input").fill(GOOGLE_ACCOUNT);
    await portal.getByRole("button", { name: "Continue" }).click();
    const tab = await signIn(portal);
    await tab.locator("#approve").click();
    await tab.waitForURL(`${originOf(portal)}/oauth/callback?**`);
    await expectAdded(`${type}:${GOOGLE_ACCOUNT}`);
  });

  test("declining at the provider says so in the portal and adds nothing", async () => {
    await saveCredentials("google");
    const before = await sourceIds();
    const portal = await openPortal(await profile(away));
    await startAdding(portal, "google-calendar");
    const tab = await signIn(portal);
    await tab.locator("#decline").click();
    await tab.waitForURL(`${originOf(portal)}/oauth/callback?**`);
    await portal.getByText("Sign-in cancelled").waitFor();
    expect(await portal.locator(".sources-banner-v2.error").count()).toBe(0);
    expect(await sourceIds()).toEqual(before);
  });

  test("a client secret the provider refuses is entered again, and the sign-in goes on", async () => {
    const right = CREDENTIALS.google;
    await saveCredentials("google");
    const saved = (await readProviderCredentials("google", configDir()))!;
    await call("/admin/credentials/google", {
      method: "POST",
      body: JSON.stringify({ fields: { ...saved, client_secret: "GOCSPX-mistyped" } }),
    });
    const portal = await openPortal(await profile(away));
    await startAdding(portal, "google-calendar");
    await (await signIn(portal)).locator("#approve").click();
    await portal.getByText("client ID or the client secret is wrong").waitFor();
    await portal.getByRole("button", { name: "Enter them again" }).click();
    const inputs = portal.getByRole("dialog").locator("form input");
    await inputs.nth(0).fill(right.client_id);
    await inputs.nth(1).fill(right.client_secret);
    await portal.getByRole("button", { name: "Save credentials" }).click();
    const tab = await signIn(portal);
    await tab.locator("#approve").click();
    await tab.waitForURL(`${originOf(portal)}/oauth/callback?**`);
    await expect.poll(() => readProviderCredentials("google", configDir())).toEqual(saved);
    await expect
      .poll(() => providers["accounts.google.com"].exchanges.at(-1))
      .toMatchObject({ status: 200 });
  });

  test("finished in another browser, the page gives an address to paste", async () => {
    await saveCredentials("google");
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
    await pickWay(portal, "Paste it yourself");
    await paste(portal, address);
    await expectAdded(`google-drive:${GOOGLE_ACCOUNT}`);
  });

  test("where the browser blocks site storage, the page says so and the other way works", async () => {
    await saveCredentials("google");
    const { exchanges } = providers["accounts.google.com"];
    const before = exchanges.length;
    const context = await profile(away);
    await context.addInitScript((origin) => {
      if (location.origin !== origin) return;
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("The operation is insecure.", "SecurityError");
        },
      });
    }, new URL(DEFAULT_SIGN_IN_PAGE).origin);
    const portal = await openPortal(context);
    await startAdding(portal, "google-calendar");
    const tab = await signIn(portal);
    await tab.locator("#no-storage").waitFor();
    // Blocked only on the way back, the page still hands over the address to paste.
    const link = await portal
      .getByRole("link", { name: "Sign in", exact: true })
      .getAttribute("href");
    await tab.goto(new URLSearchParams(new URL(link!).hash.slice(1)).get("next")!);
    await tab.locator("#approve").click();
    await tab.locator("#lost").waitFor();
    expect(await tab.locator("#address").inputValue()).toMatch(/[?&]code=/);

    await pickWay(portal, "http://localhost:");
    expect(await pasteFromHere(portal)).toContain("http://localhost:3000/oauth2callback?");
    await waitForCondition(
      () => Promise.resolve(exchanges.length > before),
      20_000,
      "the pasted code was exchanged",
    );
    expect(exchanges.at(-1)).toMatchObject({ status: 200 });
  });

  test("with the page down, the other way pastes the localhost address", async () => {
    await saveCredentials("strava");
    const { exchanges } = providers["www.strava.com"];
    const before = exchanges.length;
    const portal = await openPortal(await profile(away, { page: false }));
    await startAdding(portal, "strava-activities");
    const dead = await signIn(portal);
    expect(dead.url()).not.toContain("strava.com");
    await pickWay(portal, "http://localhost:");
    expect(await pasteFromHere(portal)).toContain("http://localhost:3003/oauth2callback?");
    await waitForCondition(
      () => Promise.resolve(exchanges.length > before),
      20_000,
      "the pasted code was exchanged",
    );
    expect(exchanges.at(-1)).toMatchObject({ status: 200 });
  });

  test("credentials saved before there was a list keep ending on localhost", async () => {
    // Entered again over saved ones, credentials keep the list those had.
    await call("/admin/credentials/notion", { method: "DELETE" });
    await saveCredentials("notion", { list: false });
    const portal = await openPortal(await profile(away));
    await startAdding(portal, "notion-databases");
    expect(await pasteFromHere(portal)).toContain("http://localhost:3002/oauth2callback?");
    await expectAdded(`notion-databases:${NOTION_WORKSPACE}`);
    expect(await readProviderCredentials("notion", configDir())).toEqual(CREDENTIALS.notion);
  });

  test("switched off after a list was saved, the sign-in ends on localhost and asks for nothing new", async () => {
    await saveCredentials("google");
    const saved = await readProviderCredentials("google", configDir());
    expect(saved).toHaveProperty(RETURN_ADDRESSES_FIELD);
    await signInAnywhere(false);
    try {
      const { items } = await call<{ items: Array<{ spec: unknown }> }>("/admin/credentials");
      const specs = JSON.stringify(items);
      expect(specs).toContain("http://localhost:3002/oauth2callback");
      expect(specs).not.toContain(RETURN_ADDRESSES_FIELD);
      expect(specs).not.toContain("{returnAddresses}");
      expect(specs).not.toContain(DEFAULT_SIGN_IN_PAGE);

      const { exchanges } = providers["accounts.google.com"];
      const before = exchanges.length;
      const portal = await openPortal(await profile(away));
      await startAdding(portal, "google-contacts");
      expect(await portal.getByText("It did not come back?").count()).toBe(0);
      expect(await portal.locator(".add-source-way").count()).toBe(0);
      expect(await pasteFromHere(portal)).toContain("http://localhost:3000/oauth2callback?");
      await waitForCondition(
        () => Promise.resolve(exchanges.length > before),
        20_000,
        "the pasted code was exchanged",
      );
      expect(exchanges.at(-1)).toMatchObject({ status: 200 });
      expect(await readProviderCredentials("google", configDir())).toEqual(saved);
    } finally {
      await signInAnywhere(true);
    }
  });

  test.each([
    ["outlook-email", undefined, false, `outlook-email:${OUTLOOK_ACCOUNT}`],
    ["google-contacts", "google", false, `google-contacts:${GOOGLE_ACCOUNT}`],
    ["google-calendar", "google", true, `google-calendar:${GOOGLE_ACCOUNT}`],
  ] as const)(
    "%s ends on localhost in a browser on the collector's computer (page registered: %s, %s)",
    async (type, fileKey, list, sourceId) => {
      if (fileKey) await saveCredentials(fileKey, { list });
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
    expect(await pasteFromHere(portal)).toContain("http://localhost:3001/auth/callback?");
    await expectAdded(`onedrive:${OUTLOOK_ACCOUNT}`);
  });

  test("a client that cannot open the page is sent to localhost as before", async () => {
    await saveCredentials("notion");
    const { flowId } = await call<{ flowId: string }>("/admin/auth-flows", {
      method: "POST",
      body: JSON.stringify({ sourceType: "notion-pages", renders: ["redirect"] }),
    });
    let authUrl = "";
    await waitForCondition(
      async () => {
        const flow = await call<{ pendingChallenge?: { challenge: { url?: string } } }>(
          `/admin/auth-flows/${flowId}`,
        );
        authUrl = flow.pendingChallenge?.challenge.url ?? "";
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

  describe("with an address of its own", () => {
    beforeAll(() => setDomain(awayOrigin()));

    /** Goes through the guide the portal shows, and answers the text of its steps. */
    async function throughGuide(
      portal: Page,
      keys: { client_id: string; client_secret: string },
      onStep: (dialog: Locator) => Promise<void> = async () => {},
    ): Promise<string> {
      const dialog = portal.getByRole("dialog");
      const primary = dialog.locator(".creds-wizard-btn-primary");
      await primary.click();
      let text = "";
      while (!(await dialog.locator("form").isVisible())) {
        await onStep(dialog);
        text += await dialog.locator(".creds-wizard-body").innerText();
        await primary.click();
      }
      const inputs = dialog.locator("form input");
      expect(await inputs.count()).toBe(2);
      await inputs.nth(0).fill(keys.client_id);
      await inputs.nth(1).fill(keys.client_secret);
      await primary.click();
      await dialog.waitFor({ state: "detached" });
      return text;
    }
    const forget = (fileKey: string) => call(`/admin/credentials/${fileKey}`, { method: "DELETE" });

    /** Opens the add page of a source whose provider has no keys yet, up to its guide. */
    async function openGuide(portal: Page, type: string): Promise<void> {
      await portal.goto(`${originOf(portal)}/portal/sources/add/${type}`);
      const another = portal.getByText(/^\+ Connect a different/);
      const dialog = portal.getByRole("dialog");
      await another.or(dialog).first().waitFor();
      if (await another.isVisible()) await another.click({ timeout: 2_000 }).catch(() => {});
      await dialog.waitFor();
    }

    test("the guide lists every address, and the sign-in ends on the gateway", async () => {
      await forget("notion");
      const portal = await openPortal(await profile(away));
      await openGuide(portal, "notion-pages");
      const steps = await throughGuide(portal, CREDENTIALS.notion);
      const list = ["http://localhost:3002/oauth2callback", awayReturn(), DEFAULT_SIGN_IN_PAGE];
      for (const address of list) expect(steps).toContain(address);
      registered.notion!.push(awayReturn());
      expect(await readProviderCredentials("notion", configDir())).toEqual({
        ...CREDENTIALS.notion,
        [RETURN_ADDRESSES_FIELD]: list.join(" "),
      });

      const tab = await signIn(portal);
      expect(new URL(tab.url()).searchParams.get("redirect_uri")).toBe(awayReturn());
      await tab.locator("#approve").click();
      await tab.waitForURL(`${awayReturn()}?**`);
      await expectAdded(`notion-pages:${NOTION_WORKSPACE}`);
    });

    test("Strava's one domain is chosen in the guide", async () => {
      await forget("strava");
      const portal = await openPortal(await profile(away));
      await openGuide(portal, "strava-activities");
      let offered: string[] = [];
      const steps = await throughGuide(portal, CREDENTIALS.strava, async (dialog) => {
        const select = dialog.locator("select");
        if (!(await select.isVisible())) return;
        expect(await select.inputValue()).toBe(GATEWAY_NAME);
        offered = await select
          .locator("option")
          .evaluateAll((all) => all.map((option) => (option as HTMLOptionElement).value));
        await select.selectOption("signin.omnesis.app");
      });
      expect(offered).toEqual([GATEWAY_NAME, "signin.omnesis.app", "localhost"]);
      expect(steps).toContain("signin.omnesis.app");
      expect(await readProviderCredentials("strava", configDir())).toEqual({
        ...CREDENTIALS.strava,
        [RETURN_ADDRESSES_FIELD]: "signin.omnesis.app",
      });
      const tab = await signIn(portal);
      await tab.locator("#approve").click();
      await tab.waitForURL(`${awayReturn()}?**`);
    });

    test("an address the provider refuses is left for the next, which is then remembered", async () => {
      await saveCredentials("google");
      const portal = await openPortal(await profile(away));
      await startAdding(portal, "google-contacts");
      // Never added in the provider's console, although it was on the list.
      const refused = await signIn(portal);
      await refused.getByText("redirect_uri_mismatch").waitFor();
      await pickWay(portal, "Omnesis sign-in page");
      const tab = await signIn(portal);
      await tab.locator("#approve").click();
      await tab.waitForURL(`${awayReturn()}?**`);
      await expect
        .poll(async () => (await readProviderCredentials("google", configDir()))!)
        .toMatchObject({ [PASSED_OVER_ADDRESSES_FIELD]: awayReturn() });

      await startAdding(portal, "google-drive");
      const link = portal.getByRole("link", { name: "Sign in", exact: true });
      expect(await link.getAttribute("href")).toContain(
        new URL("start", DEFAULT_SIGN_IN_PAGE).href,
      );
    });

    test("an address the gateway no longer has is passed over by itself", async () => {
      await saveCredentials("strava");
      await setDomain("https://moved.example.com");
      try {
        const portal = await openPortal(await profile(away));
        await startAdding(portal, "strava-activities");
        // Strava took the old name, so only localhost is left.
        expect(await pasteFromHere(portal)).toContain("http://localhost:3003/oauth2callback?");
      } finally {
        await setDomain(awayOrigin());
      }
    });
  });
});
