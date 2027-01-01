// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  directProcessLauncher,
  ProcessCleanupUnconfirmedError,
  setProcessLauncher,
} from "../process-launcher/index.js";
import {
  gatewayTarget,
  HostTailscaleService,
  NO_FREE_PORT,
  type RunCli,
  runHostTailscale,
} from "./host-tailscale.js";

const cli = { file: "tailscale", bundledApp: false };
const running = JSON.stringify({
  BackendState: "Running",
  Version: "1.104.6-t0123456789-g0123456789",
  Self: { DNSName: "Studio.Example-Net.ts.net." },
});
const NAME = "studio.example-net.ts.net";
const GATEWAY = gatewayTarget(7600);

/** A `serve status --json` answer: web handlers by port, Funnel ports, raw TCP forwards. */
function serving(
  web: Record<number, Record<string, string>>,
  funnel: number[] = [],
  tcp: Record<number, Record<string, unknown>> = {},
): string {
  return JSON.stringify({
    TCP: {
      ...Object.fromEntries(Object.keys(web).map((port) => [port, { HTTPS: true }])),
      ...tcp,
    },
    Web: Object.fromEntries(
      Object.entries(web).map(([port, handlers]) => [
        `${NAME}:${port}`,
        {
          Handlers: Object.fromEntries(
            Object.entries(handlers).map(([path, proxy]) => [path, { Proxy: proxy }]),
          ),
        },
      ]),
    ),
    AllowFunnel: Object.fromEntries(funnel.map((port) => [`${NAME}:${port}`, true])),
  });
}

/** A command that is not installed fails to start, as `execFile` reports it. */
const notInstalled = () => Object.assign(new Error("spawn tailscale ENOENT"), { code: "ENOENT" });

