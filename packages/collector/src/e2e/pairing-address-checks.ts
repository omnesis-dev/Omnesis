// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { execE2EBufferedCommand } from "./e2e-buffered-command.js";
import { extensionBrowserAvailable } from "./extension-browser.js";
import { FakeHostTailscale } from "./fake-host-tailscale.js";
import { FictionalInternet } from "./fictional-internet.js";
import { e2eTsxCommand } from "./gateway-env.js";
import { getFreePort, MultiCollectorHarness } from "./multi-collector-harness.js";
import type { PairingAddressPlan } from "@omnesis/core";

/**
 * What the portal says about an address, checked by doing it. For gateways set
 * up in the ways that differ — whose certificate, which names it covers, what
 * Tailscale publishes, where the gateway listens — the real portal pairs every
 * kind of device and opens every agent's instructions, and then:
 *
 * - each command it prints is run as printed, and must pair a device;
 * - each address it refuses is tried anyway, and must really fail;
 * - each MCP address it gives an agent must accept that agent's sign-in, under a
 *   certificate the agent trusts.
 *
 * Every name is invented and resolves only here (`FictionalInternet`).
 */

export const TAILNET = "study.tail-example.ts.net";
export const DOMAIN = "gateway.example.com";
const LOCAL_NAME = "omnesis.local";
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
/** The devices whose instructions are a command. */
const COMMAND_KINDS = ["cli", "collector", "integration"] as const;
const PAGE = { timeout: 20_000 };

const available =
  process.platform !== "win32" && extensionBrowserAvailable("pairing-addresses.e2e");

export interface PairingSetup {
  /** What this gateway stands for. */
  name: string;
  /** The gateway's own certificate names only this; self-signed when absent. */
  certified?: string;
  /** Tailscale on the gateway's computer publishes it on this port. */
  tailscale?: { port: number; funnel: boolean };
  /** A reverse proxy serves it at the owner's domain. */
  proxied?: boolean;
  /** The owner's domain points straight at it, on its own port. */
  ownDomain?: boolean;
  /** Another program holds the port for agents on this computer. */
  localMcpTaken?: boolean;
  /** It listens on its own computer alone. */
  loopbackOnly?: boolean;
  /** The owner lets agents sign in on the home network. */
  homeAgents?: boolean;
  /** Origins offered to a command (`{port}` is the gateway's own), beside home-network addresses when `home` says so. */
  offered: { away: string[]; home: boolean; thisComputer: boolean };
  /** Where an address in `away` works, in the portal's words. */
  reach?: string;
  /** Origins offered to an agent's host. */
  agents: { away: string[]; home: boolean; thisComputer: boolean };
  /** The agents the "this computer" instructions warn about; none when absent. */
  warnedHere?: string[];
  /** The agents the "somewhere else" instructions warn about; null when there is no such address. */
  warnedAway: string[] | null;
}

/** The agents that run on their maker's servers, so need an address on the Internet. */
export const HOSTED = ["chatgpt", "claude-apps", "grok-bot", "muse"];
export const NOWHERE = { away: [], home: false, thisComputer: true };

/** What the Devices page shows for one address of a new code. */
interface Printed {
  gatewayUrl: string;
  text: string;
  commands: string[];
}

/** What the connect dialog shows for one agent. */
interface AgentSteps {
  id: string;
  warned: boolean;
  text: string;
  commands: string[];
}

export function checkPairingAddresses(setup: PairingSetup): void {
  describe.skipIf(!available)(setup.name, () => declareChecks(setup));
}

