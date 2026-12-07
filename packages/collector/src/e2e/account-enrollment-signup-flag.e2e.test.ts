// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A sign-up flag deciding who may create an account, end to end: a real relay daemon whose
 * `signup-policy` flag is read from a loopback stand-in for the flag service's evaluation API,
 * real gateways and a headless Chromium with a virtual passkey. Changing the flag changes what the
 * relay answers at once, with no restart; while it is `open` a passkey alone creates an account
 * and an invite someone holds keeps working without being spent; while it is `closed` no account
 * is created, the pages say so, and an account that exists still connects a new gateway; and while
 * the flag can't be read, the relay keeps the policy it last read, across a restart too.
 */

import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  CREATE_ACCOUNT_HEADING,
  EnrollmentGateway,
  EnrollmentWorld,
  PasskeyBrowser,
  browserSuiteAvailable,
  connectGatewayBySignIn,
  connectThisGateway,
  createAccountWithPasskey,
  enterConnectCode,
  expectText,
  startGatewaySignup,
  waitFor,
  type PasskeySession,
} from "./account-enrollment-harness.js";
import { gatewayBootBudgetMs } from "./gateway-env.js";
import type { AddressInfo } from "node:net";

const browserReady = browserSuiteAvailable("account-enrollment-signup-flag.e2e");
/** The token the harness writes into the relay's flag file. */
const FLAG_TOKEN = "fictional-flag-evaluate-token";
const CLOSED_TEXT = /Omnesis accounts are closed for now/;

