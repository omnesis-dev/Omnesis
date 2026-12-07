// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdir, mkdtemp, rm, readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { GatewayCertificateMonitor } from "./gateway-certificate-monitor.js";
import { gatewayCredentialOptions } from "./gateway-secret-storage.js";
import * as credentials from "./google-credentials.js";
import type { CertificateMonitorOptions, CertificateMonitorStatus } from "./certificate-monitor.js";
let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "gateway-ct-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(directory, { recursive: true, force: true });
});
const known = { publicOrigin: "https://gateway.example.test", spkiFingerprint: "a".repeat(64) };
function port() {
  const value: CertificateMonitorStatus = {
    provider: "certspotter",
    hostname: "gateway.example.test",
    state: "observing",
    incidents: [],
  };
  return { status: vi.fn(() => value), check: vi.fn(() => Promise.resolve(value)) };
}
test("explicit 0 disables: no files, no provider work, and gateway identity is never read", async () => {
  const identity = vi.fn(() => known),
    create = vi.fn(),
    monitor = new GatewayCertificateMonitor({
      configDir: directory,
      env: { OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "0" },
      identity,
      create,
    });
  monitor.start();
  expect(monitor.status()).toMatchObject({ enabled: false, state: "disabled", incidents: [] });
  await monitor.close();
  expect(identity).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(await readdir(directory)).toEqual([]);
});
test("unset enables the monitor, since automatic enrollment relies on it", async () => {
  const watcher = port(),
    create = vi.fn(() => Promise.resolve(watcher)),
    monitor = new GatewayCertificateMonitor({
      configDir: directory,
      env: {},
      identity: () => known,
      create,
    });
  monitor.start();
  await vi.waitFor(() => expect(watcher.check).toHaveBeenCalledOnce());
  expect(monitor.status()).toMatchObject({ enabled: true, state: "observing" });
  await monitor.close();
});

