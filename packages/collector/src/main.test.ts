// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";

// Control mDNS discovery while leaving the rest of @omnesis/core intact
// (createLogger, etc.). main.ts does not launch the daemon on import —
// its self-invocation is gated behind an entrypoint check.
// `vi.hoisted` lets the mock fn be referenced inside the hoisted factory.
const { discoverMock, localUrlMock } = vi.hoisted(() => ({
  discoverMock: vi.fn(),
  localUrlMock: vi.fn(),
}));

vi.mock("@omnesis/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@omnesis/core")>();
  return {
    ...actual,
    readPairingTokenFile: vi.fn(actual.readPairingTokenFile),
    discoverGatewayViaMdns: discoverMock,
    localGatewayRequestUrl: localUrlMock,
  };
});

import {
  makeCommand,
  parseResponsePayload,
  readCollectorPairingState,
  readPairingTokenFile,
  tokenFingerprint,
  writeCollectorPairingState,
  writeCollectorTokenFile,
} from "@omnesis/core";
import {
  handleSourceSyncCommand,
  registerSourceUpdatedCommand,
  resolveCollectorToken,
  gatewayAccessTargets,
  resolveGatewayUrl,
  waitForGateway,
  withSelfPairRetries,
  wsHeartbeatTimeoutMs,
} from "./main.js";
import { SourceConfigReconciler } from "./source-config-reconciler.js";
import { createCommandDispatch } from "./ws-command-dispatch.js";
import type { RegisteredSource, SyncEngine } from "./sync-engine.js";

const SAVED = {
  url: process.env.OMNESIS_GATEWAY_URL,
  requestUrl: process.env.OMNESIS_GATEWAY_REQUEST_URL,
  disable: process.env.OMNESIS_MDNS_DISABLE,
};

beforeEach(() => {
  discoverMock.mockReset();
  localUrlMock.mockReset();
  localUrlMock.mockImplementation((url: string) => url);
  delete process.env.OMNESIS_GATEWAY_URL;
  delete process.env.OMNESIS_GATEWAY_REQUEST_URL;
  delete process.env.OMNESIS_MDNS_DISABLE;
});

afterEach(() => {
  if (SAVED.requestUrl === undefined) delete process.env.OMNESIS_GATEWAY_REQUEST_URL;
  else process.env.OMNESIS_GATEWAY_REQUEST_URL = SAVED.requestUrl;
  if (SAVED.url === undefined) delete process.env.OMNESIS_GATEWAY_URL;
  else process.env.OMNESIS_GATEWAY_URL = SAVED.url;
  if (SAVED.disable === undefined) delete process.env.OMNESIS_MDNS_DISABLE;
  else process.env.OMNESIS_MDNS_DISABLE = SAVED.disable;
});