function service(answers: Record<string, string | Error>, port = 7600, inContainer = false) {
  const run = vi.fn<RunCli>(async (_candidate, args) => {
    const answer = answers[args.join(" ")];
    if (answer === undefined) throw notInstalled();
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { host: new HostTailscaleService(port, [cli], run, inContainer), run };
}

describe("HostTailscaleService", () => {
  test("unconfirmed status cleanup stops candidate discovery", async () => {
    const error = new ProcessCleanupUnconfirmedError({
      exitCode: null,
      signal: "SIGKILL",
      stdout: new Uint8Array(),
      stderr: "",
      cleanupFailure: new Error("synthetic cleanup unavailable"),
    });
    const run = vi.fn<RunCli>(async () => {
      throw error;
    });
    const host = new HostTailscaleService(
      7600,
      [cli, { file: "/fictional/tailscale", bundledApp: false }],
      run,
      false,
    );
    await expect(host.status()).rejects.toBe(error);
    expect(run).toHaveBeenCalledTimes(1);
  });

  test.each(["status", "publish", "unpublish"] as const)(
    "%s propagates unconfirmed serve-status cleanup without changing forwarding",
    async (operation) => {
      const error = new ProcessCleanupUnconfirmedError({
        exitCode: 0,
        signal: null,
        stdout: new Uint8Array(),
        stderr: "",
        cleanupFailure: new Error("synthetic cleanup unavailable"),
      });
      const { host, run } = service({ "status --json": running, "serve status --json": error });
      await expect(operation === "publish" ? host.publish(false) : host[operation]()).rejects.toBe(
        error,
      );
      expect(run.mock.calls.map(([, args]) => args)).toEqual([
        ["status", "--json"],
        ["serve", "status", "--json"],
      ]);
    },
  );

  test.each(["publish", "unpublish"] as const)(
    "%s propagates unconfirmed mutation cleanup without reporting an ordinary refusal",
    async (operation) => {
      const error = new ProcessCleanupUnconfirmedError({
        exitCode: 0,
        signal: null,
        stdout: new Uint8Array(),
        stderr: "",
        cleanupFailure: new Error("synthetic cleanup unavailable"),
      });
      const { host, run } = service({
        "status --json": running,
        "serve status --json": serving({ 443: { "/": GATEWAY }, 8443: { "/": GATEWAY } }),
        [`serve --bg ${GATEWAY}`]: error,
        "serve --https=443 off": error,
      });
      await expect(operation === "publish" ? host.publish(false) : host.unpublish()).rejects.toBe(
        error,
      );
      expect(run).toHaveBeenCalledTimes(3);
    },
  );

  test("not installed is missing; installed but signed out or not running is stopped", async () => {
    expect(await service({}).host.status()).toEqual({
      state: "missing",
      reason: "Tailscale is not installed on this computer.",
    });
    const loggedOut = service({ "status --json": JSON.stringify({ BackendState: "NeedsLogin" }) });
    expect(await loggedOut.host.status()).toEqual({
      state: "stopped",
      reason: expect.stringContaining(
        "installed on this computer but not running or not signed in",
      ),
    });
    // A command that runs but fails, as when the daemon is down, is installed too.
    const down = service({
      "status --json": Object.assign(new Error("exit 1"), {
        stderr: "failed to connect to local tailscaled",
      }),
    });
    expect((await down.host.status()).state).toBe("stopped");
  });

  test("in a container, Tailscale on the computer is unsupported and never asked", async () => {
    const { host, run } = service({ "status --json": running }, 7600, true);
    expect(await host.status()).toEqual({
      state: "unsupported",
      reason: expect.stringContaining("runs in a container"),
    });
    expect(run).not.toHaveBeenCalled();
  });

  test("reports the machine's name and that nothing forwards to the gateway yet", async () => {
    const { host } = service({ "status --json": running, "serve status --json": "{}" });
    expect(await host.status()).toEqual({
      state: "available",
      dnsName: NAME,
      version: "1.104.6",
      port: 443,
      url: `https://${NAME}`,
      servesGateway: false,
      publicGateway: false,
      publicUrls: [],
      taken: [],
    });
  });

  test("names every port Funnel opens the gateway at, its own address first", async () => {
    const at = async (funnel: number[]) => {
      const { host } = service({
        "status --json": running,
        "serve status --json": serving(
          {
            443: { "/": GATEWAY },
            8443: { "/": GATEWAY },
            10000: { "/": "http://localhost:3000" },
          },
          funnel,
        ),
      });
      const status = await host.status();
      return status.state === "available" ? [status.url, status.publicUrls] : null;
    };
    expect(await at([])).toEqual([`https://${NAME}`, []]);
    expect(await at([8443])).toEqual([`https://${NAME}:8443`, [`https://${NAME}:8443`]]);
    expect(await at([443, 8443])).toEqual([
      `https://${NAME}`,
      [`https://${NAME}`, `https://${NAME}:8443`],
    ]);
    // Another app's Funnel opens nothing of the gateway's.
    expect(await at([10000])).toEqual([`https://${NAME}`, []]);
  });

  test("sees a serve or funnel already forwarding to this gateway's port, and not to another", async () => {
    const on443 = (proxy: string, funnel: boolean) =>
      serving({ 443: { "/": proxy } }, funnel ? [443] : []);
    const tailnet = service({
      "status --json": running,
      "serve status --json": on443(gatewayTarget(7600), false),
    });
    expect(await tailnet.host.status()).toMatchObject({
      servesGateway: true,
      publicGateway: false,
    });
    const publicly = service({
      "status --json": running,
      "serve status --json": on443("https+insecure://127.0.0.1:7600", true),
    });
    expect(await publicly.host.status()).toMatchObject({
      servesGateway: true,
      publicGateway: true,
    });
    const other = service({
      "status --json": running,
      "serve status --json": on443("http://localhost:3000", true),
    });
    expect(await other.host.status()).toMatchObject({
      servesGateway: false,
      publicGateway: false,
      port: 8443,
      url: `https://${NAME}:8443`,
    });
  });

  test("publishing runs the documented command, for the tailnet or publicly", async () => {
    const { host, run } = service({
      "status --json": running,
      "serve status --json": "{}",
      [`serve --bg ${gatewayTarget(7600)}`]: "",
      [`funnel --bg ${gatewayTarget(7600)}`]: "",
    });
    expect(await host.publish(false)).toEqual({
      ok: true,
      url: "https://studio.example-net.ts.net",
    });
    expect(await host.publish(true)).toEqual({
      ok: true,
      url: "https://studio.example-net.ts.net",
    });
    expect(run.mock.calls.map(([, args]) => args.join(" "))).toContain(
      `funnel --bg ${gatewayTarget(7600)}`,
    );
  });

  test("taking a public gateway off the Internet keeps its address on the tailnet", async () => {
    // A docs-style setup: 443 publishes the gateway through Funnel, 8443 holds another app.
    const { host, run } = service({
      "status --json": running,
      "serve status --json": serving(
        { 443: { "/": GATEWAY }, 8443: { "/": "http://127.0.0.1:3000" } },
        [443],
      ),
      [`serve --bg ${GATEWAY}`]: "",
    });
    expect(await host.publish(false)).toEqual({ ok: true, url: `https://${NAME}` });
    // `serve` on the same port turns Funnel off and keeps tailnet serving; no other port is touched.
    expect(run.mock.calls.map(([, args]) => args.join(" "))).toEqual([
      "status --json",
      "serve status --json",
      `serve --bg ${GATEWAY}`,
    ]);
  });

  test("unpublishing turns off only the ports that serve this gateway alone", async () => {
    // The gateway on 10000 through Funnel; 443 and 8443 belong to other apps.
    const { host, run } = service({
      "status --json": running,
      "serve status --json": serving(
        {
          443: { "/": gatewayTarget(7601) },
          8443: { "/": "http://127.0.0.1:3000" },
          10000: { "/": GATEWAY },
        },
        [443, 10000],
      ),
      "serve --https=10000 off": "",
    });
    expect(await host.unpublish()).toEqual({ ok: true });
    expect(run.mock.calls.map(([, args]) => args.join(" "))).toEqual([
      "status --json",
      "serve status --json",
      "serve --https=10000 off",
    ]);
  });

  test("unpublishing a gateway nothing serves runs nothing", async () => {
    const { host, run } = service({
      "status --json": running,
      "serve status --json": serving({ 443: { "/": "http://127.0.0.1:3000" } }),
    });
    expect(await host.unpublish()).toEqual({ ok: true });
    expect(run).toHaveBeenCalledTimes(2);
  });

  test("an unpublish Tailscale refuses names the command to run instead", async () => {
    const { host } = service({
      "status --json": running,
      "serve status --json": serving({ 443: { "/": GATEWAY } }, [443]),
      "serve --https=443 off": Object.assign(new Error("exit 1"), {
        stderr: "Access denied: serve config denied",
      }),
    });
    expect(await host.unpublish()).toEqual({
      ok: false,
      reason: expect.stringContaining("not allowed to change Tailscale"),
      command: "tailscale serve --https=443 off",
    });
  });

  test("after a partial unpublish, the command names only the ports still on", async () => {
    const { host } = service({
      "status --json": running,
      "serve status --json": serving({ 443: { "/": GATEWAY }, 10000: { "/": GATEWAY } }, [443]),
      "serve --https=443 off": "",
      "serve --https=10000 off": Object.assign(new Error("exit 1"), {
        stderr: "Access denied: serve config denied",
      }),
    });
    expect(await host.unpublish()).toMatchObject({
      ok: false,
      command: "tailscale serve --https=10000 off",
    });
  });

  test("unpublishing changes nothing when Tailscale is down or will not say what it serves", async () => {
    const stopped = service({ "status --json": JSON.stringify({ BackendState: "Stopped" }) });
    expect(await stopped.host.unpublish()).toMatchObject({ ok: false });
    const unreadable = service({
      "status --json": running,
      "serve status --json": new Error("exit 1"),
    });
    expect(await unreadable.host.unpublish()).toEqual({
      ok: false,
      reason: expect.stringContaining("changed nothing"),
    });
    expect(unreadable.run).toHaveBeenCalledTimes(2);
  });

  test("Funnel's enable link, printed on stdout, is recognised", async () => {
    const { host } = service({
      "status --json": running,
      "serve status --json": "{}",
      [`funnel --bg ${gatewayTarget(7600)}`]: Object.assign(new Error("exit 1"), {
        stdout:
          "Funnel is not enabled on your tailnet. To enable, visit: https://login.tailscale.com/f/funnel?node=abc",
        stderr: "",
      }),
    });
    expect(await host.publish(true)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("does not allow Funnel"),
    });
  });

  test("a refusal names why and the exact command to run instead", async () => {
    const denied = service({
      "status --json": running,
      "serve status --json": "{}",
      [`funnel --bg ${gatewayTarget(7600)}`]: Object.assign(new Error("exit 1"), {
        stderr: "Access denied: serve config denied",
      }),
    });
    expect(await denied.host.publish(true)).toEqual({
      ok: false,
      reason: expect.stringContaining("not allowed to change Tailscale"),
      command: "tailscale funnel --bg https+insecure://localhost:7600",
    });
    const noFunnel = service({
      "status --json": running,
      "serve status --json": "{}",
      [`funnel --bg ${gatewayTarget(7600)}`]: Object.assign(new Error("exit 1"), {
        stderr: "Funnel not enabled. Visit https://login.tailscale.com/f/funnel?node=abc to enable",
      }),
    });
    expect((await noFunnel.host.publish(true)).ok).toBe(false);
    expect(await noFunnel.host.publish(true)).toMatchObject({
      reason: expect.stringContaining("does not allow Funnel"),
    });
    const other = service({
      "status --json": running,
      "serve status --json": "{}",
      [`serve --bg ${gatewayTarget(7600)}`]: Object.assign(new Error("exit 1"), {
        stderr: "something else",
      }),
    });
    expect(await other.host.publish(false)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("did not accept"),
    });
    expect(await service({}).host.publish(false)).toEqual({
      ok: false,
      reason: "Tailscale is not installed on this computer.",
      command: "tailscale serve --bg https+insecure://localhost:7600",
    });
  });

  describe("never takes a port another app holds", () => {
    const OTHER = "http://127.0.0.1:3000";

    test("another app on 443: publishes on 8443, and says so", async () => {
      const { host, run } = service({
        "status --json": running,
        "serve status --json": serving({ 443: { "/": OTHER } }),
        [`serve --bg --https=8443 ${GATEWAY}`]: "",
      });
      expect(await host.status()).toMatchObject({
        port: 8443,
        url: `https://${NAME}:8443`,
        servesGateway: false,
        taken: [{ port: 443, target: OTHER }],
      });
      expect(await host.publish(false)).toEqual({ ok: true, url: `https://${NAME}:8443` });
      const commands = run.mock.calls.map(([, args]) => args.join(" "));
      expect(commands.filter((c) => c.startsWith("serve --bg"))).toEqual([
        `serve --bg --https=8443 ${GATEWAY}`,
      ]);
    });

    test("an app on another path of 443, or a raw TCP forward, holds the port too", async () => {
      const path = service({
        "status --json": running,
        "serve status --json": serving({ 443: { "/": GATEWAY, "/files": OTHER } }),
      });
      expect(await path.host.status()).toMatchObject({
        port: 8443,
        servesGateway: false,
        taken: [{ port: 443, target: GATEWAY }],
      });
      const tcp = service({
        "status --json": running,
        "serve status --json": serving({}, [], { 443: { TCPForward: "127.0.0.1:5432" } }),
      });
      expect(await tcp.host.status()).toMatchObject({
        port: 8443,
        servesGateway: false,
        taken: [{ port: 443, target: "127.0.0.1:5432" }],
      });
    });

    test("a plain HTTP serve holds its port but is no address of this gateway", async () => {
      const { host } = service({
        "status --json": running,
        "serve status --json": serving({ 443: { "/": GATEWAY } }, [], { 443: { HTTP: true } }),
      });
      expect(await host.status()).toMatchObject({
        port: 8443,
        servesGateway: false,
        taken: [{ port: 443, target: GATEWAY }],
      });
    });

    test("a serve still running in a terminal holds its port", async () => {
      const { host } = service({
        "status --json": running,
        "serve status --json": JSON.stringify({
          Foreground: { session1: JSON.parse(serving({ 443: { "/": OTHER } })) },
        }),
      });
      expect(await host.status()).toMatchObject({ port: 8443 });
    });

    test("443 and 8443 taken: publishes publicly on 10000", async () => {
      const { host, run } = service({
        "status --json": running,
        "serve status --json": serving({ 443: { "/": OTHER }, 8443: { "/": OTHER } }),
        [`funnel --bg --https=10000 ${GATEWAY}`]: "",
      });
      expect(await host.publish(true)).toEqual({ ok: true, url: `https://${NAME}:10000` });
      expect(run.mock.calls.map(([, args]) => args.join(" "))).toContain(
        `funnel --bg --https=10000 ${GATEWAY}`,
      );
    });

    test("all three taken: runs nothing and says why", async () => {
      const { host, run } = service({
        "status --json": running,
        "serve status --json": serving({
          443: { "/": OTHER },
          8443: { "/": OTHER },
          10000: { "/": OTHER },
        }),
      });
      expect(await host.status()).toMatchObject({
        port: null,
        servesGateway: false,
        blocked: NO_FREE_PORT,
        taken: [443, 8443, 10000].map((port) => ({ port, target: OTHER })),
      });
      expect(await host.publish(true)).toEqual({ ok: false, reason: NO_FREE_PORT });
      expect(run.mock.calls.every(([, args]) => !args.includes("--bg"))).toBe(true);
    });

    test("served on 10000 already: that is its address, and going public stays there", async () => {
      const { host, run } = service({
        "status --json": running,
        "serve status --json": serving({ 443: { "/": OTHER }, 10000: { "/": GATEWAY } }),
        [`funnel --bg --https=10000 ${GATEWAY}`]: "",
      });
      expect(await host.status()).toMatchObject({
        port: 10000,
        url: `https://${NAME}:10000`,
        servesGateway: true,
        publicGateway: false,
      });
      expect(await host.publish(true)).toEqual({ ok: true, url: `https://${NAME}:10000` });
      expect(run.mock.calls.map(([, args]) => args.join(" "))).toContain(
        `funnel --bg --https=10000 ${GATEWAY}`,
      );
    });

    test("served on a port Funnel refuses: going public adds a Funnel port", async () => {
      const { host, run } = service({
        "status --json": running,
        "serve status --json": serving({ 17000: { "/": GATEWAY } }),
        [`funnel --bg ${GATEWAY}`]: "",
      });
      expect(await host.status()).toMatchObject({
        port: 17000,
        url: `https://${NAME}:17000`,
        servesGateway: true,
      });
      expect(await host.publish(true)).toEqual({ ok: true, url: `https://${NAME}` });
      expect(run.mock.calls.map(([, args]) => args.join(" "))).toContain(`funnel --bg ${GATEWAY}`);
    });

    test("a refusal on 8443 names the command with that port", async () => {
      const { host } = service({
        "status --json": running,
        "serve status --json": serving({ 443: { "/": OTHER } }),
        [`serve --bg --https=8443 ${GATEWAY}`]: Object.assign(new Error("exit 1"), {
          stderr: "Access denied: serve config denied",
        }),
      });
      expect(await host.publish(false)).toEqual({
        ok: false,
        reason: expect.stringContaining("not allowed to change Tailscale"),
        command: `tailscale serve --bg --https=8443 ${GATEWAY}`,
      });
    });

    test("when Tailscale won't say what it serves, nothing runs", async () => {
      const { host, run } = service({
        "status --json": running,
        "serve status --json": Object.assign(new Error("exit 1"), { stderr: "denied" }),
      });
      expect(await host.publish(false)).toEqual({
        ok: false,
        reason: expect.stringContaining("changed nothing"),
        command: `tailscale serve --bg ${GATEWAY}`,
      });
      expect(run.mock.calls.every(([, args]) => !args.includes("--bg"))).toBe(true);
    });
  });
});