test("a pending monitor recheck retains a marked journal failure instead of admitting another check", async () => {
  const watcher = port();
  watcher.status.mockReturnValue({ ...watcher.status(), state: "pending" });
  const marker = Object.assign(new Error("invented journal publication uncertainty"), {
    cleanupFailure: undefined,
  });
  const monitor = new GatewayCertificateMonitor({
    env: {},
    configDir: directory,
    identity: () => known,
    create: async () => watcher,
  });
  try {
    monitor.start();
    await vi.waitFor(() => expect(watcher.check).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(monitor.cleanupFailure()).toBeUndefined());
    watcher.check.mockRejectedValueOnce(marker);
    monitor.start();
    await vi.waitFor(() => expect(monitor.cleanupFailure()).toBe(marker));
    expect(monitor.status()).toMatchObject({
      state: "unavailable",
      lastError: "ct-provider-unavailable",
    });
    monitor.start();
    expect(watcher.check).toHaveBeenCalledTimes(2);
    const closing = monitor.close();
    expect(monitor.close()).toBe(closing);
    await expect(closing).rejects.toMatchObject({ cleanupFailure: undefined, cause: marker });
    expect(monitor.cleanupFailure()).toBe(marker);
  } finally {
    // A synthetic marker models the producer boundary; there is no Native helper to abandon.
    await monitor.close().catch(() => {});
  }
});
test("unconfigured and unknown-key gateways remain pending, then known identity starts one lazy monitor", async () => {
  let identity: typeof known | undefined;
  const watcher = port(),
    create = vi.fn(() => Promise.resolve(watcher)),
    monitor = new GatewayCertificateMonitor({
      env: { OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1" },
      configDir: directory,
      identity: () => identity,
      create,
    });
  expect(monitor.status().state).toBe("pending");
  identity = {} as typeof known;
  monitor.start();
  identity = { publicOrigin: known.publicOrigin } as typeof known;
  monitor.start();
  expect(create).not.toHaveBeenCalled();
  identity = known;
  monitor.start();
  monitor.status();
  await vi.waitFor(() => expect(watcher.check).toHaveBeenCalledOnce());
  expect(create).toHaveBeenCalledOnce();
  expect(monitor.status()).toMatchObject({
    enabled: true,
    state: "observing",
    hostname: "gateway.example.test",
  });
  await monitor.close();
  expect(monitor.status().state).toBe("disabled");
});
test("default production factory reads only dedicated CT credentials and persists public evidence without endpoint or secret status fields", async () => {
  const file = join(directory, "ct-key.json");
  await credentials.savePrivateJson(file, { apiKey: "ct-test-token" });
  const save = vi.spyOn(credentials, "savePrivateJson");
  let requested!: () => void;
  const request = new Promise<void>((resolve) => {
    requested = resolve;
  });
  const transport = vi.fn<typeof fetch>(() => {
    requested();
    return Promise.resolve(Response.json([]));
  });
  vi.stubGlobal("fetch", transport);
  const monitor = new GatewayCertificateMonitor({
    env: {
      OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1",
      OMNESIS_CLOUD_RELAY_CERTSPOTTER_API_KEY_FILE: file,
    },
    configDir: directory,
    identity: () => known,
  });
  try {
    expect(monitor.status().state).toBe("pending");
    await request;
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    await save.mock.results[0]!.value;
    await vi.waitFor(() => expect(monitor.status().state).toBe("observing"));
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0][1]!.headers).toMatchObject({
      authorization: "Bearer ct-test-token",
    });
    const status = JSON.stringify(monitor.status());
    for (const privateValue of [file, "ct-test-token", "api.certspotter.com"])
      expect(status).not.toContain(privateValue);
    expect(
      JSON.parse(await readFile(join(directory, "cloud-relay/certificate-incidents.json"), "utf8")),
    ).toMatchObject({ hostname: "gateway.example.test", incidents: [] });
  } finally {
    await monitor.close();
  }
});
test("closing a suspended lazy factory cannot create a late orphan poller", async () => {
  const watcher = port();
  let release!: (value: ReturnType<typeof port>) => void;
  const create = vi.fn(
      () => new Promise<ReturnType<typeof port>>((resolve) => (release = resolve)),
    ),
    monitor = new GatewayCertificateMonitor({
      env: { OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1" },
      configDir: directory,
      identity: () => known,
      create,
    });
  monitor.start();
  await vi.waitFor(() => expect(create).toHaveBeenCalledOnce());
  monitor.status();
  let closed = false;
  const closing = monitor.close();
  void closing.then(() => {
    closed = true;
  });
  await Promise.resolve();
  expect(closed).toBe(false);
  release(watcher);
  await closing;
  expect(watcher.check).not.toHaveBeenCalled();
  expect(monitor.status().state).toBe("disabled");
});
test("initialization errors are sanitized and bounded before a later successful retry", async () => {
  let now = Date.now();
  const watcher = port(),
    create = vi
      .fn()
      .mockRejectedValueOnce(new Error("private-path-api-key"))
      .mockResolvedValue(watcher),
    monitor = new GatewayCertificateMonitor({
      env: {
        OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1",
        OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_INTERVAL_MS: "60000",
      },
      configDir: directory,
      identity: () => known,
      create,
      now: () => now,
    });
  monitor.start();
  await vi.waitFor(() => expect(monitor.status().state).toBe("unavailable"));
  monitor.start();
  expect(create).toHaveBeenCalledOnce();
  expect(JSON.stringify(monitor.status())).not.toContain("private-path");
  now += 60000;
  monitor.start();
  await vi.waitFor(() => expect(watcher.check).toHaveBeenCalledOnce());
  expect(monitor.status().state).toBe("observing");
  await monitor.close();
});
test("invalid operator interval, origin, pin and failing identity callbacks never start a provider", async () => {
  for (const interval of ["bad", "0", "59999", "86400001", "1.5"]) {
    const create = vi.fn(),
      monitor = new GatewayCertificateMonitor({
        env: {
          OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1",
          OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_INTERVAL_MS: interval,
        },
        configDir: directory,
        identity: () => known,
        create,
      });
    expect(monitor.status()).toMatchObject({
      state: "unavailable",
      lastError: "ct-configuration-invalid",
    });
    expect(create).not.toHaveBeenCalled();
    await monitor.close();
  }
  for (const identity of [
    () => ({ ...known, publicOrigin: "http://gateway.example.test" }),
    () => ({ ...known, spkiFingerprint: "bad" }),
    () => {
      throw new Error("private identity path");
    },
  ]) {
    const create = vi.fn(),
      monitor = new GatewayCertificateMonitor({
        env: { OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1" },
        configDir: directory,
        identity,
        create,
      });
    expect(monitor.status().state).toBe("unavailable");
    expect(create).not.toHaveBeenCalled();
    await monitor.close();
  }
});
test("local identity changes cannot reuse the old hostname baseline and pending monitors check immediately when a key becomes known", async () => {
  let current: typeof known | undefined = known,
    fail = false;
  const watcher = port(),
    create = vi.fn((_options: Omit<CertificateMonitorOptions, "provider">) =>
      Promise.resolve(watcher),
    ),
    monitor = new GatewayCertificateMonitor({
      env: { OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1" },
      configDir: directory,
      identity: () => {
        if (fail) throw new Error("private-callback");
        return current;
      },
      create,
    });
  monitor.start();
  await vi.waitFor(() => expect(watcher.check).toHaveBeenCalledOnce());
  const getter = create.mock.calls[0][0].expectedSpkiFingerprint;
  expect(getter()).toBe(known.spkiFingerprint);
  current = { ...known, publicOrigin: "https://other.example.test" };
  expect(getter()).toBeUndefined();
  current = { ...known, publicOrigin: "invalid" };
  expect(getter()).toBeUndefined();
  fail = true;
  expect(getter()).toBeUndefined();
  expect(monitor.status()).toMatchObject({
    state: "unavailable",
    lastError: "ct-configuration-invalid",
  });
  fail = false;
  current = undefined;
  expect(getter()).toBeUndefined();
  watcher.status.mockReturnValue({
    provider: "certspotter",
    hostname: "gateway.example.test",
    state: "pending",
    incidents: [],
  });
  monitor.status();
  expect(watcher.check).toHaveBeenCalledOnce();
  current = known;
  monitor.status();
  await vi.waitFor(() => expect(watcher.check.mock.calls.length).toBeGreaterThan(1));
  await monitor.close();
});
const incident = {
  hostname: "gateway.example.test",
  certificateFingerprint: "c".repeat(64),
  spkiFingerprint: "d".repeat(64),
  issuer: "Fictional test issuer",
  serial: "01",
  validFrom: "2028-01-01T00:00:00.000Z",
  validTo: "2028-02-01T00:00:00.000Z",
  providerEntryId: "fixture-1",
  observedAt: "2028-01-02T00:00:00.000Z",
};
test("incidents the journal already holds are reported when the monitor opens, and new ones reach the same callback", async () => {
  const watcher = port();
  watcher.status.mockReturnValue({ ...watcher.status(), state: "incident", incidents: [incident] });
  const onIncident = vi.fn(() => Promise.resolve()),
    create = vi.fn((_options: Omit<CertificateMonitorOptions, "provider">) =>
      Promise.resolve(watcher),
    ),
    monitor = new GatewayCertificateMonitor({
      env: {},
      configDir: directory,
      identity: () => known,
      onIncident,
      create,
    });
  monitor.start();
  await vi.waitFor(() => expect(watcher.check).toHaveBeenCalledOnce());
  expect(onIncident).toHaveBeenCalledExactlyOnceWith([incident]);
  // The monitor itself calls it for incidents it finds later.
  expect(create.mock.calls[0]![0].onIncident).toBe(onIncident);
  await monitor.close();
});
test("a hold that can't be saved when the monitor opens is retried by opening again", async () => {
  let now = Date.now();
  const watcher = port();
  watcher.status.mockReturnValue({ ...watcher.status(), state: "incident", incidents: [incident] });
  const onIncident = vi
      .fn<(value: unknown) => Promise<void>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined),
    create = vi.fn(() => Promise.resolve(watcher)),
    monitor = new GatewayCertificateMonitor({
      env: {},
      configDir: directory,
      identity: () => known,
      onIncident,
      create,
      now: () => now,
    });
  monitor.start();
  await vi.waitFor(() => expect(monitor.status().state).toBe("unavailable"));
  expect(watcher.check).not.toHaveBeenCalled();
  now += 60000;
  monitor.start();
  await vi.waitFor(() => expect(watcher.check).toHaveBeenCalledOnce());
  expect(onIncident).toHaveBeenCalledTimes(2);
  await monitor.close();
});
test("recorded incidents with nobody to tell still start the monitor", async () => {
  const watcher = port();
  watcher.status.mockReturnValue({ ...watcher.status(), state: "incident", incidents: [incident] });
  const monitor = new GatewayCertificateMonitor({
    env: {},
    configDir: directory,
    identity: () => known,
    create: () => Promise.resolve(watcher),
  });
  monitor.start();
  await vi.waitFor(() => expect(watcher.check).toHaveBeenCalledOnce());
  await monitor.close();
});
test("an operator-chosen provider address is used as a base path and must be plain https", async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json([]));
  vi.stubGlobal("fetch", transport);
  for (const [configured, expected] of [
    ["https://ct-mirror.example.test", "https://ct-mirror.example.test/v1/issuances"],
    ["https://ct-mirror.example.test/search", "https://ct-mirror.example.test/search/v1/issuances"],
  ] as const) {
    transport.mockClear();
    const monitor = new GatewayCertificateMonitor({
      env: { OMNESIS_CLOUD_RELAY_CERTSPOTTER_URL: configured },
      configDir: directory,
      identity: () => known,
    });
    monitor.start();
    await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce());
    expect(String(transport.mock.calls[0]![0]).split("?")[0]).toBe(expected);
    await monitor.close();
  }
  for (const configured of [
    "http://ct-mirror.example.test",
    "https://user:secret@ct-mirror.example.test",
    "https://ct-mirror.example.test/?q=1",
    "https://ct-mirror.example.test/#part",
    "not a url",
  ]) {
    const create = vi.fn(),
      monitor = new GatewayCertificateMonitor({
        env: { OMNESIS_CLOUD_RELAY_CERTSPOTTER_URL: configured },
        configDir: directory,
        identity: () => known,
        create,
      });
    expect(monitor.status()).toMatchObject({
      state: "unavailable",
      lastError: "ct-configuration-invalid",
    });
    expect(create).not.toHaveBeenCalled();
    await monitor.close();
  }
});

