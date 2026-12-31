// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * A browser pairing code says whether the Chrome extension can trust the
 * certificate the gateway serves. The CLI and the portal both warn from this
 * field, so it is pinned here on the route they call, for every certificate
 * tier, and kept off every other kind of code.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SCOPE_ADMIN, type DeviceKind } from "@omnesis/types";
import { createFreshTestDatabase } from "../../../testing/fresh-database.js";
import { createServer } from "../../../server.js";
import { createDevice } from "../../../data/repositories/DeviceRepository.js";
import { createToken } from "../../../data/repositories/TokenRepository.js";
import type { PairingAddressPlan, TlsLifecycleSnapshot, TlsOwnership } from "@omnesis/core";
import type { HostTailscale } from "../../../remote-access/host-tailscale.js";
import type { CloudRelayManagement } from "@omnesis/cloud-relay";
import type { TailscaleEmbedService } from "../../../tailscale-embed/service.js";
import type { TlsLifecyclePort } from "./internals.js";
import type Database from "better-sqlite3";

// Tailscale on this computer answers as each test sets it; no Tailscale command runs.
const hostStatus = vi.hoisted(() => vi.fn());
vi.mock("../../../remote-access/host-tailscale.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../remote-access/host-tailscale.js")>();
  class FixedHostTailscale extends actual.HostTailscaleService {
    override status = hostStatus;
  }
  return { ...actual, HostTailscaleService: FixedHostTailscale };
});

function hostTailscale(servesGateway: boolean): HostTailscale {
  return {
    state: "available",
    dnsName: "gateway.example.ts.net",
    version: "1.104.6",
    port: 8443,
    url: "https://gateway.example.ts.net:8443",
    servesGateway,
    publicGateway: false,
    publicUrls: [],
    taken: [],
  };
}

vi.mock("../../../remote-access/network-discovery.js", () => ({
  discoverGatewayNetworkIdentities: async () => [],
}));

let db: Database.Database;
let dbPath: string;
let fixtureDir: string;
const apps: ReturnType<typeof createServer>[] = [];
function ownedServer(...args: Parameters<typeof createServer>): ReturnType<typeof createServer> {
  const app = createServer(...args);
  apps.push(app);
  return app;
}

function snapshot(
  ownership: TlsOwnership,
  served: Partial<TlsLifecycleSnapshot["served"]> = {},
): TlsLifecycleSnapshot {
  return {
    checkedAt: "2026-10-01T00:00:00.000Z",
    ownership,
    certPath: `/srv/omnesis/tls/${ownership}.pem`,
    keyPath: `/srv/omnesis/tls/${ownership}.key`,
    served: {
      state: "valid",
      fingerprintSha256: "ab".repeat(32),
      subject: "CN=gateway.example.com",
      issuer: "CN=Example CA",
      selfSigned: false,
      notBefore: "2026-09-01T00:00:00.000Z",
      notAfter: "2026-12-01T00:00:00.000Z",
      daysRemaining: 60,
      names: ["gateway.example.com"],
      uncoveredHosts: [],
      ...served,
    },
    pendingReplacement: null,
    renewal: {
      mode: "automatic",
      renewBeforeDays: 30,
      lastAttemptAt: null,
      lastError: null,
      lastRenewedAt: null,
    },
    rotation: null,
  };
}

function lifecycle(snap: TlsLifecycleSnapshot): TlsLifecyclePort {
  return {
    snapshot: () => snap,
    activateFromDisk: () => Promise.resolve(null),
    renew: () => Promise.resolve({ ok: false, reason: "not due", snapshot: snap }),
  };
}

function adminToken(): string {
  const device = createDevice(db, { name: `admin-${randomUUID()}`, kind: "cli" });
  return createToken(db, device.id, [SCOPE_ADMIN]).token;
}

async function pair(
  app: ReturnType<typeof createServer>,
  kind: DeviceKind,
  origin = "https://localhost:7600",
): Promise<Record<string, unknown>> {
  const res = await app.request(`${origin}/admin/devices/pair`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ kind, ...(kind === "integration" ? { name: "Example tool" } : {}) }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(() => {
  fixtureDir = mkdtempSync(join(tmpdir(), "browser-certificate-route-"));
  dbPath = join(fixtureDir, "gateway.db");
  db = createFreshTestDatabase(dbPath);
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map((app) => app.close()));
  db.close();
  rmSync(fixtureDir, { recursive: true, force: true });
});

