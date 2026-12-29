// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A provider's sign-in in the Linux and Windows applications while another computer collects.
 *
 * The whole interface runs over a real gateway, with the fixture's collecting computers and its
 * provider, which exchanges a code once and only for the address it was made for. The browser is
 * this test: it reads the page the application opened and follows a link to `localhost`, over a
 * real connection to the address the application listens on.
 */
import "./synth-env.js";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { get as getSecure } from "node:https";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { openTestApp } from "@omnesis/desktop-ui/testing";
import { lanAddress } from "./fake-oauth-provider.js";
import { createTestPki } from "./fixture-pki.js";
import { waitForCondition } from "./multi-collector-harness.js";
import { startFixtureCollectors, type FixtureCollectors } from "./native-live-collectors.js";
import { SyntheticE2EHarness } from "./synth-harness.js";

const SOURCE = "example-files:maya.files@example.com";

let harness: SyntheticE2EHarness;
let computers: FixtureCollectors;
let opened: Awaited<ReturnType<typeof openTestApp>>;
let scratch: string;
let authority: string;

const call = (method: string, path: string): Promise<Response> =>
  fetch(`${harness.gatewayUrl}${path}`, {
    method,
    headers: { authorization: `Bearer ${harness.apiKey}` },
  });

async function isAdded(): Promise<boolean> {
  const { items } = (await (await call("GET", "/admin/sources")).json()) as {
    items: { id: string }[];
  };
  return items.some(({ id }) => id === SOURCE);
}

const until = (what: string, holds: () => boolean) =>
  waitForCondition(
    async () => {
      await opened.ui.settle();
      return holds();
    },
    15_000,
    what,
  );
const shown = (name: string) =>
  until(name, () => {
    const node = opened.ui.find(name);
    return node !== undefined && !node.props.disabled;
  });
async function press(name: string): Promise<void> {
  await shown(name);
  await opened.ui.act(name);
}

const pages = () => opened.ui.calls.filter(({ method }) => method === "openUrl");

/** Where the provider's page sends the browser for each answer. */
interface SignInPage {
  approve: string;
  decline: string;
  /** The gateway the browser is handed on to, when the sign-in goes through the sign-in page. */
  to: string | null;
}

/** Does `begin`, which opens the browser, and reads the page it opens. */
async function browserAfter(begin: () => Promise<void>): Promise<SignInPage> {
  const before = pages().length;
  await begin();
  await until("the browser", () => pages().length > before);
  const address = String(pages().at(-1)!.params.url);
  const carried = new URLSearchParams(new URL(address).hash.slice(1));
  const url = carried.get("next") ?? address;
  const body = await new Promise<string>((resolve, reject) => {
    getSecure(url, { ca: authority }, (response) => {
      let text = "";
      response.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
      response.on("end", () => resolve(text));
    }).on("error", reject);
  });
  const link = (id: string): string => {
    const href = new RegExp(`id="${id}" href="([^"]+)"`).exec(body)?.[1];
    if (!href) throw new Error(`The sign-in page has no ${id}.`);
    return href.replaceAll("&#38;", "&");
  };
  return { approve: link("approve"), decline: link("decline"), to: carried.get("to") };
}

const follow = async (address: string) => {
  const response = await fetch(address);
  return { status: response.status, body: await response.text() };
};

async function openSetup(): Promise<void> {
  const { app } = opened;
  app.show("sources");
  await press("add-source");
  await press("add-source-example-files");
  await shown("source-setup-continue");
}

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "omnesis-desktop-sign-in-"));
  const pki = await createTestPki(scratch, "provider");
  const { cert, keyFile } = await pki.leaf("page", [lanAddress()]);
  authority = pki.caCert;
  harness = new SyntheticE2EHarness({
    gatewayMode: "experimental",
    universe: "e2e-minimal",
    labFeatures: { signInAnywhere: true, imageUnderstanding: true },
  });
  await harness.start();
  computers = await startFixtureCollectors(harness.gatewayUrl, harness.apiKey, {
    cert,
    key: readFileSync(keyFile, "utf8"),
  });
}, 240_000);

afterAll(async () => {
  await computers?.close();
  await harness?.destroy();
  if (scratch) await rm(scratch, { recursive: true, force: true });
}, 30_000);