test("F44: a stand-in for the main CT service gets a crt.sh fallback only when one is named too", async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementation(async (input) =>
      new URL(String(input)).hostname === "ct-mirror.example.test"
        ? new Response("", { status: 503 })
        : Response.json([]),
    );
  vi.stubGlobal("fetch", transport);
  for (const [env, fallback] of [
    [{ OMNESIS_CLOUD_RELAY_CERTSPOTTER_URL: "https://ct-mirror.example.test" }, undefined],
    [
      {
        OMNESIS_CLOUD_RELAY_CERTSPOTTER_URL: "https://ct-mirror.example.test",
        OMNESIS_CLOUD_RELAY_CRTSH_URL: "https://crt-mirror.example.test/search",
      },
      "https://crt-mirror.example.test/search/",
    ],
  ] as const) {
    transport.mockClear();
    const monitor = new GatewayCertificateMonitor({
      env,
      configDir: directory,
      identity: () => known,
    });
    monitor.start();
    await vi.waitFor(() => expect(monitor.status().lastAttemptAt).toBeDefined());
    const asked = transport.mock.calls.map(([url]) => String(url).split("?")[0]);
    if (fallback) {
      await vi.waitFor(() => expect(monitor.status().state).not.toBe("pending"));
      expect(transport.mock.calls.map(([url]) => String(url).split("?")[0])).toContain(fallback);
      expect(monitor.status()).toMatchObject({ lastScanProvider: "crtsh" });
    } else {
      await vi.waitFor(() => expect(monitor.status().state).toBe("unavailable"));
      expect(asked.every((url) => url.startsWith("https://ct-mirror.example.test/"))).toBe(true);
    }
    await monitor.close();
  }
});

