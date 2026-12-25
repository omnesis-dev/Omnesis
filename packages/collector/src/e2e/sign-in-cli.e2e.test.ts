// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The `omnesis` command brings a sign-in back by itself: the real binary, a
 * real gateway, and a source on another computer whose provider checks the
 * redirect address, the client and the code. The test is the browser, on the
 * computer the command runs on.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { e2eTsxCommand } from "./gateway-env.js";
import { MultiCollectorHarness, waitForCondition } from "./multi-collector-harness.js";
import { startFixtureCollectors, type FixtureCollectors } from "./native-live-collectors.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const ADDED = "example-files:maya.files@example.com";

describe("a sign-in started with the omnesis command", () => {
  let harness: MultiCollectorHarness;
  let collectors: FixtureCollectors;
  let running: ChildProcess[] = [];

  beforeAll(async () => {
    harness = new MultiCollectorHarness();
    await harness.start();
    collectors = await startFixtureCollectors(harness.gatewayUrl, harness.bootstrapToken);
  }, 120_000);

  afterEach(async () => {
    for (const child of running) child.kill("SIGKILL");
    running = [];
    if ((await sourceIds()).includes(ADDED)) {
      await harness.json(`/admin/sources/${encodeURIComponent(ADDED)}`, { method: "DELETE" });
    }
  });

  afterAll(async () => {
    await collectors?.close();
    await harness?.destroy();
  }, 30_000);

  const sourceIds = async () =>
    (await harness.json<{ items: Array<{ id: string }> }>("/admin/sources")).items.map(
      ({ id }) => id,
    );

  /** Starts the command and answers once it has printed where to sign in. */
  async function start(): Promise<{
    signIn: string;
    output: () => string;
    exit: Promise<number | null>;
  }> {
    const command = e2eTsxCommand("packages/cli/src/index.ts");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OMNESIS_GATEWAY_URL: harness.gatewayUrl,
      OMNESIS_TOKEN: harness.bootstrapToken,
      OMNESIS_CONFIG_DIR: harness.gatewayConfigDir,
      NO_COLOR: "1",
      CI: "1",
    };
    delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    const child = spawn(
      command.command,
      [...command.args, "sources", "add", "example-files", "--device", "study computer"],
      { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    running.push(child);
    let text = "";
    child.stdout!.on("data", (chunk: Buffer) => (text += chunk.toString()));
    child.stderr!.on("data", (chunk: Buffer) => (text += chunk.toString()));
    const exit = new Promise<number | null>((done) => child.once("close", done));
    const address = () => /http:\/\/\S+\/authorize\?[^\s\u0007\u001b]+/.exec(text)?.[0];
    await waitForCondition(
      () => Promise.resolve(address() !== undefined || child.exitCode !== null),
      60_000,
      "the sign-in address",
    );
    expect(address(), text).toBeDefined();
    return { signIn: address()!, output: () => text, exit };
  }

  /** Opens the provider's page and follows one of its two links. */
  async function choose(signIn: string, choice: "approve" | "decline"): Promise<string> {
    const page = await (await fetch(signIn)).text();
    const link = new RegExp(`id="${choice}" href="([^"]+)"`).exec(page)![1]!;
    return link.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
  }

  test("approving in a browser on this computer adds the source", async () => {
    const { signIn, output, exit } = await start();
    const back = await choose(signIn, "approve");
    expect(back).toMatch(/^http:\/\/localhost:3103\/oauth2callback\?/);
    const landed = await fetch(back);
    expect(landed.status).toBe(200);
    expect(await landed.text()).toContain("Signed in");
    expect(await exit, output()).toBe(0);
    expect(await sourceIds()).toContain(ADDED);
    await expect(fetch(back)).rejects.toThrow();
  });

  test("a redirect of another sign-in is not taken for this one", async () => {
    const { signIn, output, exit } = await start();
    const back = await choose(signIn, "approve");
    const foreign = new URL(back);
    foreign.searchParams.set("state", "another-sign-in");
    expect((await fetch(foreign)).status).toBe(404);
    expect((await fetch(back)).status).toBe(200);
    expect(await exit, output()).toBe(0);
  });

  test("declining at the provider ends the command and adds nothing", async () => {
    const { signIn, output, exit } = await start();
    const landed = await fetch(await choose(signIn, "decline"));
    expect(await landed.text()).toContain("Nothing was connected");
    expect(await exit, output()).not.toBe(0);
    expect(await sourceIds()).not.toContain(ADDED);
  });

  test("with the address taken, the sign-in can still be finished elsewhere", async () => {
    const holder: Server = createServer((_, res) => res.end("another program"));
    // stability-ok: the registered redirect address names this port, and holding it is the case under test.
    await new Promise<void>((done) => holder.listen(3103, "127.0.0.1", done));
    try {
      const { signIn, output, exit } = await start();
      const back = new URL(await choose(signIn, "approve"));
      await harness.json(`/admin/auth-flows/${back.searchParams.get("state")}/code`, {
        method: "POST",
        body: JSON.stringify({ code: back.searchParams.get("code") }),
      });
      expect(await exit, output()).toBe(0);
      expect(await sourceIds()).toContain(ADDED);
    } finally {
      await new Promise((done) => holder.close(done));
    }
  });
});