describe("POST /admin/devices/pair — the browser certificate verdict", () => {
  test("a self-signed gateway still issues the browser code, marked untrusted with the native fix", async () => {
    const app = ownedServer(db, dbPath, {
      tlsLifecycle: lifecycle(snapshot("self-signed", { selfSigned: true })),
    });
    const body = await pair(app, "browser");
    // Not blocked: a browser may trust an authority the gateway cannot see.
    expect(body.pairingCode).toEqual(expect.any(String));
    expect(body.browserCertificate).toMatchObject({
      status: "untrusted",
      certificate: "self-signed",
      reason: "self-signed",
      docsUrl: "https://omnesis.dev/docs/setup#browser-extension",
    });
    const verdict = body.browserCertificate as { title: string; remedy: string };
    expect(verdict.title).toContain("Chrome extension cannot connect to this gateway");
    expect(verdict.remedy).toContain("`omnesis tls provision`");
  });

  test("a containerised gateway's fix is the installer, not `omnesis tls provision`", async () => {
    const app = ownedServer(db, dbPath, {
      tlsLifecycle: lifecycle(snapshot("self-signed", { selfSigned: true })),
      inContainer: true,
    });
    const verdict = (await pair(app, "browser")).browserCertificate as { remedy: string };
    expect(verdict.remedy).toContain("re-run the installer on the gateway host");
    expect(verdict.remedy).not.toContain("tls provision");
  });

  test.each([
    ["tailscale", "trusted"],
    ["mkcert", "local-ca"],
    ["external", "unknown"],
  ] as const)("a %s certificate is reported as %s", async (ownership, status) => {
    const app = ownedServer(db, dbPath, { tlsLifecycle: lifecycle(snapshot(ownership)) });
    expect((await pair(app, "browser")).browserCertificate).toMatchObject({
      status,
      certificate: ownership,
    });
  });

  test("the verdict reads the certificate served at mint time, not one from boot", async () => {
    let current = snapshot("self-signed", { selfSigned: true });
    const app = ownedServer(db, dbPath, {
      tlsLifecycle: { ...lifecycle(current), snapshot: () => current },
    });
    expect((await pair(app, "browser")).browserCertificate).toMatchObject({ status: "untrusted" });
    current = snapshot("tailscale");
    expect((await pair(app, "browser")).browserCertificate).toMatchObject({ status: "trusted" });
  });

  test.each(["cli", "collector", "ios", "android", "portal", "agent", "integration"] as const)(
    "a %s code carries no browser verdict",
    async (kind) => {
      const app = ownedServer(db, dbPath, {
        tlsLifecycle: lifecycle(snapshot("self-signed", { selfSigned: true })),
      });
      const body = await pair(app, kind);
      expect(body.pairingCode).toEqual(expect.any(String));
      expect(body).not.toHaveProperty("browserCertificate");
    },
  );

  test("a composition without TLS wiring issues the browser code without a verdict", async () => {
    const app = ownedServer(db, dbPath, {});
    const body = await pair(app, "browser");
    expect(body.pairingCode).toEqual(expect.any(String));
    expect(body).not.toHaveProperty("browserCertificate");
  });
});