const ACCOUNT = "https://acme-v02.api.letsencrypt.org/acme/acct/42";
function caaMonitor(issue: () => string[] | undefined, overrides: Record<string, unknown> = {}) {
  const drift = vi.fn(async (_digest: string) => {});
  const monitor = new GatewayCertificateMonitor({
    configDir: directory,
    env: { OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1" },
    identity: () => undefined,
    caa: async () => ({ hostname: "gateway.example.test", accountUri: ACCOUNT }),
    onCaaDrift: drift,
    caaLookup: async () => issue(),
    ...overrides,
  });
  return { monitor, drift };
}

const OTHER = ["letsencrypt.org; accounturi=https://acme-v02.api.letsencrypt.org/acme/acct/666"];
const BOUND = [`letsencrypt.org; validationmethods=dns-01; accounturi=${ACCOUNT}`];

test("CAA drift raises the incident hold", async () => {
  let issue: string[] | undefined = BOUND;
  const { monitor, drift } = caaMonitor(() => issue);
  await monitor.checkCaa();
  expect(drift).not.toHaveBeenCalled();
  // Rewritten to another account, or removed: both are drift, each with its own evidence.
  issue = OTHER;
  await monitor.checkCaa();
  issue = [];
  await monitor.checkCaa();
  expect(drift.mock.calls.map(([digest]) => digest)).toEqual([
    expect.stringMatching(/^[a-f0-9]{64}$/),
    expect.stringMatching(/^[a-f0-9]{64}$/),
  ]);
  expect(new Set(drift.mock.calls.map(([digest]) => digest)).size).toBe(2);
  // A lookup DNS couldn't answer is not drift.
  issue = undefined;
  await monitor.checkCaa();
  expect(drift).toHaveBeenCalledTimes(2);
  await monitor.close();
});

test("a record not yet seen is not drift: a resolver may serve its cached absence for a while", async () => {
  // Right after publication, a resolver that cached the name's "no CAA record" answer keeps
  // serving it until the negative TTL runs out; a resolver without CAA support never shows it.
  let issue: string[] = [];
  const first = caaMonitor(() => issue);
  await first.monitor.checkCaa();
  await first.monitor.checkCaa();
  expect(first.drift).not.toHaveBeenCalled();
  // Another account named at the name is drift even before this gateway saw its own record.
  issue = OTHER;
  await first.monitor.checkCaa();
  expect(first.drift).toHaveBeenCalledOnce();
  // Once seen, the observation outlives a restart: a removal while the gateway was off counts.
  issue = BOUND;
  await first.monitor.checkCaa();
  await first.monitor.close();
  issue = [];
  const restarted = caaMonitor(() => issue);
  await restarted.monitor.checkCaa();
  expect(restarted.drift).toHaveBeenCalledOnce();
  await restarted.monitor.close();
  // Seeing the record bind one account says nothing about a later account until it is seen too.
  const moved = caaMonitor(() => issue, {
    caa: async () => ({
      hostname: "gateway.example.test",
      accountUri: "https://acme-v02.api.letsencrypt.org/acme/acct/43",
    }),
  });
  await moved.monitor.checkCaa();
  expect(moved.drift).not.toHaveBeenCalled();
  await moved.monitor.close();
});

test("a record seen again keeps its first observation instead of rewriting it", async () => {
  const observed = join(directory, "cloud-relay/caa-observed.json");
  const { monitor } = caaMonitor(() => BOUND);
  await monitor.checkCaa();
  const first = await stat(observed);
  await new Promise((resolve) => setTimeout(resolve, 20));
  await monitor.checkCaa();
  expect((await stat(observed)).mtimeMs).toBe(first.mtimeMs);
  await monitor.close();
});

test("only an observation of this name and account, in the expected shape, makes an absence drift", async () => {
  const observed = join(directory, "cloud-relay/caa-observed.json");
  const options = gatewayCredentialOptions(directory, {
    OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1",
  });
  // An observation of another name says nothing about this one.
  await credentials.savePrivateJson(
    observed,
    { version: 1, hostname: "other.example.test", accountUri: ACCOUNT },
    options,
  );
  const otherName = caaMonitor(() => []);
  await otherName.monitor.checkCaa();
  expect(otherName.drift).not.toHaveBeenCalled();
  await otherName.monitor.close();
  // Nor does a file in an unknown shape.
  await credentials.savePrivateJson(
    observed,
    { version: 2, hostname: "gateway.example.test" },
    options,
  );
  const unknown = caaMonitor(() => []);
  await unknown.monitor.checkCaa();
  expect(unknown.drift).not.toHaveBeenCalled();
  await unknown.monitor.close();
  // An observation that cannot be read is no evidence either: the check fails and runs again later.
  await rm(observed, { force: true });
  await mkdir(observed, { recursive: true });
  const unreadable = caaMonitor(() => []);
  await expect(unreadable.monitor.checkCaa()).resolves.toBeUndefined();
  expect(unreadable.drift).not.toHaveBeenCalled();
  await unreadable.monitor.close();
});

test("the CAA check runs at the monitor's interval only while the monitor runs", async () => {
  const timers: { callback: () => void; ms: number }[] = [];
  vi.spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void, ms: number) => {
    timers.push({ callback, ms });
    return { unref() {} };
  }) as never);
  const cleared = vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {});
  const { monitor, drift } = caaMonitor(() => OTHER);
  monitor.start();
  monitor.start();
  expect(timers.map(({ ms }) => ms)).toEqual([900_000]);
  timers[0]!.callback();
  await vi.waitFor(() => expect(drift).toHaveBeenCalledOnce());
  await monitor.close();
  expect(cleared).toHaveBeenCalled();
  await monitor.checkCaa();
  expect(drift).toHaveBeenCalledOnce();
  const configured = caaMonitor(() => [], {
    env: {
      OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "1",
      OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_INTERVAL_MS: "120000",
    },
  });
  configured.monitor.start();
  expect(timers.at(-1)!.ms).toBe(120_000);
  await configured.monitor.close();
  const disabled = caaMonitor(() => [], {
    env: { OMNESIS_CLOUD_RELAY_CERTIFICATE_MONITOR_ENABLED: "0" },
  });
  disabled.monitor.start();
  await disabled.monitor.checkCaa();
  expect(timers).toHaveLength(2);
  expect(disabled.drift).not.toHaveBeenCalled();
});