test("host CLI probes and changes run through the gateway launcher, including bundled app mode", async () => {
  const run = vi.fn(async () => ({
    exitCode: 0,
    signal: null,
    stderr: "",
    stdout: Buffer.from("ready"),
  }));
  setProcessLauncher({ run });
  try {
    await expect(
      runHostTailscale({ file: "tailscale", bundledApp: true }, ["status", "--json"], 50),
    ).resolves.toBe("ready");
    expect(run).toHaveBeenCalledWith("tailscale", ["status", "--json"], {
      timeoutMs: 50,
      env: { TAILSCALE_BE_CLI: "1" },
    });
  } finally {
    setProcessLauncher(directProcessLauncher);
  }
});

describe("runHostTailscale, when the command fails", () => {
  afterEach(() => setProcessLauncher(directProcessLauncher));
  const fail = (over: object) => {
    setProcessLauncher({
      run: async () => ({
        exitCode: 0,
        signal: null,
        stderr: "",
        stdout: Buffer.from("partial"),
        ...over,
      }),
    });
    return runHostTailscale(cli, ["status", "--json"], 50).catch((error: unknown) => error);
  };

  test("a missing program is told apart from one that would not start", async () => {
    expect(
      await fail({ exitCode: null, failure: "spawn", failureMessage: "spawn tailscale ENOENT" }),
    ).toMatchObject({ code: "ENOENT", message: "spawn tailscale ENOENT" });
    expect(
      await fail({ exitCode: null, failure: "spawn", failureMessage: "spawn tailscale EACCES" }),
    ).toMatchObject({ code: undefined, message: "spawn tailscale EACCES" });
    expect(await fail({ exitCode: null, failure: "spawn" })).toMatchObject({ code: undefined });
  });

  test("an exit with an error keeps what the command printed", async () => {
    expect(await fail({ exitCode: 1, stderr: "Access denied" })).toMatchObject({
      message: "Access denied",
      stderr: "Access denied",
      stdout: "partial",
      code: undefined,
    });
    expect(await fail({ exitCode: 1 })).toMatchObject({ message: "Tailscale failed" });
  });
});