describe("resolveGatewayUrl", () => {
  test("paired transport connects through its adapter while retaining canonical public identity", async () => {
    process.env.OMNESIS_GATEWAY_URL = "https://canonical.example.com";
    process.env.OMNESIS_GATEWAY_REQUEST_URL = "http://127.0.0.1:12345";
    expect(await resolveGatewayUrl()).toEqual({
      url: "http://127.0.0.1:12345",
      source: "paired",
    });
    expect(discoverMock).not.toHaveBeenCalled();
  });

  test("only a collector on the paired transport shortens the device socket's silence limit", () => {
    // Without it the client keeps its own default.
    expect(wsHeartbeatTimeoutMs()).toBeUndefined();
    process.env.OMNESIS_GATEWAY_REQUEST_URL = "http://127.0.0.1:12345";
    expect(wsHeartbeatTimeoutMs()).toBe(45_000);
    delete process.env.OMNESIS_GATEWAY_REQUEST_URL;
    expect(wsHeartbeatTimeoutMs()).toBeUndefined();
  });

  test("OMNESIS_GATEWAY_URL override beats mDNS discovery", async () => {
    process.env.OMNESIS_GATEWAY_URL = "https://gateway.example.com:7600";
    discoverMock.mockResolvedValue({ url: "https://192.168.1.20:7600", fingerprint: "deadbeef" });

    const result = await resolveGatewayUrl();

    expect(result).toEqual({ url: "https://gateway.example.com:7600", source: "env" });
    expect(discoverMock).not.toHaveBeenCalled();
  });

  test("OMNESIS_MDNS_DISABLE=1 short-circuits to localhost without probing", async () => {
    process.env.OMNESIS_MDNS_DISABLE = "1";

    const result = await resolveGatewayUrl();

    expect(result).toEqual({ url: "https://localhost:7600", source: "default" });
    expect(discoverMock).not.toHaveBeenCalled();
  });

  test("a discovered gateway returns its url + fingerprint", async () => {
    discoverMock.mockResolvedValue({ url: "https://192.168.1.20:7600", fingerprint: "cafef00d" });

    const result = await resolveGatewayUrl();

    expect(result).toEqual({
      url: "https://192.168.1.20:7600",
      source: "mdns",
      fingerprint: "cafef00d",
    });
    expect(discoverMock).toHaveBeenCalledWith({ timeoutMs: 3000 });
  });

  test("falls back to localhost when discovery finds nothing", async () => {
    discoverMock.mockResolvedValue(null);

    const result = await resolveGatewayUrl();

    expect(result).toEqual({ url: "https://localhost:7600", source: "default" });
  });
});

describe("gatewayAccessTargets", () => {
  test("the service token is offered only to a gateway the operator named", () => {
    expect(gatewayAccessTargets({ url: "https://omnesis.example.com", source: "env" })).toEqual([
      "https://omnesis.example.com",
    ]);
    // A gateway found on the LAN is whatever answered there, even when its
    // record names the token's own gateway.
    expect(
      gatewayAccessTargets({
        url: "https://omnesis.example.com",
        source: "mdns",
        fingerprint: "cafef00d",
      }),
    ).toEqual([]);
    expect(gatewayAccessTargets({ url: "https://localhost:7600", source: "default" })).toEqual([]);
  });
});

