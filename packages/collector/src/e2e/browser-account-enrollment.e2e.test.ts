// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The extension against a real relay and gateway. Protocol cases substitute
 * Chrome's authentication-window callback while Chromium performs the account
 * ceremony. Native cases run Chrome's real identity window, the options UI,
 * capture setup and the worker's restricted credential commit.
 */
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";
import { chromium, type BrowserContext } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import {
  BrowserAccountSignIn,
  PushClient,
  buildPageVisit,
  buildWebPageDocument,
  pair,
  type DurableStore,
  type FetchLike,
} from "@omnesis/extension";
import { TEST_EXTENSION_ID } from "@omnesis/extension/scripts/test-manifest";
import {
  EnrollmentGateway,
  EnrollmentWorld,
  PasskeyBrowser,
  RELAY_HOST,
  VIRTUAL_AUTHENTICATOR,
  browserSuiteAvailable,
  clickFirst,
  connectGatewayBySignIn,
  connectThisGateway,
  enterConnectCode,
  expectText,
  finishedConnect,
  waitFor,
  type PasskeySession,
} from "./account-enrollment-harness.js";
import { closeEnrollmentFixture } from "./enrollment-fixture-cleanup.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";

const browserReady = browserSuiteAvailable("browser-account-enrollment.e2e");
const CALLBACK = `https://${TEST_EXTENSION_ID}.chromiumapp.org/omnesis/callback`;
const EXTENSION_ORIGIN = `chrome-extension://${TEST_EXTENSION_ID}`;
const OWNER_GOOGLE = "fictional-browser-account-owner";

declare const chrome: {
  storage: { local: { get(keys: null): Promise<Record<string, unknown>> } };
};

class MemoryStore implements DurableStore {
  private readonly values = new Map<string, string>();
  async get(key: string): Promise<string | undefined> {
    return this.values.get(key);
  }
  async set(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }
}

const pushFetch: FetchLike = (url, init) =>
  fetch(url, {
    ...init,
    body: init.method === "GET" || init.method === "HEAD" ? undefined : init.body,
    credentials: "omit",
  });