describe("reading what Tailscale already serves", () => {
  const status = async (config: unknown) =>
    service({
      "status --json": running,
      "serve status --json": JSON.stringify(config),
    }).host.status();
  const root = (handler: object) => ({ Handlers: { "/": handler } });

  test("a machine that will not say what it serves is taken to serve nothing", async () => {
    const { host } = service({
      "status --json": running,
      "serve status --json": new Error("exit 1"),
    });
    expect(await host.status()).toMatchObject({ port: 443, servesGateway: false, taken: [] });
  });

  test("a machine that serves nothing says so with null", async () => {
    expect(await status(null)).toMatchObject({ port: 443, servesGateway: false, taken: [] });
  });

  test("what holds a port is named by where it forwards, or not at all", async () => {
    expect(
      await status({
        TCP: { 443: { TCPForward: "127.0.0.1:22" }, 8443: { TCPForward: 22 }, 10000: null },
        Web: {
          [`${NAME}:10000`]: root({ Path: "/srv/www" }),
          // Another name on this machine holds nothing of this one's.
          "other.example-net.ts.net:8443": root({ Proxy: "http://127.0.0.1:3000" }),
        },
      }),
    ).toMatchObject({
      port: null,
      blocked: NO_FREE_PORT,
      servesGateway: false,
      taken: [
        { port: 443, target: "127.0.0.1:22" },
        { port: 8443, target: null },
        { port: 10000, target: "/srv/www" },
      ],
    });
  });

  test("a port held twice is named by the first target that is known", async () => {
    expect(
      await status({
        TCP: { 443: { TCPForward: null }, 8443: { TCPForward: "127.0.0.1:22" } },
        Web: {
          [`${NAME}:443`]: root({ Proxy: "http://127.0.0.1:3000" }),
          [`${NAME}:8443`]: root({ Proxy: "http://127.0.0.1:4000" }),
        },
      }),
    ).toMatchObject({
      taken: [
        { port: 443, target: "http://127.0.0.1:3000" },
        { port: 8443, target: "127.0.0.1:22" },
      ],
    });
  });

  test("a handler that forwards nowhere, or to no address, is another app's", async () => {
    expect(
      await status({
        Web: {
          [`${NAME}:443`]: root({ Text: "hello" }),
          [`${NAME}:8443`]: root({ Proxy: "not an address" }),
          [`${NAME}:10000`]: { Handlers: { "/app": { Proxy: "http://127.0.0.1:3000" } } },
        },
      }),
    ).toMatchObject({
      port: null,
      taken: [
        { port: 443, target: null },
        { port: 8443, target: "not an address" },
        { port: 10000, target: "http://127.0.0.1:3000" },
      ],
    });
  });

  test("a port with no handlers is free", async () => {
    expect(
      await status({ Web: { [`${NAME}:443`]: {}, [`${NAME}:8443`]: { Handlers: {} } } }),
    ).toMatchObject({ port: 443, taken: [] });
  });

  test("the gateway served over plain HTTP, or by a terminal still open, is not its address", async () => {
    expect(
      await status({
        TCP: { 443: { HTTP: true } },
        Web: { [`${NAME}:443`]: root({ Proxy: GATEWAY }) },
        Foreground: { session: { Web: { [`${NAME}:8443`]: root({ Proxy: GATEWAY }) } } },
      }),
    ).toMatchObject({
      port: 10000,
      servesGateway: false,
      taken: [
        { port: 443, target: GATEWAY },
        { port: 8443, target: GATEWAY },
      ],
    });
  });

  test("a port the gateway shares with another app, seen in either order, is the app's", async () => {
    expect(
      await status({
        Web: { [`${NAME}:443`]: root({ Proxy: GATEWAY }) },
        Foreground: { session: { TCP: { 443: { TCPForward: "127.0.0.1:22" } } } },
      }),
    ).toMatchObject({ port: 8443, servesGateway: false, taken: [{ port: 443 }] });
  });

  test("of two ports that serve the gateway, the public one is its address, then Funnel's", async () => {
    const both = {
      [`${NAME}:7000`]: root({ Proxy: GATEWAY }),
      [`${NAME}:8443`]: root({ Proxy: GATEWAY }),
      [`${NAME}:10000`]: root({ Proxy: GATEWAY }),
    };
    expect(await status({ Web: both })).toMatchObject({ port: 8443, publicGateway: false });
    expect(await status({ Web: both, AllowFunnel: { [`${NAME}:10000`]: true } })).toMatchObject({
      port: 10000,
      publicGateway: true,
    });
  });
});

