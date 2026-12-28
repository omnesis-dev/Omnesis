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

/** The terminal cases run the command under util-linux `script`, which gives it a pseudo-terminal; Windows has no `script` (#2367). */
const atTerminal = test.runIf(process.platform === "linux");

describe("a sign-in started with the omnesis command", () => {
  let harness: MultiCollectorHarness;
  let collectors: FixtureCollectors;
  let running: ChildProcess[] = [];

  beforeAll(async () => {
    harness = new MultiCollectorHarness({ extraGatewayEnv: { OMNESIS_EXPERIMENTAL: "1" } });
    await harness.start();
    await signInAnywhere(true);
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

  const signInAnywhere = (enabled: boolean) =>
    harness.json("/admin/lab/signInAnywhere", {
      method: "PUT",
      body: JSON.stringify({ enabled }),
    });
  const sourceIds = async () =>
    (await harness.json<{ items: Array<{ id: string }> }>("/admin/sources")).items.map(
      ({ id }) => id,
    );

  /** The address to sign in at, once `output` has it. */
  async function printed(output: () => string, exit: Promise<number | null>): Promise<string> {
    let over = false;
    void exit.then(() => (over = true));
    const address = () =>
      /http:\/\/\S+\/(?:authorize\?|start#)[^\s\u0007\u001b]+/.exec(output())?.[0];
    await waitForCondition(
      () => Promise.resolve(address() !== undefined || over),
      60_000,
      "the sign-in address",
    );
    expect(address(), output()).toBeDefined();
    return address()!;
  }

  function run(command: string, args: string[], stdin: "ignore" | "pipe") {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OMNESIS_GATEWAY_URL: harness.gatewayUrl,
      OMNESIS_TOKEN: harness.bootstrapToken,
      OMNESIS_CONFIG_DIR: harness.gatewayConfigDir,
      NO_COLOR: "1",
      CI: "1",
    };
    delete env.NODE_TLS_REJECT_UNAUTHORIZED;
    // Over SSH the browser would be on another computer.
    delete env.SSH_CONNECTION;
    const child = spawn(command, args, { cwd: REPO_ROOT, env, stdio: [stdin, "pipe", "pipe"] });
    running.push(child);
    let text = "";
    child.stdout!.on("data", (chunk: Buffer) => (text += chunk.toString()));
    child.stderr!.on("data", (chunk: Buffer) => (text += chunk.toString()));
    const exit = new Promise<number | null>((done) => child.once("close", done));
    return { child, output: () => text, exit };
  }

  const ADD = ["sources", "add", "example-files", "--device", "study computer"];

  /** Starts the command and answers once it has printed where to sign in. */
  async function start() {
    const omnesis = e2eTsxCommand("packages/cli/src/index.ts");
    const { output, exit } = run(omnesis.command, [...omnesis.args, ...ADD], "ignore");
    return { signIn: await printed(output, exit), output, exit };
  }

  /** The same at a terminal, where the command also asks for a pasted address. */
  async function startAtTerminal(question = 'type "other"') {
    const omnesis = e2eTsxCommand("packages/cli/src/index.ts");
    const quoted = [omnesis.command, ...omnesis.args, ...ADD]
      .map((word) => `'${word.replaceAll("'", "'\\''")}'`)
      .join(" ");
    const { child, output, exit } = run("script", ["-qec", quoted, "/dev/null"], "pipe");
    const signIn = await printed(output, exit);
    await waitForCondition(
      () => Promise.resolve(output().includes(question)),
      10_000,
      "the question for a pasted address",
    );
    return { signIn, output, exit, type: (text: string) => child.stdin!.write(text) };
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

  test("with the address taken, the sign-in goes through the page by itself", async () => {
    const holder: Server = createServer((_, res) => res.end("another program"));
    // stability-ok: the registered redirect address names this port, and holding it is the case under test.
    await new Promise<void>((done) => holder.listen(3103, "127.0.0.1", done));
    try {
      const { signIn, output, exit } = await start();
      expect(output()).toContain("Signing in another way");
      const page = new URL(signIn);
      expect(page.origin + page.pathname).toBe(new URL("start", collectors.signInPage).toString());
      const carried = new URLSearchParams(page.hash.slice(1));
      expect(carried.get("to")).toBe(harness.gatewayUrl);
      // What the page does with the provider's answer: hand it to the gateway.
      const back = new URL(await choose(carried.get("next")!, "approve"));
      expect(back.origin + back.pathname).toBe(collectors.signInPage);
      const landed = await fetch(`${harness.gatewayUrl}/oauth/callback${back.search}`);
      expect(landed.status).toBe(200);
      expect(await exit, output()).toBe(0);
      expect(await sourceIds()).toContain(ADDED);
    } finally {
      await new Promise((done) => holder.close(done));
    }
  });

  atTerminal(
    "while the feature is off, the command listens on nothing and takes a pasted address",
    async () => {
      await signInAnywhere(false);
      try {
        const { signIn, type, output, exit } = await startAtTerminal(
          "paste the address of the browser's last page",
        );
        const back = await choose(signIn, "approve");
        expect(back).toMatch(/^http:\/\/localhost:3103\/oauth2callback\?/);
        await expect(fetch(back)).rejects.toThrow();
        expect(output()).not.toContain('type "other"');
        type(`${back}\n`);
        expect(await exit, output()).toBe(0);
        expect(await sourceIds()).toContain(ADDED);
      } finally {
        await signInAnywhere(true);
      }
    },
  );

  atTerminal(
    "typed at a terminal, `other` lists the ways and takes the number of one",
    async () => {
      const { signIn, type, output, exit } = await startAtTerminal();
      expect(signIn).toContain("localhost%3A3103");
      const before = output().length;
      type("other\n");
      const listed = () => output().slice(before);
      await waitForCondition(
        () => Promise.resolve(listed().includes("Number of the way to use")),
        10_000,
        "the list of ways",
      );
      expect(listed()).toMatch(/This computer.*\(using this one\)/u);
      type(`${/(\d) {2}Omnesis sign-in page/u.exec(listed())![1]}\n`);
      const page = await printed(listed, exit);
      const back = new URL(
        await choose(new URLSearchParams(new URL(page).hash.slice(1)).get("next")!, "approve"),
      );
      // Pasted by hand: the address the browser would have stopped on.
      type(`${back.toString()}\n`);
      expect(await exit, output()).toBe(0);
      expect(await sourceIds()).toContain(ADDED);
    },
  );
});