describe.skipIf(!browserReady)("browser extension joins through its Omnesis account", () => {
  let directory: string;
  let world: EnrollmentWorld;
  let browser: PasskeyBrowser;
  let owner: PasskeySession;
  let home: EnrollmentGateway;
  let studio: EnrollmentGateway;
  let extensionContext: BrowserContext | undefined;
  const priorCaFile = process.env.OMNESIS_CLOUD_RELAY_GATEWAY_CA_FILE;

  afterEach(async () => {
    await extensionContext?.close();
    extensionContext = undefined;
  });

  beforeAll(
    async () => {
      directory = await mkdtemp(join(tmpdir(), "omnesis-browser-account-"));
      world = await EnrollmentWorld.create(directory, { signupPolicy: "open", google: true });
      process.env.OMNESIS_CLOUD_RELAY_GATEWAY_CA_FILE = world.pki.caCertFile;
      browser = await PasskeyBrowser.launch(world);
      owner = await browser.session();
      home = await EnrollmentGateway.start(world, "home");
      studio = await EnrollmentGateway.start(world, "studio");

      world.google!.signInAs(OWNER_GOOGLE);
      const started = await home.connect("create");
      expect(started.connect?.state).toBe("waiting");
      await enterConnectCode(owner.page, started.connect!.connectUrl!, started.connect!.code!);
      await clickFirst(owner.page, ["Create with Google"]);
      await connectThisGateway(owner.page);
      expect((await finishedConnect(home)).account.linked).toBe(true);

      // The same account offers either of its sign-ins to a new extension.
      await owner.page.goto(`${world.relayOrigin}/_relay/account?add=passkey`);
      await clickFirst(owner.page, ["Create passkey"]);
      await clickFirst(owner.page, ["Confirm with Google"]);
      await expectText(owner.page, "Passkey added.");
      expect((await connectGatewayBySignIn(studio, owner, "existing")).account.linked).toBe(true);
    },
    2 * gatewayBootBudgetMs() + 180_000,
  );

  afterAll(async () => {
    try {
      await closeEnrollmentFixture(world ? directory : undefined, [
        () => extensionContext?.close(),
        () => browser?.close(),
        () => home?.close(),
        () => studio?.close(),
        () => world?.close(),
      ]);
    } finally {
      if (priorCaFile === undefined) delete process.env.OMNESIS_CLOUD_RELAY_GATEWAY_CA_FILE;
      else process.env.OMNESIS_CLOUD_RELAY_GATEWAY_CA_FILE = priorCaFile;
    }
  }, 60_000);

  function client(method: "Google" | "Passkey"): BrowserAccountSignIn {
    return new BrowserAccountSignIn({
      relayUrl: world.relayOrigin,
      getRedirectURL: () => CALLBACK,
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("origin", EXTENSION_ORIGIN);
        return fetch(input, { ...init, headers });
      },
      wait: (signal) => delay(100, undefined, { signal }),
      launchWebAuthFlow: async ({ url }) => {
        let finish!: (url: string) => void;
        const completed = new Promise<string>((resolve) => (finish = resolve));
        const callbackPattern = `${CALLBACK}**`;
        await owner.page.route(callbackPattern, async (route) => {
          finish(route.request().url());
          await route.fulfill({ contentType: "text/html", body: "Sign-in finished" });
        });
        try {
          await owner.page.goto(url);
          await clickFirst(owner.page, [`Sign in with ${method}`, `Verify with ${method}`]);
          await clickFirst(owner.page, ["Continue on this device"]);
          return await completed;
        } finally {
          await owner.page.unroute(callbackPattern);
        }
      },
    });
  }

  async function connectWithApproval(
    target: EnrollmentGateway,
    name: string,
    method: "Google" | "Passkey",
  ) {
    const deviceName = `Chrome — ${name}`;
    await target.pace(2);
    const account = client(method);
    const signal = AbortSignal.timeout(120_000);
    const choices = await account.signIn(name, signal);
    expect(choices.map((choice) => choice.gatewayId).sort()).toEqual(
      [home.gatewayId, studio.gatewayId].sort(),
    );
    const selected = choices.find((choice) => choice.gatewayId === target.gatewayId);
    expect(selected).toBeDefined();
    const shownCodes: string[] = [];
    const connecting = account.connect(selected!, signal, (code) => shownCodes.push(code));
    connecting.catch(() => undefined);
    const held = await Promise.race([
      waitFor(
        async () => (await target.pendingRequests()).find((row) => row.name === deviceName),
        "the extension's held browser request",
      ),
      connecting.then(() => {
        throw new Error("A new browser joined before approval");
      }),
    ]);
    expect(held.kind).toBe("browser");
    expect(held.status).toBe("pending");
    await waitFor(() => shownCodes.includes(held.verificationCode), "the matching comparison code");
    expect((await target.devices()).some((row) => row.name === deviceName)).toBe(false);
    await target.decide(held.requestId, true);
    const approved = await connecting;
    expect(approved.verificationCode).toBe(held.verificationCode);
    expect(approved.gatewayUrl).toBe(target.publicOrigin);
    const paired = await pair(approved.gatewayUrl, approved.pairingCode, pushFetch, name, {
      installId: randomUUID(),
    });
    expect(paired.device.kind).toBe("browser");
    expect(paired.scopes).toEqual(["write:web"]);
    expect((await target.devices()).find((row) => row.id === paired.device.id)).toMatchObject({
      kind: "browser",
      enrollment: { method: "approved", signIn: method.toLowerCase() },
    });
    const admin = await target.throughRelay("/admin/devices", { token: paired.token });
    expect(admin.status).toBe(403);
    return paired;
  }

  test("passkey sign-in waits for approval, grants only browser capture, and delivers the capture", async () => {
    const paired = await connectWithApproval(home, "Observatory profile", "Passkey");
    const store = new MemoryStore();
    const capture = new PushClient({
      gatewayUrl: home.publicOrigin,
      token: paired.token,
      fetch: pushFetch,
      store,
    });
    const text =
      "An invented observatory notebook describes the brass telescope and its winter calibration.";
    const url = "https://notes.example.org/observatory-calibration";
    const visitedAt = new Date().toISOString();
    const browserProfile = { deviceId: paired.device.id, label: "Observatory profile" };
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    await capture.enqueueDocument(
      await buildWebPageDocument({
        normalizedUrl: url,
        title: "Observatory calibration notebook",
        text,
        contentHash: Buffer.from(hash).toString("hex"),
        visitedAt,
        browserProfile,
      }),
    );
    await capture.enqueueVisit(
      buildPageVisit({
        normalizedUrl: url,
        title: "Observatory calibration notebook",
        visitedAt,
        dwellMs: 7200,
        browserProfile,
      }),
    );
    expect((await capture.drain()).delivered).toBe(2);
    expect(await home.json("/documents/count/web")).toMatchObject({ count: 1 });
    const visits = await home.json<{ rows: unknown[][] }>("/analytics/sql", {
      method: "POST",
      body: JSON.stringify({ sql: "SELECT url, browser_device_id FROM page_visits" }),
    });
    expect(visits.rows).toContainEqual([url, paired.device.id]);
  }, 180_000);

  test("Google sign-in selects the other gateway and receives the same restricted browser grant", async () => {
    world.google!.signInAs(OWNER_GOOGLE);
    const before = (await home.devices()).length;
    await connectWithApproval(studio, "Workshop profile", "Google");
    expect((await home.devices()).length).toBe(before);
    expect(owner.errors).toEqual([]);
  }, 180_000);

  test("a declined browser request creates no device or capture credential", async () => {
    await home.pace(2);
    const account = client("Passkey");
    const signal = AbortSignal.timeout(120_000);
    const choices = await account.signIn("Declined profile", signal);
    const selected = choices.find((choice) => choice.gatewayId === home.gatewayId)!;
    const before = (await home.devices()).length;
    const connecting = account.connect(selected, signal, () => undefined);
    connecting.catch(() => undefined);
    const held = await waitFor(
      async () =>
        (await home.pendingRequests()).find((row) => row.name === "Chrome — Declined profile"),
      "the request to decline",
    );
    await home.decide(held.requestId, false);
    await expect(connecting).rejects.toThrow(/declin|denied|refused/i);
    expect((await home.devices()).length).toBe(before);
  }, 180_000);

  test.each(["Passkey", "Google"] as const)(
    "Chrome's real identity window completes %s sign-in and the options page commits the browser pairing",
    async (method) => {
      const profileLabel = `Native ${method} profile`;
      const deviceCount = (await home.devices()).length;
      await home.pace(2);
      const extensionRoot = dirname(
        dirname(fileURLToPath(import.meta.resolve("@omnesis/extension/scripts/test-manifest"))),
      );
      const dist = join(directory, `extension-dist-${method.toLowerCase()}`);
      execFileSync(process.execPath, [join(extensionRoot, "scripts/build.mjs")], {
        cwd: extensionRoot,
        env: {
          ...process.env,
          OMNESIS_EXTENSION_TEST_BUILD: "1",
          OMNESIS_EXTENSION_DIST_DIR: dist,
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      // Only the configured relay differs from the shipping options entry point.
      // Chrome's identity API, the options controller and worker are unchanged.
      await build({
        stdin: {
          contents: `import { initOptions } from "./src/chrome/options-page.ts";
import { BrowserAccountSignIn } from "./src/chrome/account-signin.ts";
document.addEventListener("DOMContentLoaded", () => initOptions(document, chrome, {
  accountSignIn: new BrowserAccountSignIn({ relayUrl: ${JSON.stringify(world.relayOrigin)} })
}));`,
          resolveDir: extensionRoot,
          sourcefile: "account-enrollment-options.ts",
          loader: "ts",
        },
        outfile: join(dist, "options.js"),
        bundle: true,
        format: "esm",
        platform: "browser",
        target: "es2022",
        logLevel: "silent",
      });
      extensionContext = await chromium.launchPersistentContext(
        join(directory, `extension-profile-${method.toLowerCase()}`),
        {
          channel: "chromium",
          headless: true,
          ignoreHTTPSErrors: true,
          args: [
            `--disable-extensions-except=${dist}`,
            `--load-extension=${dist}`,
            "--no-proxy-server",
            "--ignore-certificate-errors",
            `--host-resolver-rules=MAP ${RELAY_HOST} 127.0.0.1, MAP *.${RELAY_HOST} 127.0.0.1, ${world.google!.browserHostRule()}`,
          ],
        },
      );
      const network: string[] = [];
      extensionContext.on("request", (request) => {
        if (new URL(request.url()).pathname === "/_relay/v3/desktop/start") {
          const headers = request.headers();
          network.push(
            `start Origin=${headers.origin ?? "absent"} Sec-Fetch-Site=${headers["sec-fetch-site"] ?? "absent"}`,
          );
        }
      });
      extensionContext.on("response", (response) => {
        if (response.status() >= 400)
          network.push(`${response.status()} ${new URL(response.url()).pathname}`);
      });
      extensionContext.on("requestfailed", (request) => {
        network.push(`${request.failure()?.errorText} ${new URL(request.url()).pathname}`);
      });
      const options = await extensionContext.newPage();
      await options.goto(`chrome-extension://${TEST_EXTENSION_ID}/options.html`);
      await options.locator("#onboarding-connect").waitFor({ state: "visible" });
      expect(await options.locator("#capture-setup-form").isVisible()).toBe(false);
      expect(await options.locator("#settings-exclusions").isVisible()).toBe(false);
      await options.screenshot({
        path: join(
          tmpdir(),
          `omnesis-extension-account-native-${method.toLowerCase()}-options.png`,
        ),
        fullPage: true,
      });
      const authWindow = extensionContext
        .waitForEvent("page", { timeout: 30_000 })
        .catch(async (error: unknown) => {
          await options.screenshot({
            path: join(tmpdir(), "omnesis-extension-account-native-error.png"),
            fullPage: true,
          });
          throw new Error(
            `Identity window did not open: ${await options.locator("#account-status").textContent()}; ${network.join("; ")}`,
            { cause: error },
          );
        });
      await options.locator("#account-sign-in").click();
      const auth = await authWindow;
      if (method === "Passkey") {
        const cdp = await extensionContext.newCDPSession(auth);
        await cdp.send("WebAuthn.enable");
        const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
          options: VIRTUAL_AUTHENTICATOR,
        });
        const { credentials } = await owner.cdp.send("WebAuthn.getCredentials", {
          authenticatorId: owner.authenticatorId,
        });
        for (const credential of credentials)
          await cdp.send("WebAuthn.addCredential", { authenticatorId, credential });
      }
      await clickFirst(auth, [`Sign in with ${method}`, `Verify with ${method}`]);
      await clickFirst(auth, ["Continue on this device"]);
      await options.locator("#account-gateways").waitFor({ state: "visible", timeout: 30_000 });
      // The directory and options list order gateways by id; display names may
      // replace their origins, so identifying a button by its hostname is wrong.
      const choiceIndex = [home.gatewayId, studio.gatewayId].sort().indexOf(home.gatewayId);
      await options.locator("#account-gateway-list button").nth(choiceIndex).click();
      const held = await waitFor(
        async () =>
          (await home.pendingRequests()).find(
            (row) => row.name === "Chrome — Browser" && row.status === "pending",
          ),
        "the native identity window's browser request",
      );
      await expect
        .poll(() => options.locator("#account-verification-code").textContent(), {
          timeout: 20_000,
        })
        .toBe(held.verificationCode);
      await options.screenshot({
        path: join(
          tmpdir(),
          `omnesis-extension-account-native-${method.toLowerCase()}-approval.png`,
        ),
        fullPage: true,
      });
      await home.decide(held.requestId, true);
      await options.locator("#account-confirm").waitFor({ state: "visible", timeout: 30_000 });
      expect((await home.devices()).length).toBe(deviceCount);
      await options.locator("#account-confirm").click();
      await options.locator("#capture-setup-form").waitFor({ state: "visible", timeout: 30_000 });
      expect(await options.locator("#onboarding-connect").isVisible()).toBe(false);
      expect(await options.locator("#settings-exclusions").isVisible()).toBe(false);
      const beforeCapture = await options.evaluate(() => chrome.storage.local.get(null));
      expect(beforeCapture["omnesis.token.v1"]).toBeUndefined();
      expect(beforeCapture["omnesis.pairing.v1"]).toBeUndefined();
      expect((await home.devices()).length).toBe(deviceCount);
      await options.locator("#profile-label").fill(profileLabel);
      await options.locator("#capture-consent").check();
      await options.screenshot({
        path: join(
          tmpdir(),
          `omnesis-extension-account-native-${method.toLowerCase()}-capture-setup.png`,
        ),
        fullPage: true,
      });
      await options.locator("#capture-start").click();
      await options.locator("#paired").waitFor({ state: "visible", timeout: 30_000 });
      expect(await options.locator("#paired-gateway").textContent()).toBe(home.publicOrigin);
      expect(await options.locator("#paired-scopes").textContent()).toBe("write:web");
      const storage = await options.evaluate(() => chrome.storage.local.get(null));
      const pairing = JSON.parse(String(storage["omnesis.pairing.v1"])) as { deviceId: string };
      expect(storage["omnesis.browserProfileLabel.v1"]).toBe(profileLabel);
      const paired = (await home.devices()).find((row) => row.id === pairing.deviceId);
      expect(paired).toMatchObject({
        kind: "browser",
        enrollment: { method: "approved", signIn: method.toLowerCase() },
      });
      await options.screenshot({
        path: join(
          tmpdir(),
          `omnesis-extension-account-native-${method.toLowerCase()}-connected.png`,
        ),
        fullPage: true,
      });
      await extensionContext.close();
      extensionContext = undefined;
    },
    180_000,
  );
});