describe("a Tailscale that will not say who it is", () => {
  test("a running node with no name, or no version, is read as far as it goes", async () => {
    const nameless = service({
      "status --json": JSON.stringify({ BackendState: "Running", Self: {} }),
    });
    expect(await nameless.host.status()).toMatchObject({ state: "stopped" });
    const versionless = service({
      "status --json": JSON.stringify({ BackendState: "Running", Self: { DNSName: `${NAME}.` } }),
      "serve status --json": "{}",
    });
    expect(await versionless.host.status()).toMatchObject({ dnsName: NAME, version: null });
  });

  test("nothing is published or taken down where Tailscale is not running", async () => {
    const stopped = { "status --json": JSON.stringify({ BackendState: "Stopped" }) };
    for (const [answers, reason] of [
      [{}, "not installed"],
      [stopped, "not running"],
    ] as const) {
      const { host } = service(answers);
      expect(await host.publish(true)).toEqual({
        ok: false,
        reason: expect.stringContaining(reason),
        command: `tailscale funnel --bg ${GATEWAY}`,
      });
      expect(await host.unpublish()).toEqual({
        ok: false,
        reason: expect.stringContaining(reason),
      });
    }
  });

  test("a refusal that printed nothing is told by its error, or in general terms", async () => {
    const refused = (error: unknown) => {
      const run: RunCli = async (_candidate, args) => {
        if (args[0] === "status") return running;
        if (args[1] === "status") return "{}";
        throw error;
      };
      return new HostTailscaleService(7600, [cli], run, false).publish(false);
    };
    expect(await refused(new Error("operation not permitted"))).toMatchObject({
      reason: expect.stringContaining("not allowed to change Tailscale"),
    });
    expect(await refused({})).toMatchObject({
      reason: "Tailscale did not accept the change. Run the command below to see why.",
    });
  });

  test("by default it asks this computer's own Tailscale", async () => {
    const run = vi.fn(async () => ({
      exitCode: null,
      signal: null,
      stderr: "",
      stdout: new Uint8Array(),
      failure: "spawn" as const,
      failureMessage: "spawn tailscale ENOENT",
    }));
    setProcessLauncher({ run });
    try {
      expect(["missing", "unsupported"]).toContain(
        (await new HostTailscaleService(7600).status()).state,
      );
    } finally {
      setProcessLauncher(directProcessLauncher);
    }
  });
});