test("no published CAA record, or a failing check, raises nothing", async () => {
  const none = caaMonitor(() => [], { caa: async () => undefined });
  await none.monitor.checkCaa();
  expect(none.drift).not.toHaveBeenCalled();
  const failing = caaMonitor(() => [], {
    caa: async () => {
      throw new Error("unreadable");
    },
  });
  await failing.monitor.checkCaa();
  expect(failing.drift).not.toHaveBeenCalled();
  const silent = caaMonitor(() => [], { onCaaDrift: undefined });
  await silent.monitor.checkCaa();
  const unconfigured = new GatewayCertificateMonitor({
    configDir: directory,
    env: {},
    identity: () => undefined,
  });
  await unconfigured.checkCaa();
  unconfigured.start();
  await unconfigured.close();
});

test("the CAA check reads DNS itself when no lookup is given", async () => {
  const caa = await import("./acme-caa.js");
  const lookups = vi.spyOn(caa, "lookupCaa").mockResolvedValue(OTHER);
  const { monitor, drift } = caaMonitor(() => OTHER, { caaLookup: undefined });
  await monitor.checkCaa();
  expect(lookups).toHaveBeenCalledWith("gateway.example.test", expect.any(AbortSignal));
  expect(drift).toHaveBeenCalledOnce();
  await monitor.close();
});