function declareChecks(setup: PairingSetup): void {
  const tailscale = new FakeHostTailscale();
  const internet = new FictionalInternet({
    [TAILNET]: "127.0.0.1",
    [DOMAIN]: "127.0.0.1",
    // The home network's name for this computer is not where a loopback-only gateway listens.
    [LOCAL_NAME]: setup.loopbackOnly ? "127.0.0.2" : "127.0.0.1",
  });
  const bin = mkdtempSync(join(tmpdir(), "omnesis-pairing-bin-"));
  let harness: MultiCollectorHarness;
  let portHolder: Server | undefined;
  /** The settings naming the gateway's certificate, which every program on its computer reads. */
  let certificateEnv: Record<string, string> = {};
  let browser: Browser;
  let page: Page;
  const pageErrors: string[] = [];

  beforeAll(async () => {
    const gatewayPort = await getFreePort();
    if (setup.tailscale) {
      const { port, funnel } = setup.tailscale;
      tailscale.serve(TAILNET, port, gatewayPort, { funnel });
      await internet.front(TAILNET, port, gatewayPort);
    }
    if (setup.proxied) await internet.front(DOMAIN, 443, gatewayPort);
    if (setup.certified) {
      const { cert, key } = internet.issue(setup.certified);
      certificateEnv = { OMNESIS_TLS_CERT: cert, OMNESIS_TLS_KEY: key };
    }
    const tailscaleEnv = tailscale.env;
    const localMcpPort = await getFreePort();
    if (setup.localMcpTaken) {
      portHolder = createServer((_, response) => response.writeHead(404).end());
      await new Promise<void>((done) => portHolder!.listen(localMcpPort, "127.0.0.1", done));
    }
    harness = new MultiCollectorHarness({
      gatewayPort,
      extraGatewayEnv: {
        ...tailscaleEnv,
        ...internet.env(tailscaleEnv.NODE_OPTIONS),
        OMNESIS_LOCAL_MCP_PORT: String(localMcpPort),
        ...(setup.loopbackOnly ? { OMNESIS_BIND: "127.0.0.1" } : {}),
        ...(setup.proxied ? { OMNESIS_PUBLIC_BASE_URL: `https://${DOMAIN}` } : {}),
        ...(setup.ownDomain ? { OMNESIS_PUBLIC_BASE_URL: `https://${DOMAIN}:${gatewayPort}` } : {}),
        ...certificateEnv,
      },
    });
    await harness.start();
    if (setup.homeAgents) await admin("/admin/remote-access", { mcp: { home: "on" } }, "PATCH");
    installCommands();
    browser = await chromium.launch({ args: internet.chromiumArgs });
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto(
      `${harness.gatewayUrl}/portal/?token=${encodeURIComponent(harness.bootstrapToken)}`,
    );
    await page.locator(".app-sidebar").waitFor(PAGE);
  }, 240_000);

  afterAll(async () => {
    await browser?.close();
    await harness?.destroy();
    portHolder?.close();
    await internet.close();
    tailscale.remove();
    rmSync(bin, { recursive: true, force: true });
  }, 60_000);

  async function admin<T>(path: string, body: unknown, method = "POST"): Promise<T> {
    const response = await fetch(`${harness.gatewayUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${harness.bootstrapToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    expect(response.status, `${method} ${path}`).toBeLessThan(300);
    return (await response.json()) as T;
  }

  let codes = 0;
  /** A code for a device of its own: a name the gateway knows would pair that device again. */
  const newCode = async (kind: string) =>
    (
      await admin<{ pairingCode: string }>("/admin/devices/pair", {
        kind,
        name: `Fictional ${kind} ${(codes += 1)}`,
      })
    ).pairingCode;

  const plan = async (kind: string) =>
    admin<PairingAddressPlan>("/admin/devices/pair-addresses", {
      pairingCode: await newCode(kind),
    });

  /** Puts `omnesis` and `curl` on the search path, both on the fictional network. */
  function installCommands(): void {
    const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
    const cli = e2eTsxCommand("packages/cli/src/index.ts");
    const command = (name: string, body: string) =>
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    command(
      "omnesis",
      `cd ${quote(REPO_ROOT)} && exec ${[cli.command, ...cli.args].map(quote).join(" ")} "$@"`,
    );
    const args = ["--fail-with-body", "--silent", "--show-error", "--max-time", "15"];
    command(
      "curl",
      `PATH=${quote(process.env.PATH ?? "")} exec curl ${[...args, ...internet.curlArgs].map(quote).join(" ")} "$@"`,
    );
  }

  /** Runs a command line in a shell of a computer that has never met this gateway. */
  async function onAnotherComputer(line: string): Promise<{ ok: boolean; output: string }> {
    const home = mkdtempSync(join(tmpdir(), "omnesis-pairing-home-"));
    mkdirSync(join(home, ".config", "omnesis"), { recursive: true });
    const env: NodeJS.ProcessEnv = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) => !name.startsWith("OMNESIS_") && name !== "NODE_TLS_REJECT_UNAUTHORIZED",
        ),
      ),
      ...internet.env(),
      HOME: home,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      OMNESIS_CONFIG_DIR: join(home, ".config", "omnesis"),
      OMNESIS_TELEMETRY: "off",
      CI: "1",
      NO_COLOR: "1",
    };
    try {
      const { stdout, stderr } = await execE2EBufferedCommand("/bin/sh", ["-c", line], {
        cwd: home,
        env,
        timeout: 60_000,
        maxBuffer: 1024 * 1024,
      });
      return { ok: true, output: stdout + stderr };
    } catch (error) {
      const { stdout, stderr, message } = error as Error & { stdout?: string; stderr?: string };
      return { ok: false, output: `${stdout ?? ""}${stderr ?? ""}` || message };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  const pairedDevices = async (): Promise<number> => {
    const response = await fetch(`${harness.gatewayUrl}/admin/devices`, {
      headers: { authorization: `Bearer ${harness.bootstrapToken}` },
    });
    return ((await response.json()) as { items: unknown[] }).items.length;
  };

  /** Runs each command on a computer of its own, with a code of its own, and counts the devices. */
  async function expectEachPairs(kind: string, commands: string[]): Promise<void> {
    const before = await pairedDevices();
    const ran = await Promise.all(
      commands.map(async (command) => {
        const code = command.match(/\b[0-9A-F]{10}\b/u)?.[0];
        expect(code, command).toBeDefined();
        const line = command.replaceAll(code!, await newCode(kind));
        return { command: line, ...(await onAnotherComputer(line)) };
      }),
    );
    expect(ran.filter(({ ok }) => !ok)).toEqual([]);
    await expect.poll(pairedDevices, PAGE).toBe(before + commands.length);
  }

  /** Pairs one device through the Devices page, reading what each offered address prints. */
  async function pairOnDevicesPage(kind: string): Promise<{ printed: Printed[]; text: string }> {
    await page.goto(`${harness.gatewayUrl}/portal/settings/devices`);
    await page.locator(".devices-pair-btn").first().click(PAGE);
    await page.locator(`input[name=pair-kind][value=${kind}]`).check({ force: true });
    const name = page.locator("#pair-name");
    if (await name.count()) await name.fill(`Fictional ${kind}`);
    await page.locator(".devices-pair-form button[type=submit]").click();
    const result = page.locator(".devices-pair-result");
    await result
      .locator(
        ".devices-command-address, .devices-phone-error, .devices-phone-reach, .devices-pair-ext-steps",
      )
      .first()
      .waitFor(PAGE);
    const choice = page.locator("#devices-command-address");
    const choices = (await choice.count())
      ? await choice
          .locator("option")
          .evaluateAll((all) => all.map((o) => o.getAttribute("value")!))
      : [null];
    const printed: Printed[] = [];
    for (const gatewayUrl of choices) {
      if (gatewayUrl) {
        await choice.selectOption(gatewayUrl);
        await expect.poll(() => result.innerText()).toContain(`${gatewayUrl}`);
      }
      const commands = await result
        .locator("pre")
        .evaluateAll((all) => all.map((block) => block.textContent!.trim()));
      const at = gatewayUrl ?? commands.join(" ").match(/--gateway-url (\S+)/u)?.[1];
      if (at) printed.push({ gatewayUrl: at, text: await result.innerText(), commands });
    }
    return { printed, text: await result.innerText() };
  }

  const away = (expected: PairingSetup["offered"]) =>
    expected.away.map((origin) => origin.replace("{port}", String(harness.gatewayPort)));

  const isHome = (origin: string) =>
    !away(setup.offered).includes(origin) && new URL(origin).hostname !== "localhost";

  function expectOffered(origins: string[], expected: PairingSetup["offered"]): void {
    const local = `https://localhost:${harness.gatewayPort}`;
    expect(origins.filter((origin) => !isHome(origin) && origin !== local)).toEqual(away(expected));
    expect(origins.includes(local)).toBe(expected.thisComputer);
    // A CI runner has at least the `.local` name the gateway announces.
    expect(origins.some(isHome)).toBe(expected.home);
  }

  test.each(COMMAND_KINDS)(
    "every command it prints for a %s pairs it",
    async (kind) => {
      const { printed } = await pairOnDevicesPage(kind);
      expectOffered(
        printed.map((p) => p.gatewayUrl),
        setup.offered,
      );
      for (const { gatewayUrl, text, commands } of printed) {
        if (setup.reach && away(setup.offered).includes(gatewayUrl))
          expect(text).toContain(setup.reach);
        // The installer needs the network; it takes the same address and fingerprint as the rest.
        const runnable = commands.filter((command) => !command.includes("install.sh"));
        expect(runnable.length).toBeGreaterThan(0);
        const pinned = !(await internet.meet(gatewayUrl))!.publiclyTrusted;
        for (const command of commands) {
          expect(command).toContain(gatewayUrl);
          expect(/--trust-fingerprint|--pinnedpubkey/u.test(command), command).toBe(pinned);
        }
        await expectEachPairs(kind, runnable);
      }
    },
    240_000,
  );

  test("the commands `omnesis devices pair` prints on the gateway's computer pair too", async () => {
    const [named] = away(setup.offered);
    const { stdout, stderr, exitCode } = await harness.runCli(
      ["devices", "pair", "--kind", "cli", "--name", "Fictional terminal"],
      {
        extraEnv: {
          ...internet.env(),
          ...certificateEnv,
          // A certificate for another name is not one the CLI accepts at localhost.
          ...(setup.certified ? { OMNESIS_GATEWAY_URL: named } : {}),
        },
        timeoutMs: 60_000,
      },
    );
    expect(exitCode, stderr).toBe(0);
    const commands = stdout.split("\n").flatMap((line) => {
      const command = line.trim();
      return /^(?:omnesis pair|curl) /u.test(command) ? [command] : [];
    });
    expect(commands, stdout).toHaveLength(2);
    await expectEachPairs("cli", commands);
  }, 120_000);

  test("an address it refuses really fails, even given the fingerprint", async () => {
    const { addresses } = await plan("cli");
    const refused = addresses.filter((address) => !address.usable);
    const fingerprint = await servedFingerprint();
    const worked = await Promise.all(
      refused.map(async ({ gatewayUrl }) => {
        const line = `omnesis pair ${await newCode("cli")} --gateway-url ${gatewayUrl} --trust-fingerprint sha256:${fingerprint}`;
        return (await onAnotherComputer(line)).ok ? gatewayUrl : null;
      }),
    );
    expect(worked.filter(Boolean)).toEqual([]);
  }, 180_000);

  async function servedFingerprint(): Promise<string> {
    return (
      await admin<{ tlsFingerprint: string }>("/admin/devices/pair", {
        kind: "cli",
        name: "Fictional fingerprint",
      })
    ).tlsFingerprint;
  }

  /** Whether an agent's program on the address's own network could sign in to MCP there. */
  async function agentSignsIn(origin: string): Promise<boolean> {
    const met = await internet.meet(origin);
    if (!met?.named) return false;
    const { status, body } = await internet.fetch(
      `${origin}/.well-known/oauth-protected-resource/mcp`,
    );
    return (
      status === 200 && (JSON.parse(body) as { resource: string }).resource === `${origin}/mcp`
    );
  }

  test("an agent's host is offered exactly the addresses it can pair and sign in at", async () => {
    const { printed } = await pairOnDevicesPage("agent");
    expectOffered(
      printed.map((p) => p.gatewayUrl),
      setup.agents,
    );
    for (const { gatewayUrl, commands } of printed) {
      expect(await agentSignsIn(gatewayUrl), gatewayUrl).toBe(true);
      const pinned = !(await internet.meet(gatewayUrl))!.publiclyTrusted;
      expect(commands).toHaveLength(2);
      for (const command of commands) {
        expect(command).toContain(`--gateway-url ${gatewayUrl}`);
        expect(command.includes("--trust-fingerprint")).toBe(pinned);
      }
    }
    for (const { gatewayUrl, usable } of (await plan("agent")).addresses) {
      if (!usable) expect(await agentSignsIn(gatewayUrl), `refused ${gatewayUrl}`).toBe(false);
    }
  }, 120_000);

  test.each(["ios", "android"])(
    "an %s QR code is offered only where the gateway answers",
    async (kind) => {
      const { addresses, recommendedUrl } = await plan(kind);
      const usable = addresses.filter((a) => a.usable).map((a) => a.gatewayUrl);
      for (const origin of usable) {
        expect(await internet.meet(origin), origin).not.toBeNull();
        // iPhones refuse an untrusted certificate anywhere but on the home network.
        if (kind === "ios" && !isHome(origin))
          expect(await internet.meet(origin)).toEqual({ publiclyTrusted: true, named: true });
      }
      expect(usable.filter((origin) => !isHome(origin))).toEqual(away(setup.offered));
      expect(recommendedUrl).toBe(usable[0] ?? null);

      const { text } = await pairOnDevicesPage(kind);
      expect(await page.locator(".devices-pair-result .devices-phone-error").count()).toBe(
        usable.length ? 0 : 1,
      );
      if (setup.reach) expect(text).toContain(setup.reach);
    },
    90_000,
  );

  test("the browser extension is sent to an address Chrome trusts, and told truly where it opens", async () => {
    const { text } = await pairOnDevicesPage("browser");
    const [best] = away(setup.offered);
    if (!best) {
      expect(text).toContain("The Chrome extension cannot connect to this gateway");
      return;
    }
    expect(text).toContain(best);
    expect(await internet.meet(best)).toEqual({ publiclyTrusted: true, named: true });
    expect(text.includes("connected to your Tailscale network")).toBe(
      setup.tailscale?.funnel === false,
    );
  }, 60_000);

  test.each(["portal", "browser"])(
    "a %s is told of no certificate renewal, and of a browser warning only where one appears",
    async (kind) => {
      const usable = (await plan(kind)).addresses.filter((a) => a.usable);
      for (const { gatewayUrl, summary } of usable) {
        const { publiclyTrusted, named } = (await internet.meet(gatewayUrl))!;
        expect(summary, gatewayUrl).not.toContain("renews its certificate");
        expect(summary.includes("The browser may warn"), gatewayUrl).toBe(
          kind === "portal" && !(publiclyTrusted && named),
        );
      }
    },
  );

  /** Opens the connect dialog for agents running at `location`, at each address it lists. */
  async function agentInstructions(
    location: string,
  ): Promise<Array<{ resource: string | null; agents: AgentSteps[] }>> {
    await page.goto(`${harness.gatewayUrl}/portal/settings/access/connect`);
    const where = page.locator(`input[name='access-agent-location'][value=${location}]`);
    await where.waitFor({ ...PAGE, state: "attached" });
    await where.check({ force: true });
    const choice = page.locator("#access-mcp-address");
    const addresses = (await choice.count())
      ? await choice
          .locator("option")
          .evaluateAll((all) => all.map((o) => o.getAttribute("value")!))
      : [null];
    const read: Array<{ resource: string | null; agents: AgentSteps[] }> = [];
    for (const address of addresses) {
      if (address !== null) await choice.selectOption(address);
      const shown = page.locator(".access-mcp-resource code").first();
      const resource = (await choice.count())
        ? await choice.locator("option:checked").innerText()
        : (await shown.count())
          ? await shown.innerText()
          : null;
      const agents: AgentSteps[] = [];
      for (const button of await page.locator("button[data-agent]").all()) {
        const id = (await button.getAttribute("data-agent"))!;
        await button.click();
        const steps = page.locator(`#access-agent-steps[data-agent=${id}]`);
        await steps.waitFor(PAGE);
        const mint = steps.locator(".access-agent-pair-action button");
        if (await mint.count()) {
          await mint.click(PAGE);
          await steps.locator(".access-agent-command, .access-mcp-resource").first().waitFor(PAGE);
        }
        agents.push({
          id,
          warned: (await button.locator(".access-agent-warning").count()) > 0,
          text: await steps.innerText(),
          commands: await steps
            .locator(".access-mcp-resource code")
            .evaluateAll((all) => all.map((code) => code.textContent!)),
        });
        await button.click();
      }
      read.push({ resource: resource?.match(/https?:\/\/\S+/u)?.[0] ?? null, agents });
    }
    return read;
  }

  /** An agent it does not warn about must be able to follow its instructions. */
  async function expectFollowable({ id, commands }: AgentSteps): Promise<void> {
    const harnessUrl = commands.join(" ").match(/--gateway-url (\S+)/u)?.[1];
    if (harnessUrl) {
      expect(await agentSignsIn(harnessUrl), `${id} at ${harnessUrl}`).toBe(true);
      return;
    }
    const resource = commands.join(" ").match(/https?:\/\/[^\s"']+\/mcp/u)?.[0];
    if (!resource) return;
    if (resource.startsWith("http:")) {
      const answer = await fetch(resource, { method: "POST" });
      expect(answer.status, `${id} at ${resource}`).toBe(401);
      return;
    }
    const { origin } = new URL(resource);
    expect(await agentSignsIn(origin), `${id} at ${resource}`).toBe(true);
    const told = commands.some((command) => command.startsWith("export "));
    expect((await internet.meet(origin))!.publiclyTrusted || told, `${id} trusts ${origin}`).toBe(
      true,
    );
  }

  test("an agent on this computer can follow its instructions", async () => {
    const [{ resource, agents }] = (await agentInstructions("machine")) as [
      { resource: string | null; agents: AgentSteps[] },
    ];
    if (setup.localMcpTaken) expect(resource).toBe(`https://localhost:${harness.gatewayPort}/mcp`);
    else expect(resource).toMatch(/^http:\/\/localhost:\d+\/mcp$/u);
    expect(agents.length).toBeGreaterThan(0);
    expect(agents.filter((agent) => agent.warned).map((agent) => agent.id)).toEqual(
      setup.warnedHere ?? [],
    );
    for (const agent of agents) if (!agent.warned) await expectFollowable(agent);
  }, 90_000);

  test("an agent at home is warned exactly where it could not connect", async () => {
    const read = await agentInstructions("home");
    const listed = read.filter(({ agents }) => agents.length > 0);
    expect(listed.length > 0).toBe(setup.homeAgents === true);
    for (const { resource, agents } of listed) {
      const works = await agentSignsIn(new URL(resource!).origin);
      for (const agent of agents) {
        const pairs = agent.id === "openclaw" || agent.id === "hermes";
        // The gateway's own certificate is one only a program that is given its fingerprint trusts.
        expect(agent.warned, `${agent.id} at ${resource}`).toBe(!(pairs && works));
        if (!agent.warned) await expectFollowable(agent);
        else if (pairs) expect(agent.text).toContain(new URL(resource!).hostname);
      }
    }
  }, 120_000);

  test("an agent anywhere else is warned exactly where it could not connect", async () => {
    const read = await agentInstructions("away");
    const agents = read.flatMap((at) => at.agents);
    if (setup.warnedAway === null) {
      expect(agents).toEqual([]);
      return;
    }
    expect(agents.length).toBeGreaterThan(HOSTED.length);
    expect(agents.filter((agent) => agent.warned).map((agent) => agent.id)).toEqual(
      setup.warnedAway,
    );
    for (const agent of agents) if (!agent.warned) await expectFollowable(agent);
  }, 120_000);

  test("the portal threw nothing on the way", () => {
    expect(pageErrors).toEqual([]);
  });
}