describe("waitForGateway", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // A collector unit written before installs recorded loopback still names the
  // LAN address, and at boot its gateway may not hold the config directory yet.
  test("switches to loopback once the gateway on this machine holds the config directory", async () => {
    vi.useFakeTimers();
    let gatewayHoldsDir = false;
    localUrlMock.mockImplementation((url: string) =>
      gatewayHoldsDir ? "https://localhost:7600" : url,
    );
    const fetchMock = vi.fn((input: string) =>
      input.startsWith("https://localhost:7600/")
        ? Promise.resolve(new Response("{}", { status: 200 }))
        : Promise.reject(new TypeError("fetch failed")),
    );
    vi.stubGlobal("fetch", fetchMock);

    const waiting = waitForGateway("https://omnesis.local:7600", "/cfg", undefined);
    await vi.advanceTimersByTimeAsync(1_000);
    gatewayHoldsDir = true;
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(waiting).resolves.toBe("https://localhost:7600");
    expect(fetchMock).toHaveBeenCalledWith("https://omnesis.local:7600/health", expect.anything());
    expect(localUrlMock).toHaveBeenCalledWith("https://omnesis.local:7600", "/cfg");
  });

  // A gateway serving a certificate that does not name localhost (an
  // operator-supplied or tailnet one) keeps being reached by the name it carries.
  test("falls back to the recorded address when loopback does not answer", async () => {
    localUrlMock.mockImplementation(() => "https://localhost:7600");
    const fetchMock = vi.fn((input: string) =>
      input.startsWith("https://localhost:7600/")
        ? Promise.reject(new TypeError("fetch failed"))
        : Promise.resolve(new Response("{}", { status: 200 })),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      waitForGateway("https://gateway.example.org:7600", "/cfg", undefined),
    ).resolves.toBe("https://gateway.example.org:7600");
    expect(fetchMock).toHaveBeenCalledWith("https://localhost:7600/health", expect.anything());
    expect(fetchMock).toHaveBeenCalledWith(
      "https://gateway.example.org:7600/health",
      expect.anything(),
    );
  });

  test("a gateway on another machine is reached at the recorded address", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      waitForGateway("https://gateway.example.org:7600", "/cfg", undefined),
    ).resolves.toBe("https://gateway.example.org:7600");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://gateway.example.org:7600/health",
      expect.anything(),
    );
  });

  // A connection the gateway accepted but never answered neither succeeds nor
  // fails; unbounded, it held a collector's start-up for good.
  test("abandons a probe the gateway never answers and tries again on a fresh request", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchMock = vi.fn((_input: string, init?: { signal?: AbortSignal }) => {
      calls += 1;
      if (calls > 1) return Promise.resolve(new Response("{}", { status: 200 }));
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    let settled = false;
    const waiting = waitForGateway("https://gateway.example.org:7600", "/cfg", undefined).finally(
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1 + 1_000);

    await expect(waiting).resolves.toBe("https://gateway.example.org:7600");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("handleSourceSyncCommand", () => {
  const manager = { retryUnhostedSources: vi.fn().mockResolvedValue(undefined) };

  test("tries again to run a source that could not be set up before asking for its sync", async () => {
    const steps: string[] = [];
    await handleSourceSyncCommand(
      {
        triggerSync: () => {
          steps.push("sync");
          return { triggered: [], skipped: [], disabled: [], restarting: [], unhosted: [] };
        },
      },
      {
        retryUnhostedSources: async (pattern) => {
          await Promise.resolve();
          steps.push(`retry ${pattern}`);
        },
      },
      { sourceId: "local-notes:local" },
    );
    expect(steps).toEqual(["retry local-notes:local", "sync"]);
  });

  test("routes the requested source to the engine and maps its buckets to protocol counts", async () => {
    const triggerSync = vi.fn().mockReturnValue({
      triggered: ["local-notes:local"],
      skipped: ["calendar:local"],
      disabled: ["tasks:local"],
      restarting: ["chat:local"],
      unhosted: [],
    });

    const response = await handleSourceSyncCommand({ triggerSync }, manager, {
      sourceId: "local-notes:local",
    });

    expect(response).toEqual({
      ok: true,
      triggered: 1,
      skipped: 1,
      disabled: 1,
      restarting: 1,
    });
    expect(triggerSync).toHaveBeenCalledWith("local-notes:local", { restart: false });
    expect(parseResponsePayload("source.sync", response).ok).toBe(true);
  });

  test("preserves a no-match error with zero counts", async () => {
    const triggerSync = vi.fn().mockReturnValue({
      triggered: [],
      skipped: [],
      disabled: [],
      restarting: [],
      unhosted: [],
      error: "No sources match: missing-source",
    });

    const response = await handleSourceSyncCommand(
      { triggerSync },
      manager,
      makeCommand("source.sync", { sourceId: "missing-source" }),
    );

    expect(response).toEqual({
      ok: false,
      triggered: 0,
      skipped: 0,
      disabled: 0,
      restarting: 0,
      error: "No sources match: missing-source",
    });
    expect(parseResponsePayload("source.sync", response).ok).toBe(true);
  });
});

describe("source.updated dispatch", () => {
  test("applies a persisted mode to an already-registered live source", async () => {
    const source = {
      id: "local-notes:local",
      multiDeviceMode: "exclusive",
    } as RegisteredSource;
    const config = { sources: { [source.id]: { enabled: true } } };
    const reconciler = new SourceConfigReconciler({
      getConfig: () => config,
      getRegisteredKeys: () => new Set([source.id]),
      engine: {
        getSourcesById: (id: string) => (id === source.id ? [source] : []),
        getStatuses: () => [],
      } as unknown as SyncEngine,
      setupSources: vi.fn(async () => undefined),
      findSourcesForKeys: () => [source],
      saveConfig: vi.fn(),
    });
    const dispatch = createCommandDispatch();
    registerSourceUpdatedCommand(dispatch, {
      applySourcesSnapshot: (records, opts) => reconciler.applySnapshot(records, opts),
    });

    await dispatch.handle(
      makeCommand("source.updated", {
        source: {
          id: source.id,
          enabled: true,
          multiDeviceMode: "partitioned",
        },
      }),
    );

    expect(source.multiDeviceMode).toBe("partitioned");
  });
});

/**
 * The credential decision a collector makes at boot. Everything here is
 * driven through a stubbed `fetch`, so the branch that parks a locked-out
 * daemon and the branch that self-pairs a fresh one are both observable
 * without a gateway.
 */
describe("resolveCollectorToken", () => {
  const GATEWAY = "https://gateway.example.com:7600";
  let dir: string;
  let realFetch: typeof globalThis.fetch;
  let savedEnvToken: string | undefined;

  const answer = (routes: {
    config?: number;
    register?: Response | number;
    whoami?: { deviceName?: string; deviceId?: string } | 404;
  }) =>
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/whoami")) {
        if (routes.whoami === 404) return new Response("not found", { status: 404 });
        const status = routes.config ?? 200;
        if (status !== 200) return new Response("nope", { status });
        return Response.json({ tokenId: "tok-1", scopes: ["read"], ...routes.whoami });
      }
      if (url.endsWith("/config")) return new Response("{}", { status: routes.config ?? 200 });
      if (url.endsWith("/admin/devices")) {
        void init;
        const r = routes.register;
        if (typeof r === "number") return new Response("nope", { status: r });
        return r ?? new Response("nope", { status: 401 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    }) as unknown as typeof globalThis.fetch;

  const registered = (token: string, reclaimed = false) =>
    Response.json({ token, reclaimed, device: { id: "dev-1", name: "host-collector" } });

  beforeEach(async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    dir = mkdtempSync(join(tmpdir(), "omnesis-collector-token-"));
    realFetch = globalThis.fetch;
    savedEnvToken = process.env.OMNESIS_TOKEN;
    delete process.env.OMNESIS_TOKEN;
  });

  afterEach(async () => {
    globalThis.fetch = realFetch;
    if (savedEnvToken === undefined) delete process.env.OMNESIS_TOKEN;
    else process.env.OMNESIS_TOKEN = savedEnvToken;
    const { rmSync } = await import("node:fs");
    rmSync(dir, { recursive: true, force: true });
  });

  const recordAuthenticated = (token: string) =>
    writeCollectorPairingState(dir, {
      state: "paired",
      deviceName: "host-collector",
      gatewayUrl: GATEWAY,
      tokenFingerprint: tokenFingerprint(token),
      lastAuthenticatedAt: 1_700_000_000_000,
      unauthorizedAt: null,
      repairCommand: null,
    });

  test("ephemeral adapter ports never replace the saved canonical identity or reset prior authentication", async () => {
    process.env.OMNESIS_GATEWAY_URL = GATEWAY;
    process.env.OMNESIS_GATEWAY_REQUEST_URL = "http://127.0.0.1:12345";
    writeCollectorTokenFile("omn_saved", dir);
    recordAuthenticated("omn_saved");
    globalThis.fetch = answer({ config: 200 });
    expect(await resolveCollectorToken(process.env.OMNESIS_GATEWAY_REQUEST_URL, dir)).toEqual({
      outcome: "token",
      token: "omn_saved",
    });
    expect(readCollectorPairingState(dir)?.gatewayUrl).toBe(GATEWAY);
    globalThis.fetch = answer({ config: 401 });
    expect(await resolveCollectorToken(process.env.OMNESIS_GATEWAY_REQUEST_URL, dir)).toEqual({
      outcome: "needs-pairing",
    });
  });

  test("explicit collector restart never self-pairs a refused credential with the bootstrap token", async () => {
    writeCollectorTokenFile("omn_saved", dir);
    recordAuthenticated("omn_saved");
    process.env.OMNESIS_TOKEN = "omn_fictional_admin";
    const requests: string[] = [];
    const replies = answer({ config: 401 });
    globalThis.fetch = async (input, init) => {
      requests.push(String(input));
      return replies(input, init);
    };
    expect(await resolveCollectorToken(GATEWAY, dir, { allowSelfPair: false })).toEqual({
      outcome: "needs-pairing",
    });
    expect(requests.every((url) => !url.includes("/admin/devices"))).toBe(true);
  });

  test("never bootstraps past an unconfirmed collector token read", async () => {
    process.env.OMNESIS_TOKEN = "omn_fictional_admin";
    const failure = new Error("unreadable token", {
      cause: Object.assign(new Error("helper timed out"), {
        code: "ENOENT",
        cleanupFailure: undefined,
      }),
    });
    vi.mocked(readPairingTokenFile).mockRejectedValueOnce(failure);
    const request = vi.fn<typeof fetch>();
    globalThis.fetch = request;

    await expect(resolveCollectorToken(GATEWAY, dir)).rejects.toBe(failure);
    expect(readPairingTokenFile).toHaveBeenLastCalledWith(dir, "collector-token");
    expect(request).not.toHaveBeenCalled();
  });

  test("keeps a saved token the gateway still accepts, and records that it worked", async () => {
    writeCollectorTokenFile("omn_saved", dir);
    globalThis.fetch = answer({ config: 200 });

    expect(await resolveCollectorToken(GATEWAY, dir)).toEqual({
      outcome: "token",
      token: "omn_saved",
    });
    const state = readCollectorPairingState(dir);
    expect(state?.state).toBe("paired");
    expect(state?.tokenFingerprint).toBe(tokenFingerprint("omn_saved"));
    expect(state?.lastAuthenticatedAt).toBeGreaterThan(0);
  });

  // A collector paired with a code registers under the name the code or the
  // redeem gave it, not the `<host>-collector` it would derive: the record the
  // installer's banner and the uninstall read must carry the gateway's name.
  test("records the name and id the gateway knows the device by", async () => {
    writeCollectorTokenFile("omn_saved", dir);
    globalThis.fetch = answer({
      whoami: { deviceName: "field-station-mac-collector", deviceId: "dev-42" },
    });

    await resolveCollectorToken(GATEWAY, dir);
    const state = readCollectorPairingState(dir);
    expect(state?.deviceName).toBe("field-station-mac-collector");
    expect(state?.deviceId).toBe("dev-42");
  });

  test("a gateway without /whoami is probed through /config and keeps the derived name", async () => {
    writeCollectorTokenFile("omn_saved", dir);
    recordAuthenticated("omn_saved");
    globalThis.fetch = answer({ whoami: 404, config: 200 });

    expect(await resolveCollectorToken(GATEWAY, dir)).toEqual({
      outcome: "token",
      token: "omn_saved",
    });
    expect(readCollectorPairingState(dir)?.deviceName).toBe("host-collector");
  });

  // The gateway-host case: the collector's own token is dead, but the local
  // bootstrap admin token is intact, so it registers again and the gateway
  // hands back its own reclaimed row.
  test("self-pairs with the bootstrap token when the saved one is refused", async () => {
    writeCollectorTokenFile("omn_dead", dir);
    recordAuthenticated("omn_dead");
    process.env.OMNESIS_TOKEN = "omn_admin";
    globalThis.fetch = answer({ config: 401, register: registered("omn_fresh", true) });

    expect(await resolveCollectorToken(GATEWAY, dir)).toEqual({
      outcome: "token",
      token: "omn_fresh",
    });
    expect(readCollectorPairingState(dir)?.tokenFingerprint).toBe(tokenFingerprint("omn_fresh"));
  });

  // A busy gateway that has just answered /health can still close the socket
  // the self-pair request goes out on. One dropped connection used to exit the
  // collector, and a combined container stopped with it, gateway and all.
  test("a self-pair whose connection drops is sent again and pairs", async () => {
    process.env.OMNESIS_TOKEN = "omn_admin";
    const dropped = Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }),
    });
    let registers = 0;
    const base = answer({ register: registered("omn_fresh") });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/admin/devices") && registers++ === 0) throw dropped;
      return base(input, init);
    }) as unknown as typeof globalThis.fetch;

    expect(await resolveCollectorToken(GATEWAY, dir, { selfPairRetryDelaysMs: [0, 0] })).toEqual({
      outcome: "token",
      token: "omn_fresh",
    });
    expect(registers).toBe(2);
  });

  /** The name each self-pair asked the gateway for. */
  const registeredNames = (fetchMock: typeof globalThis.fetch): string[] =>
    (
      fetchMock as unknown as { mock: { calls: Array<[RequestInfo | URL, RequestInit?]> } }
    ).mock.calls
      .filter(([url]) => String(url).endsWith("/admin/devices"))
      .map(([, init]) => (JSON.parse(String(init?.body)) as { name: string }).name);

  // A container that used to report its own name and now reports the host's
  // (the Docker combined role) must come back onto the row it already owns,
  // or a revoke-and-reclaim would leave that row and its sources behind.
  test("re-registers under the name it last paired as, not one derived afresh", async () => {
    const saved = process.env.OMNESIS_COLLECTOR_HOSTNAME;
    process.env.OMNESIS_COLLECTOR_HOSTNAME = "studio-northstar";
    try {
      writeCollectorTokenFile("omn_dead", dir);
      recordAuthenticated("omn_dead");
      process.env.OMNESIS_TOKEN = "omn_admin";
      const fetchMock = answer({ config: 401, register: registered("omn_fresh", true) });
      globalThis.fetch = fetchMock;

      await resolveCollectorToken(GATEWAY, dir);
      expect(registeredNames(fetchMock)).toEqual(["host-collector"]);
      expect(readCollectorPairingState(dir)?.deviceName).toBe("host-collector");
    } finally {
      if (saved === undefined) delete process.env.OMNESIS_COLLECTOR_HOSTNAME;
      else process.env.OMNESIS_COLLECTOR_HOSTNAME = saved;
    }
  });

  test("a first registration takes the reported host name", async () => {
    const saved = process.env.OMNESIS_COLLECTOR_HOSTNAME;
    process.env.OMNESIS_COLLECTOR_HOSTNAME = "studio-northstar";
    try {
      process.env.OMNESIS_TOKEN = "omn_admin";
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/admin/devices")) {
          return Response.json({
            token: "omn_new",
            reclaimed: false,
            device: { id: "dev-2", name: "studio-northstar-collector" },
          });
        }
        throw new Error(`unexpected fetch: ${String(input)}`);
      }) as unknown as typeof globalThis.fetch;
      globalThis.fetch = fetchMock;

      await resolveCollectorToken(GATEWAY, dir);
      expect(registeredNames(fetchMock)).toEqual(["studio-northstar-collector"]);
      expect(readCollectorPairingState(dir)?.deviceName).toBe("studio-northstar-collector");
    } finally {
      if (saved === undefined) delete process.env.OMNESIS_COLLECTOR_HOSTNAME;
      else process.env.OMNESIS_COLLECTOR_HOSTNAME = saved;
    }
  });

  // The remote case: nothing here can register a device, and the credential
  // demonstrably worked before, so this is a revoke and retrying is futile.
  test("reports needs-pairing when a credential that worked is refused and nothing can register", async () => {
    writeCollectorTokenFile("omn_dead", dir);
    recordAuthenticated("omn_dead");
    globalThis.fetch = answer({ config: 401 });

    expect(await resolveCollectorToken(GATEWAY, dir)).toEqual({ outcome: "needs-pairing" });
  });

  test("reports needs-pairing when the bootstrap credential is refused too", async () => {
    writeCollectorTokenFile("omn_dead", dir);
    recordAuthenticated("omn_dead");
    process.env.OMNESIS_TOKEN = "omn_also_dead";
    globalThis.fetch = answer({ config: 401, register: 401 });

    expect(await resolveCollectorToken(GATEWAY, dir)).toEqual({ outcome: "needs-pairing" });
  });

  // A token with no history is a half-finished install, not a revoke: it must
  // fall through to the self-pair rather than park a fresh machine.
  test("a refused token with no history still tries to self-pair", async () => {
    writeCollectorTokenFile("omn_never_worked", dir);
    process.env.OMNESIS_TOKEN = "omn_admin";
    globalThis.fetch = answer({ config: 401, register: registered("omn_fresh") });

    expect(await resolveCollectorToken(GATEWAY, dir)).toEqual({
      outcome: "token",
      token: "omn_fresh",
    });
  });

  test("a refused token with no history and no bootstrap is a hard error, not a park", async () => {
    writeCollectorTokenFile("omn_never_worked", dir);
    globalThis.fetch = answer({ config: 401 });

    await expect(resolveCollectorToken(GATEWAY, dir)).rejects.toThrow(/No auth token found/);
  });

  // The history is bound to the gateway, so re-pointing a collector at a
  // different one starts fresh instead of reading its first 401 as a revoke.
  test("history from another gateway does not make a refusal a revoke", async () => {
    writeCollectorTokenFile("omn_dead", dir);
    writeCollectorPairingState(dir, {
      state: "paired",
      deviceName: "host-collector",
      gatewayUrl: "https://other.example.com:7600",
      tokenFingerprint: tokenFingerprint("omn_dead"),
      lastAuthenticatedAt: 1_700_000_000_000,
      unauthorizedAt: null,
      repairCommand: null,
    });
    globalThis.fetch = answer({ config: 401 });

    await expect(resolveCollectorToken(GATEWAY, dir)).rejects.toThrow(/No auth token found/);
  });

  // A scope refusal means the gateway still knows the credential; parking on
  // it would tell the operator to re-pair a device that is still paired.
  test("a scope refusal is not a revoke", async () => {
    writeCollectorTokenFile("omn_scoped_out", dir);
    recordAuthenticated("omn_scoped_out");
    globalThis.fetch = answer({ config: 403 });

    await expect(resolveCollectorToken(GATEWAY, dir)).rejects.toThrow(/No auth token found/);
  });

  test("an unreachable gateway is never read as a revoke", async () => {
    writeCollectorTokenFile("omn_saved", dir);
    recordAuthenticated("omn_saved");
    globalThis.fetch = vi.fn(() =>
      Promise.reject(new Error("ECONNREFUSED")),
    ) as unknown as typeof globalThis.fetch;

    await expect(resolveCollectorToken(GATEWAY, dir)).rejects.toThrow(/No auth token found/);
  });
});

describe("withSelfPairRetries", () => {
  const ok = () => Response.json({ token: "omn_fresh" });
  const dropped = () =>
    Object.assign(new TypeError("fetch failed"), { cause: new Error("other side closed") });

  test("a gateway that answers 503 while starting is asked again", async () => {
    const send = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(new Response("starting", { status: 503 }))
      .mockResolvedValueOnce(ok());
    expect((await withSelfPairRetries(send, [0, 0])).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test("a refusal is returned at once, never retried", async () => {
    const send = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValue(new Response("taken", { status: 409 }));
    expect((await withSelfPairRetries(send, [0, 0, 0])).status).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("an error that is not the transport is thrown at once", async () => {
    const send = vi.fn<() => Promise<Response>>().mockRejectedValue(new Error("bad config"));
    await expect(withSelfPairRetries(send, [0, 0])).rejects.toThrow("bad config");
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("it gives up after the last delay with the transport's error", async () => {
    const send = vi.fn<() => Promise<Response>>().mockRejectedValue(dropped());
    await expect(withSelfPairRetries(send, [0, 0])).rejects.toThrow("fetch failed");
    expect(send).toHaveBeenCalledTimes(3);
  });
});