beforeEach(async () => {
  if (await isAdded()) {
    expect((await call("DELETE", `/admin/sources/${encodeURIComponent(SOURCE)}`)).ok).toBe(true);
  }
  opened = await openTestApp({
    phase: "ready",
    mode: "home",
    encrypted: true,
    connection: {
      url: harness.gatewayUrl,
      token: harness.apiKey,
      certificatePEM: readFileSync(join(harness.getConfigDir(), "tls", "cert.pem"), "utf8"),
    },
  });
  await openSetup();
}, 30_000);

afterEach(async () => {
  await opened?.app.close();
});

test("comes back by itself, after a decline and a cancelled try", async () => {
  const declined = await browserAfter(() => press("source-setup-continue"));
  expect((await follow(declined.decline)).body).toContain("You didn’t sign in");
  await shown("source-auth-cancelled");
  expect(opened.ui.get("source-auth-cancelled").props.title).toBe("Sign-in cancelled");

  const cancelled = await browserAfter(() => press("source-recovery-sign-in"));
  await press("source-cancel-sign-in");
  await expect(follow(cancelled.approve)).rejects.toThrow();
  expect(await isAdded()).toBe(false);

  const { approve } = await browserAfter(() => press("source-setup-continue"));
  // Neither an earlier sign-in nor an unrelated request ends this one.
  expect((await follow(cancelled.approve)).status).toBe(404);
  expect((await follow(new URL("/favicon.ico", approve).href)).status).toBe(404);
  expect(await follow(approve)).toMatchObject({
    status: 200,
    body: expect.stringContaining("Go back to Omnesis"),
  });
  await shown("source-setup-done");
  expect(await isAdded()).toBe(true);
  expect(opened.ui.calls.some(({ method }) => method === "presentWindow")).toBe(true);
}, 90_000);

/** Runs `body` while another program has the address the sign-in returns to on this computer. */
async function withAddressTaken(body: () => Promise<void>): Promise<void> {
  const { approve } = await browserAfter(() => press("source-setup-continue"));
  await press("source-cancel-sign-in");
  const { port, hostname } = new URL(approve);
  const other = createServer((_request, response) => response.end("another program"));
  await new Promise<void>((resolve) => other.listen(Number(port), hostname, resolve));
  try {
    await body();
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
}

test(
  "goes through the sign-in page when another program has the address",
  () =>
    withAddressTaken(async () => {
      const page = await browserAfter(() => press("source-setup-continue"));
      expect(page.approve.startsWith(computers.signInPage)).toBe(true);
      expect(page.to).toBe(new URL(harness.gatewayUrl).origin);
      // What the page does with the provider's answer: hand it to the gateway.
      const landed = await follow(`${page.to}/oauth/callback${new URL(page.approve).search}`);
      expect(landed.status).toBe(200);
      await shown("source-setup-done");
      expect(await isAdded()).toBe(true);
    }),
  90_000,
);

test("takes a pasted address for a browser that did not come back", async () => {
  const cancelled = await browserAfter(() => press("source-setup-continue"));
  await press("source-cancel-sign-in");
  const page = await browserAfter(() => press("source-setup-continue"));
  await opened.ui.act("source-auth-help", "toggle", true);
  await press("source-auth-paste");
  await opened.ui.act("source-auth-answer", "change", cancelled.approve);
  await press("source-auth-submit");
  await shown("source-auth-refused");
  expect(await isAdded()).toBe(false);

  await opened.ui.act("source-auth-answer", "change", page.approve);
  await press("source-auth-submit");
  await shown("source-setup-done");
  expect(await isAdded()).toBe(true);
}, 90_000);

test("signs in the way the owner picks from the list", async () => {
  await browserAfter(() => press("source-setup-continue"));
  await opened.ui.act("source-auth-help", "toggle", true);
  const ways = opened.ui.all().filter(({ name }) => name?.startsWith("source-auth-way-"));
  const throughPage = ways.find(({ props }) => props.title === "Omnesis sign-in page");
  const page = await browserAfter(() => press(throughPage!.name!));
  expect(page.approve.startsWith(computers.signInPage)).toBe(true);
  await follow(`${page.to}/oauth/callback${new URL(page.approve).search}`);
  await shown("source-setup-done");
}, 90_000);