/** Answers the flag evaluation request with whatever the test sets, or fails while `fail`. */
async function startFlagship() {
  const state = { value: "invite" as string, fail: false, requests: [] as string[], auth: "" };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    state.requests.push(url.pathname + url.search);
    state.auth = req.headers.authorization ?? "";
    if (
      state.fail ||
      !/^\/client\/v4\/accounts\/[^/]+\/flagship\/apps\/[^/]+\/evaluate$/.test(url.pathname)
    ) {
      res.writeHead(state.fail ? 503 : 404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        flagKey: url.searchParams.get("flagKey"),
        value: state.value,
        reason: "STATIC",
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    state,
    api: `http://127.0.0.1:${port}/client/v4`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe.skipIf(!browserReady)("a sign-up flag", () => {
  let directory: string;
  let world: EnrollmentWorld;
  let browser: PasskeyBrowser;
  let flagship: Awaited<ReturnType<typeof startFlagship>>;
  const gateways: EnrollmentGateway[] = [];
  /** The account created while anyone could create one, and its browser. */
  let owner: PasskeySession;

  async function access(): Promise<unknown> {
    const response = await fetch(`${world.relayOrigin}/_relay/v3/signup/access`);
    expect(response.status).toBe(200);
    return response.json();
  }

  async function checkInvite(invite: string): Promise<{ status: string }> {
    const response = await fetch(`${world.relayOrigin}/_relay/v3/signup/invite`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ invite }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { status: string };
  }

  /**
   * Sets the flag and waits for the relay to answer with it: the relay reuses an answer for a few
   * seconds, so a change applies within that.
   */
  async function setFlag(value: "closed" | "invite" | "open") {
    flagship.state.value = value;
    const expected = JSON.stringify(
      value === "open"
        ? {}
        : { signup: value === "closed" ? { closed: true } : { inviteOnly: true } },
    );
    await waitFor(
      async () => JSON.stringify(await access()) === expected,
      `the relay to read ${value}`,
    );
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "omnesis-e2e-signup-flag-"));
    flagship = await startFlagship();
    world = await EnrollmentWorld.create(join(directory, "world"), {
      signupPolicy: "invite",
      signupFlagApi: flagship.api,
    });
    browser = await PasskeyBrowser.launch(world);
  }, gatewayBootBudgetMs() + 60_000);

  afterAll(async () => {
    for (const gateway of gateways) await gateway.close();
    await browser?.close();
    await world?.close();
    await flagship?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  test("changing the flag changes what the relay answers, with no restart", async () => {
    expect(await access()).toEqual({ signup: { inviteOnly: true } });
    expect(flagship.state.requests.at(-1)).toMatch(
      /^\/client\/v4\/accounts\/0123456789abcdef0123456789abcdef\/flagship\/apps\/[0-9a-f-]+\/evaluate\?flagKey=signup-policy$/,
    );
    expect(flagship.state.auth).toBe(`Bearer ${FLAG_TOKEN}`);
    const asked = flagship.state.requests.length;
    await setFlag("open");
    await setFlag("closed");
    await setFlag("invite");
    // Each change applies within seconds, without the relay asking on every request.
    for (let i = 0; i < 20; i++) await access();
    expect(flagship.state.requests.length - asked).toBeLessThan(15);
    // The token the relay sends to Cloudflare is never written to its log.
    expect(world.relayLog()).not.toContain(FLAG_TOKEN);
  });

  test(
    "while anyone may sign up, a passkey alone creates an account and the gateway connects",
    async () => {
      await setFlag("open");
      const gateway = await EnrollmentGateway.start(world, "open");
      gateways.push(gateway);
      owner = await browser.session();
      const status = await connectGatewayBySignIn(gateway, owner, "create");
      expect(status).toMatchObject({ connect: { state: "done" }, account: { linked: true } });
    },
    gatewayBootBudgetMs() + 180_000,
  );

  test(
    "an invite brought to a sign-up that finishes after accounts opened to anyone is not spent",
    async () => {
      await setFlag("invite");
      const invite = world.invite();
      const signup = await startGatewaySignup(world, "create", invite);
      await setFlag("open");
      expect(await checkInvite(invite)).toMatchObject({ status: "valid" });
      const session = await browser.session();
      await enterConnectCode(session.page, signup.started.connectUrl, signup.started.code);
      await createAccountWithPasskey(session.page);
      await connectThisGateway(session.page);
      expect(
        await waitFor(async () => {
          const value = await signup.poll();
          return value.status !== "pending" && value;
        }, "the gateway's signup decision"),
      ).toMatchObject({ status: "approved" });
      // Invite-only again, the invite still creates an account: it was never used.
      await setFlag("invite");
      expect(await checkInvite(invite)).toMatchObject({ status: "valid" });
    },
    gatewayBootBudgetMs() + 120_000,
  );

  test(
    "while accounts are closed, none is created and the pages say so, but an account that exists connects",
    async () => {
      await setFlag("closed");
      const gateway = await EnrollmentGateway.start(world, "closed");
      gateways.push(gateway);
      const refused = await gateway.fetch("/admin/cloud-relay/connect", {
        method: "POST",
        body: JSON.stringify({ termsAccepted: true, intent: "create" }),
      });
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain("signup-closed");
      // A gateway that asks anyway is sent to a page that creates nothing and says why.
      const signup = await startGatewaySignup(world, "create");
      const stranger = await browser.session();
      await enterConnectCode(stranger.page, signup.started.connectUrl, signup.started.code);
      await stranger.page
        .getByRole("heading", { name: CREATE_ACCOUNT_HEADING, exact: true })
        .waitFor();
      await expectText(stranger.page, CLOSED_TEXT);
      expect(
        await stranger.page.getByRole("button", { name: "Create with a passkey" }).count(),
      ).toBe(0);
      expect(
        (await stranger.context.cookies()).some((value) => value.name === "__Host-omnesis-account"),
      ).toBe(false);
      await signup.cancel();
      // An invite link says the same.
      await stranger.page.goto(world.invite());
      await expectText(stranger.page, CLOSED_TEXT);
      expect(
        await stranger.page.getByRole("button", { name: "Copy invite link" }).isVisible(),
      ).toBe(false);
      // The account created earlier connects this new gateway.
      const status = await connectGatewayBySignIn(gateway, owner, "existing");
      expect(status).toMatchObject({ connect: { state: "done" }, account: { linked: true } });
    },
    gatewayBootBudgetMs() + 180_000,
  );

  test(
    "while the flag can't be read the relay keeps the policy it last read, across a restart",
    async () => {
      await setFlag("open");
      flagship.state.fail = true;
      expect(await access()).toEqual({});
      await world.stopRelay();
      await world.startRelay();
      expect(await access()).toEqual({});
      flagship.state.fail = false;
      flagship.state.value = "closed";
      // The relay asks again once its retry delay after the failure has passed.
      await waitFor(
        async () => JSON.stringify(await access()) === JSON.stringify({ signup: { closed: true } }),
        "the relay to read the flag again",
        60_000,
      );
      await setFlag("invite");
    },
    gatewayBootBudgetMs() + 120_000,
  );
});