describe("POST /admin/devices/pair — a browser code where the gateway has other addresses", () => {
  const SERVED = "https://gateway.example.ts.net:8443";
  const selfSigned = () => lifecycle(snapshot("self-signed", { selfSigned: true }));
  const served = () => ownedServer(db, dbPath, { tlsLifecycle: selfSigned(), port: 7600 });

  beforeEach(() => {
    hostStatus.mockReset().mockResolvedValue(hostTailscale(true));
  });

  test("minted at the address Tailscale Serve publishes, the code carries no warning", async () => {
    expect((await pair(served(), "browser", SERVED)).browserCertificate).toMatchObject({
      status: "trusted",
      names: ["gateway.example.ts.net"],
      title: null,
      message: null,
      remedy: null,
    });
  });

  test("minted at another address, it names the served one to enter", async () => {
    const { browserCertificate } = await pair(served(), "browser");
    expect(browserCertificate).toMatchObject({
      status: "unknown",
      message: expect.stringContaining(SERVED),
      remedy: null,
      gatewayUrl: SERVED,
    });
  });

  test("a request naming a host Tailscale does not serve the gateway at stays untrusted", async () => {
    hostStatus.mockResolvedValue(hostTailscale(false));
    expect((await pair(served(), "browser", SERVED)).browserCertificate).toMatchObject({
      status: "untrusted",
    });
  });

  test("a failed Tailscale lookup leaves the gateway's own verdict", async () => {
    hostStatus.mockRejectedValue(new Error("tailscale failed"));
    expect((await pair(served(), "browser", SERVED)).browserCertificate).toMatchObject({
      status: "untrusted",
      reason: "self-signed",
    });
  });

  test("a Tailscale lookup that never answers does not hold back the code", async () => {
    hostStatus.mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const app = served();
    const minted = pair(app, "browser", SERVED);
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await Promise.race([minted, null])).not.toBeNull();
    });
    const body = await minted;
    expect(body.pairingCode).toEqual(expect.any(String));
    expect(body.browserCertificate).toMatchObject({ status: "untrusted" });
  });

  test("a code that is not a browser's asks Tailscale nothing", async () => {
    await pair(served(), "cli");
    expect(hostStatus).not.toHaveBeenCalled();
  });

  // The phone apps show the plan's recommended address under the same code.
  async function plan(
    app: ReturnType<typeof createServer>,
    kind: DeviceKind,
    origin: string,
  ): Promise<PairingAddressPlan> {
    const { pairingCode } = await pair(app, kind, origin);
    const res = await app.request(`${origin}/admin/devices/pair-addresses`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ pairingCode }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as PairingAddressPlan;
  }

  test.each([SERVED, "https://gateway.example.ts.net:7600", "https://192.0.2.10:7600"])(
    "from %s, the addresses offered with the code are only the trusted one",
    async (origin) => {
      const { recommendedUrl, addresses } = await plan(served(), "browser", origin);
      expect(recommendedUrl).toBe(SERVED);
      expect(addresses.filter((a) => a.usable).map((a) => a.gatewayUrl)).toEqual([SERVED]);
      // The gateway's own port on the same name is left out rather than listed as refused.
      const refused = origin.includes("192.0.2.10") ? [origin] : [];
      expect(addresses.filter((a) => !a.usable)).toEqual(
        refused.map((gatewayUrl) =>
          expect.objectContaining({
            gatewayUrl,
            reason: expect.stringContaining("Chrome refuses"),
          }),
        ),
      );
    },
  );

  test("with no trusted address, a browser code keeps every address", async () => {
    hostStatus.mockResolvedValue(hostTailscale(false));
    const { addresses } = await plan(served(), "browser", "https://192.0.2.10:7600");
    expect(addresses.find((a) => a.host === "192.0.2.10")?.usable).toBe(true);
  });

  test("an mkcert gateway recommends the trusted address and keeps the others", async () => {
    const app = ownedServer(db, dbPath, {
      tlsLifecycle: lifecycle(snapshot("mkcert")),
      port: 7600,
    });
    const { recommendedUrl, addresses } = await plan(app, "browser", "https://192.0.2.10:7600");
    expect(recommendedUrl).toBe(SERVED);
    expect(addresses.find((a) => a.host === "192.0.2.10")?.usable).toBe(true);
  });

  test("a collector's code leads with the trusted address and keeps the others", async () => {
    const { recommendedUrl, addresses } = await plan(
      served(),
      "collector",
      "https://192.0.2.10:7600",
    );
    expect(recommendedUrl).toBe(SERVED);
    expect(addresses.find((a) => a.host === "192.0.2.10")?.usable).toBe(true);
  });

  test.each([
    [true, "trusted"],
    [false, "untrusted"],
  ])(
    "the gateway's own Tailscale device with a trusted certificate: %s",
    async (trusted, status) => {
      hostStatus.mockResolvedValue({ state: "missing", reason: "not installed" });
      const origin = "https://omnesis-gw.example.ts.net";
      const app = ownedServer(db, dbPath, {
        tlsLifecycle: selfSigned(),
        tailscaleEmbed: {
          tailnetOrigin: () => origin,
          tailnetCertificateTrusted: () => trusted,
          useAdmission: () => {},
        } as unknown as TailscaleEmbedService,
      });
      expect((await pair(app, "browser", origin)).browserCertificate).toMatchObject({ status });
    },
  );

  test.each([
    ["valid", "trusted"],
    ["missing", "untrusted"],
  ])("the Omnesis address with a %s certificate is %s", async (state, status) => {
    const origin = "https://gw-fictional.relay.example.net";
    const app = ownedServer(db, dbPath, {
      tlsLifecycle: selfSigned(),
      cloudRelayManagement: {
        status: async () => ({
          enabled: true,
          publicOrigin: origin,
          enrollment: { state: "enrolled" },
          certificate: { state },
          publicMcp: { ready: true },
        }),
      } as unknown as CloudRelayManagement,
    });
    expect((await pair(app, "browser", origin)).browserCertificate).toMatchObject({ status });
  });
});
