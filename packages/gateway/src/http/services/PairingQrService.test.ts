// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  hostNetworkFromText,
  type HostNetwork,
  type NetworkIdentity,
  type PairingAddressPlan,
} from "@omnesis/core";
import { GatewayNetwork } from "../../remote-access/gateway-network.js";
import { PairingQrService, type RelayPairingAddress } from "./PairingQrService.js";
import type { ServedResource } from "../../access/served-by-gateway.js";
import type { TailnetAddress } from "../../remote-access/gateway-addresses.js";
import type { DeviceKind } from "@omnesis/types";

const IDENTITIES: NetworkIdentity[] = [
  { address: "192.168.1.20", label: "LAN (en0)", kind: "lan", offLan: false },
  { address: "studio-northstar.local", label: "mDNS (.local)", kind: "mdns", offLan: false },
  {
    address: "studio.tail-example.ts.net",
    label: "Tailscale (MagicDNS)",
    kind: "tailscale-magicdns",
    offLan: true,
  },
  { address: "100.101.102.103", label: "Tailscale", kind: "tailscale", offLan: true },
];

/** A service whose every pending code belongs to `kind` (Android: no platform refusals). */
function qr(
  tlsFingerprint?: string | (() => string),
  systemTrustOrigins?: readonly string[] | (() => readonly string[]),
  kind: DeviceKind | null = "android",
  extra: {
    identities?: NetworkIdentity[];
    publiclyTrustedHosts?: string[];
    listenPort?: number;
    advertisedLocalName?: string | null;
    listenAddress?: string;
    certificateRenewsAt?: Date | null;
    hostNames?: string[];
    inContainer?: boolean;
    hostNetwork?: HostNetwork | null;
    strictPinOrigins?: readonly string[];
    tlsSpkiFingerprint?: string | (() => string);
    strictPinSpkiFingerprint?: () => string | undefined;
    relayAddress?: () => Promise<RelayPairingAddress | null>;
    tailnetAddress?: () => TailnetAddress | null;
    preferRelay?: () => boolean;
    serveOrigin?: () => Promise<string | null>;
    /** Funnel opens the served address, with the device API, to the Internet. */
    serveOnInternet?: boolean;
    /** What a client meets at each address; one left out did not answer. */
    met?: Record<string, ServedResource>;
  } = {},
): PairingQrService {
  const { relayAddress, tailnetAddress, serveOrigin } = extra;
  return new PairingQrService({
    addresses: {
      network: new GatewayNetwork({
        discoverIdentities: async () => extra.identities ?? IDENTITIES,
        listenPort: extra.listenPort,
        advertisedLocalName: () => extra.advertisedLocalName ?? null,
        listenAddress: extra.listenAddress,
        hostNames: extra.hostNames ? () => extra.hostNames! : undefined,
        inContainer: extra.inContainer,
        hostNetwork: () => extra.hostNetwork ?? null,
      }),
      relay: relayAddress ?? (async () => null),
      tailnet: tailnetAddress ?? (() => null),
      published: async () => {
        const origin = (await serveOrigin?.()) ?? null;
        return origin ? { origin, internet: extra.serveOnInternet ?? false } : null;
      },
      presented: async () => new Map(Object.entries(extra.met ?? {})),
      declared: () =>
        typeof systemTrustOrigins === "function"
          ? systemTrustOrigins()
          : (systemTrustOrigins ?? []),
      certifiedHosts: () => extra.publiclyTrustedHosts ?? [],
    },
    tlsFingerprint,
    strictPinOrigins: extra.strictPinOrigins && (() => extra.strictPinOrigins ?? []),
    tlsSpkiFingerprint: extra.tlsSpkiFingerprint,
    strictPinSpkiFingerprint: extra.strictPinSpkiFingerprint,
    preferRelay: extra.preferRelay,
    pairingKind: () => kind,
    certificateRenewsAt: () => extra.certificateRenewsAt ?? null,
  });
}

it("a gateway that never connected to the relay makes the same QR codes as before", () => {
  // No relay address and no strict-pin origin: only a mode the caller names can be strict.
  const leaf = "b".repeat(64);
  const publicUrl = "https://public-gateway.example.com";
  const lanUrl = "https://192.168.1.20:7600";
  const service = qr(leaf, [publicUrl], "ios", { tlsSpkiFingerprint: "a".repeat(64) });
  const tls = (gatewayUrl: string, trustMode?: "auto" | "pinned-leaf") =>
    JSON.parse(service.encode({ gatewayUrl, pairingCode: "ABCDEF0123", trustMode })).tls;
  for (const trustMode of [undefined, "auto"] as const) {
    expect(tls(publicUrl, trustMode)).toEqual({ mode: "system" });
    expect(tls(lanUrl, trustMode)).toBeUndefined();
  }
  expect(tls(publicUrl, "pinned-leaf")).toEqual({ mode: "pinned-leaf", fingerprint: leaf });
  expect(JSON.parse(service.encode({ gatewayUrl: lanUrl, pairingCode: "ABCDEF0123" }))).toEqual({
    v: 3,
    gatewayUrl: lanUrl,
    pairingCode: "ABCDEF0123",
    fingerprint: leaf,
  });
});

describe("PairingQrService", () => {
  it("relay QR pairing canonicalizes origins and preserves strict pins even on a publicly trusted hostname", () => {
    const fingerprint = "ab".repeat(32),
      gatewayUrl = "https://gateway.example.test";
    const service = qr(fingerprint, [gatewayUrl], "ios", {
      strictPinOrigins: ["https://GATEWAY.example.test:443/"],
    });
    for (const trustMode of [undefined, "auto", "pinned-leaf", "pinned-leaf-strict"] as const)
      expect(
        JSON.parse(service.encode({ gatewayUrl, pairingCode: "ABCDEF0123", trustMode })).tls,
      ).toEqual({ mode: "pinned-leaf-strict", fingerprint });
    expect(() =>
      service.encode({ gatewayUrl, pairingCode: "ABCDEF0123", trustMode: "system" }),
    ).toThrow("certificate pin");
    expect(() =>
      qr(undefined, [gatewayUrl], "ios", { strictPinOrigins: [gatewayUrl] }).encode({
        gatewayUrl,
        pairingCode: "ABCDEF0123",
      }),
    ).toThrow("fingerprint");
    expect(
      JSON.parse(
        qr(fingerprint, [gatewayUrl], "ios", {
          strictPinOrigins: ["https://different.example.test"],
        }).encode({ gatewayUrl, pairingCode: "ABCDEF0123" }),
      ).tls,
    ).toEqual({ mode: "system" });
  });
  it("reads the served fingerprint at encode time; system trust carries none", () => {
    let served = "ab12cd34".repeat(8);
    const service = qr(() => served, ["https://public-gateway.example.com"]);
    const payload = (gatewayUrl: string) =>
      JSON.parse(service.encode({ pairingCode: "ABCDEF0123", gatewayUrl, trustMode: "auto" })) as {
        v: number;
        fingerprint?: string;
        tls?: unknown;
      };
    expect(payload("https://192.0.2.10:7600")).toMatchObject({ v: 3, fingerprint: served });
    served = "ef56ab78".repeat(8);
    expect(payload("https://192.0.2.10:7600")).toMatchObject({ v: 3, fingerprint: served });
    expect(payload("https://public-gateway.example.com")).toMatchObject({
      v: 4,
      tls: { mode: "system" },
    });
  });

  it("lists network identities with the platform-trusted ones first", async () => {
    const service = qr(undefined, ["https://studio.tail-example.ts.net:7600"]);
    expect((await service.networkIdentities()).map((i) => i.address)).toEqual([
      "studio.tail-example.ts.net",
      "192.168.1.20",
      "studio-northstar.local",
      "100.101.102.103",
    ]);
  });

  const fingerprint = "ab12cd34".repeat(8);

  it("emits system-trusted V4 only for an exact allowlisted HTTPS origin", () => {
    const service = qr(fingerprint, ["https://public-gateway.example.com"]);
    expect(
      JSON.parse(
        service.encode({
          pairingCode: "ABCDEF0123",
          gatewayUrl: "https://public-gateway.example.com",
          trustMode: "system",
        }),
      ),
    ).toEqual({
      v: 4,
      gatewayUrl: "https://public-gateway.example.com",
      pairingCode: "ABCDEF0123",
      tls: { mode: "system" },
    });
    for (const gatewayUrl of [
      "http://public-gateway.example.com",
      "https://public-gateway.example.com.attacker.invalid",
      "https://attacker.invalid@public-gateway.example.com",
      "https://public-gateway.example.com/path",
      "https://other.example.com",
    ]) {
      expect(() =>
        service.encode({ pairingCode: "ABCDEF0123", gatewayUrl, trustMode: "system" }),
      ).toThrow();
    }
  });

  it("emits pinned-leaf V4 only when the gateway has a fingerprint", () => {
    const encoded = qr(fingerprint).encode({
      pairingCode: "ABCDEF0123",
      gatewayUrl: "https://gateway.example.com",
      trustMode: "pinned-leaf",
    });
    expect(JSON.parse(encoded).tls).toEqual({ mode: "pinned-leaf", fingerprint });
    expect(() =>
      qr().encode({
        pairingCode: "ABCDEF0123",
        gatewayUrl: "https://gateway.example.com",
        trustMode: "pinned-leaf",
      }),
    ).toThrow();
  });

  it("automatically prefers stable system trust for an exact allowlisted origin", () => {
    const first = qr(fingerprint, ["https://public-gateway.example.com"]);
    const renewed = qr("cd34ef56".repeat(8), ["https://public-gateway.example.com"]);
    const input = {
      pairingCode: "ABCDEF0123",
      gatewayUrl: "https://public-gateway.example.com",
      trustMode: "auto" as const,
    };
    expect(first.encode(input)).toBe(renewed.encode(input));
    expect(JSON.parse(first.encode(input))).toEqual({
      v: 4,
      gatewayUrl: "https://public-gateway.example.com",
      pairingCode: "ABCDEF0123",
      tls: { mode: "system" },
    });
  });

  it("automatically falls back to leaf pinning outside the exact allowlist", () => {
    const service = qr(fingerprint, ["https://public-gateway.example.com"]);
    const payload = JSON.parse(
      service.encode({
        pairingCode: "ABCDEF0123",
        gatewayUrl: "https://private-gateway.example.com",
        trustMode: "auto",
      }),
    );
    expect(payload).toMatchObject({
      v: 3,
      gatewayUrl: "https://private-gateway.example.com",
      fingerprint,
    });
  });

  it("refuses a plain HTTP address, which no phone app accepts", () => {
    expect(() =>
      qr().encode({
        pairingCode: "ABCDEF0123",
        gatewayUrl: "http://localhost:7600",
        trustMode: "auto",
      }),
    ).toThrow(/HTTPS/);
  });

  it("treats an omitted trustMode as auto", () => {
    expect(
      JSON.parse(
        qr(fingerprint, ["https://gateway.example.com"]).encode({
          pairingCode: "ABCDEF0123",
          gatewayUrl: "https://gateway.example.com",
        }),
      ),
    ).toMatchObject({ v: 4, tls: { mode: "system" } });
    expect(
      JSON.parse(
        qr(fingerprint, [], "android", {
          publiclyTrustedHosts: ["studio.tail-example.ts.net"],
        }).encode({
          pairingCode: "ABCDEF0123",
          gatewayUrl: "https://studio.tail-example.ts.net:7600",
        }),
      ),
    ).toMatchObject({ v: 4, tls: { mode: "system" } });
    expect(
      JSON.parse(
        qr(fingerprint).encode({
          pairingCode: "ABCDEF0123",
          gatewayUrl: "https://gateway.example.com",
        }),
      ).v,
    ).toBe(3);
    expect(
      JSON.parse(
        qr().encode({
          pairingCode: "ABCDEF0123",
          gatewayUrl: "https://localhost:7600",
        }),
      ).v,
    ).toBe(2);
  });

  it("does not crash construction for a legacy base URL that is not an origin", () => {
    const service = qr(fingerprint, ["https://gateway.example.com/base"]);
    expect(() =>
      service.encode({
        pairingCode: "ABCDEF0123",
        gatewayUrl: "https://gateway.example.com",
        trustMode: "system",
      }),
    ).toThrow(/not allowed/);
  });

  it("reads the allowlist live so a config edit applies without restart", () => {
    let origins: string[] = [];
    const service = qr(fingerprint, () => origins);
    const input = {
      pairingCode: "ABCDEF0123",
      gatewayUrl: "https://public-gateway.example.com:7600",
      trustMode: "auto" as const,
    };
    expect(JSON.parse(service.encode(input)).v).toBe(3);
    origins = ["https://public-gateway.example.com:7600"];
    expect(JSON.parse(service.encode(input)).tls).toEqual({ mode: "system" });
  });

  describe("per-phone refusals", () => {
    const tailnetIp = "https://100.101.102.103:7600";

    it("refuses an iPhone a Tailscale IP in every trust mode, even when allowlisted", () => {
      const service = qr(fingerprint, [tailnetIp], "ios");
      for (const trustMode of ["auto", "pinned-leaf", "system", undefined] as const) {
        expect(() =>
          service.encode({ pairingCode: "ABCDEF0123", gatewayUrl: tailnetIp, trustMode }),
        ).toThrow(/Tailscale IP address/);
      }
      const android = qr(fingerprint, [], "android").encode({
        pairingCode: "ABCDEF0123",
        gatewayUrl: tailnetIp,
        trustMode: "auto",
      });
      expect(JSON.parse(android).v).toBe(3);
    });

    it("gives an iPhone a trusted Tailscale name with system trust", () => {
      const name = "https://studio.tail-example.ts.net:7600";
      const encoded = qr(fingerprint, [name], "ios").encode({
        pairingCode: "ABCDEF0123",
        gatewayUrl: name,
        trustMode: "auto",
      });
      expect(JSON.parse(encoded)).toMatchObject({ v: 4, tls: { mode: "system" } });
    });

    it("trusts a publicly certified host at any port a phone reaches it on", () => {
      const service = qr(fingerprint, [], "ios", {
        publiclyTrustedHosts: ["studio.tail-example.ts.net"],
      });
      for (const port of ["7600", "17600"]) {
        const encoded = service.encode({
          pairingCode: "ABCDEF0123",
          gatewayUrl: `https://studio.tail-example.ts.net:${port}`,
          trustMode: "auto",
        });
        expect(JSON.parse(encoded)).toMatchObject({ v: 4, tls: { mode: "system" } });
      }
    });

    it("pins a local address even when an allowlist entry names it", () => {
      const local = "https://studio-northstar.local:7600";
      const encoded = qr(fingerprint, [local], "ios").encode({
        pairingCode: "ABCDEF0123",
        gatewayUrl: local,
        trustMode: "auto",
      });
      expect(JSON.parse(encoded)).toMatchObject({ v: 3, fingerprint });
    });

    it("refuses a code that is not pending", () => {
      expect(() =>
        qr(fingerprint, [], null).encode({
          pairingCode: "ABCDEF0123",
          gatewayUrl: "https://192.168.1.20:7600",
          trustMode: "auto",
        }),
      ).toThrow(/expired or was already used/);
    });
  });

  describe("pairingAddresses", () => {
    const plan = (
      kind: DeviceKind,
      origins: string[] = [],
      extra: Parameters<typeof qr>[3] = {},
      request = { requestHost: "localhost", requestPort: "7600" },
    ) =>
      qr(fingerprint, origins, kind, extra).pairingAddresses({
        pairingCode: "ABCDEF0123",
        ...request,
      });

    it("offers an iPhone only local addresses when no certificate is trusted, and says why", async () => {
      const result = await plan("ios", [], { advertisedLocalName: "omnesis.local" });
      expect(result.platform).toBe("ios");
      expect(result.recommendedUrl).toBe("https://192.168.1.20:7600");
      expect(result.addresses.filter((a) => a.usable).map((a) => a.gatewayUrl)).toEqual([
        "https://192.168.1.20:7600",
        "https://omnesis.local:7600",
      ]);
      expect(result.addresses.filter((a) => !a.usable).map((a) => a.label)).toEqual([
        "Tailscale name",
        "Tailscale IP",
      ]);
      expect(result.awayFromHome).toEqual({
        onTailnet: true,
        tailscaleName: "studio.tail-example.ts.net",
      });
    });

    it("offers the .local name the gateway advertises, never the host's own", async () => {
      const without = await plan("android");
      expect(without.addresses.some((a) => a.host.endsWith(".local"))).toBe(false);
      const withName = await plan("android", [], { advertisedLocalName: "omnesis.local" });
      expect(
        withName.addresses.filter((a) => a.host.endsWith(".local")).map((a) => [a.host, a.label]),
      ).toEqual([["omnesis.local", "Local name"]]);
    });

    it("points a refused Tailscale IP at the trusted Tailscale name once there is one", async () => {
      const untrusted = await plan("ios");
      const trusted = await plan("ios", [], {
        publiclyTrustedHosts: ["studio.tail-example.ts.net"],
      });
      const reason = (result: typeof untrusted) =>
        result.addresses.find((a) => a.label === "Tailscale IP" && !a.usable);
      expect(reason(untrusted)).toMatchObject({
        reason: expect.stringMatching(/Give the gateway a Tailscale certificate/),
      });
      expect(reason(trusted)).toMatchObject({
        reason: expect.stringContaining(
          "Use its Tailscale name, studio.tail-example.ts.net, which",
        ),
      });
    });

    it("warns that a pinned address stops working when the certificate renews", async () => {
      const result = await plan("android", [], {
        publiclyTrustedHosts: ["studio.tail-example.ts.net"],
        certificateRenewsAt: new Date("2026-11-24T12:00:00Z"),
      });
      const byLabel = (label: string) => result.addresses.find((a) => a.label === label);
      expect(byLabel("Tailscale name")).toMatchObject({ systemTrust: true });
      expect(JSON.stringify(byLabel("Tailscale name"))).not.toContain("renews");
      for (const label of ["Local network", "Tailscale IP"]) {
        expect(byLabel(label)).toMatchObject({
          usable: true,
          summary: expect.stringContaining(
            "around 24 November 2026, when the gateway renews its certificate",
          ),
        });
      }
    });

    describe("for a device that verifies the gateway as a browser does", () => {
      const at = (kind: DeviceKind) =>
        qr("ab".repeat(32), [], kind, {
          listenPort: 7600,
          publiclyTrustedHosts: ["studio.tail-example.ts.net"],
          certificateRenewsAt: new Date("2026-11-24T12:00:00Z"),
          relayAddress: async () => ({
            origin: "https://gw-fictional.relay.example.net",
            ready: true,
          }),
        }).pairingAddresses({
          pairingCode: "ABCDEF0123",
          requestHost: "192.168.1.20",
          requestPort: "7600",
        });

      it.each(["portal", "browser"] as const)(
        "never tells a %s to pair again for a renewed certificate, which it does not keep",
        async (kind) => {
          const { addresses } = await at(kind);
          expect(JSON.stringify(addresses)).not.toContain("renews");
          expect(addresses.find((a) => a.label === "Local network")).toMatchObject({
            summary: expect.stringContaining(
              "Pair again if the router gives the gateway a new address.",
            ),
          });
        },
      );

      it("warns whoever opens the portal exactly where no public authority vouches for it", async () => {
        const { addresses } = await at("portal");
        const warned = addresses.filter(
          (a) =>
            a.usable &&
            a.summary.endsWith(" The browser may warn about the gateway's certificate there."),
        );
        expect(warned.map((a) => a.label).sort()).toEqual(["Local network", "Tailscale IP"]);
        expect(addresses.filter((a) => a.usable).length).toBeGreaterThan(warned.length);
        for (const kind of ["browser", "android", "ios", "cli"] as const)
          expect(JSON.stringify(await at(kind)), kind).not.toContain("browser may warn");
      });
    });

    it("leaves out the host's own .local name even when the caller reached the gateway by it", async () => {
      const result = await plan(
        "android",
        [],
        { advertisedLocalName: "omnesis.local" },
        { requestHost: "studio-northstar.local", requestPort: "7600" },
      );
      expect(result.addresses.map((a) => a.host)).not.toContain("studio-northstar.local");
      expect(result.addresses.map((a) => a.host)).toContain("omnesis.local");
    });

    it("never offers the loopback address the caller reached the gateway by", async () => {
      const result = await plan("android");
      expect(result.addresses.some((a) => a.host === "localhost")).toBe(false);
    });

    it("recommends the trusted Tailscale name for an iPhone once it has a certificate", async () => {
      const result = await plan("ios", [], {
        publiclyTrustedHosts: ["studio.tail-example.ts.net"],
      });
      expect(result.recommendedUrl).toBe("https://studio.tail-example.ts.net:7600");
      expect(result.addresses[0]).toMatchObject({
        label: "Tailscale name",
        usable: true,
        reach: "tailnet",
        systemTrust: true,
      });
      expect(result.awayFromHome).toBeNull();
    });

    it("recommends a tailnet address for Android and offers every address", async () => {
      const result = await plan("android");
      expect(result.recommendedUrl).toBe("https://studio.tail-example.ts.net:7600");
      expect(result.addresses.every((a) => a.usable)).toBe(true);
      expect(result.awayFromHome).toBeNull();
    });

    it("adds a trusted public origin the host did not discover, without duplicating one it did", async () => {
      const result = await plan("ios", [
        "https://omnesis.example.com",
        "https://studio.tail-example.ts.net:7600",
      ]);
      const urls = result.addresses.map((a) => a.gatewayUrl);
      expect(urls.slice(0, 2)).toEqual([
        "https://omnesis.example.com",
        "https://studio.tail-example.ts.net:7600",
      ]);
      expect(urls.filter((u) => u === "https://studio.tail-example.ts.net:7600")).toHaveLength(1);
      expect(result.addresses[0]).toMatchObject({ label: "Public address", reach: "anywhere" });
    });

    it("builds discovered addresses on the listen port and the caller's on the port it used", async () => {
      const result = await plan(
        "android",
        [],
        { identities: IDENTITIES.slice(0, 1), listenPort: 7600 },
        { requestHost: "gateway.example.com", requestPort: "17600" },
      );
      expect(result.addresses.map((a) => [a.gatewayUrl, a.label])).toEqual([
        ["https://gateway.example.com:17600", "The address you're using now"],
        ["https://192.168.1.20:7600", "Local network"],
      ]);
    });

    it("tells a host off any tailnet that it has no way to reach phones away from home", async () => {
      const result = await plan("ios", [], { identities: IDENTITIES.slice(0, 2) });
      expect(result.awayFromHome).toEqual({ onTailnet: false, tailscaleName: null });
    });

    it("tells a host on a tailnet without a Tailscale name so", async () => {
      const result = await plan("ios", [], {
        identities: [IDENTITIES[0]!, IDENTITIES[3]!],
      });
      expect(result.awayFromHome).toEqual({ onTailnet: true, tailscaleName: null });
    });

    it("has no recommendation when the phone can use none of the addresses", async () => {
      const result = await plan("ios", [], { identities: IDENTITIES.slice(3) });
      expect(result.recommendedUrl).toBeNull();
      expect(result.addresses.every((a) => !a.usable)).toBe(true);
    });

    describe("a gateway in a container on a Docker bridge network", () => {
      // What the gateway sees from inside the container: its own bridge
      // address and container hostname, never the host's.
      const CONTAINER: NetworkIdentity[] = [
        { address: "172.20.0.5", label: "LAN (eth0)", kind: "lan", offLan: false },
        { address: "gateway.local", label: "mDNS (.local)", kind: "mdns", offLan: false },
      ];
      // What the Docker installer hands it in OMNESIS_TLS_EXTRA_NAMES.
      const HOST_NAMES = [
        "studio",
        "studio.local",
        "192.168.1.20",
        "100.101.102.103",
        "2001:db8::40",
      ];
      const bridged = (overrides: Parameters<typeof qr>[3] = {}) => ({
        identities: CONTAINER,
        advertisedLocalName: "omnesis.local",
        hostNames: HOST_NAMES,
        inContainer: true,
        listenPort: 7600,
        ...overrides,
      });

      it("recommends the host's LAN address to an iPhone, and refuses the container's", async () => {
        const result = await plan("ios", [], bridged());
        expect(result.recommendedUrl).toBe("https://192.168.1.20:7600");
        expect(
          result.addresses.filter((a) => a.usable).map((a) => [a.gatewayUrl, a.label]),
        ).toEqual([
          ["https://192.168.1.20:7600", "Local network"],
          ["https://studio:7600", "Host name"],
        ]);
        // The existing iPhone rule still holds for a Tailscale IP the host
        // names; the container's address and name are refused, with why.
        expect(
          result.addresses.filter((a) => !a.usable).map((a) => [a.gatewayUrl, a.label]),
        ).toEqual([
          ["https://100.101.102.103:7600", "Tailscale IP"],
          ["https://172.20.0.5:7600", "Docker container address"],
          ["https://omnesis.local:7600", "Docker container name"],
        ]);
        expect(result.addresses.find((a) => a.host === "172.20.0.5")).toMatchObject({
          usable: false,
          reason: expect.stringContaining("exists only inside Docker"),
        });
        expect(result.awayFromHome).toEqual({ onTailnet: true, tailscaleName: null });
      });

      it("recommends the host's Tailscale IP to Android, as it would natively", async () => {
        const result = await plan("android", [], bridged());
        expect(result.addresses.map((a) => a.gatewayUrl)).toEqual([
          "https://100.101.102.103:7600",
          "https://192.168.1.20:7600",
          "https://studio:7600",
          "https://172.20.0.5:7600",
          "https://omnesis.local:7600",
        ]);
        expect(result.addresses[0]).toMatchObject({ label: "Tailscale IP", reach: "tailnet" });
        expect(result.awayFromHome).toBeNull();
      });

      it("never offers the host's own .local name or an IPv6 address it was given", async () => {
        const hosts = (await plan("android", [], bridged())).addresses.map((a) => a.host);
        expect(hosts).not.toContain("studio.local");
        expect(hosts).not.toContain("2001:db8::40");
      });

      it("keeps a trusted name ahead of the host names", async () => {
        const result = await plan(
          "ios",
          [],
          bridged({
            hostNames: [...HOST_NAMES, "studio.tail-example.ts.net"],
            publiclyTrustedHosts: ["studio.tail-example.ts.net"],
          }),
        );
        expect(result.recommendedUrl).toBe("https://studio.tail-example.ts.net:7600");
        expect(result.addresses[0]).toMatchObject({ label: "Tailscale name", systemTrust: true });
      });

      it("treats addresses as the host's when it shares the host's network", async () => {
        const result = await plan(
          "ios",
          [],
          bridged({
            identities: [
              { address: "192.168.1.20", label: "LAN (eth0)", kind: "lan", offLan: false },
            ],
          }),
        );
        expect(result.addresses.map((a) => [a.gatewayUrl, a.label])).toEqual([
          ["https://192.168.1.20:7600", "Local network"],
          ["https://studio:7600", "Host name"],
          ["https://omnesis.local:7600", "Local name"],
          ["https://100.101.102.103:7600", "Tailscale IP"],
        ]);
      });

      it("keeps the container's address when it was given no host names", async () => {
        const result = await plan("ios", [], bridged({ hostNames: [] }));
        expect(result.recommendedUrl).toBe("https://172.20.0.5:7600");
        expect(result.addresses[0]).toMatchObject({ label: "Local network" });
      });

      it("offers host names outside a container without demoting what it discovers", async () => {
        const result = await plan(
          "ios",
          [],
          bridged({ inContainer: false, hostNames: ["192.168.1.20"] }),
        );
        expect(result.addresses.map((a) => [a.gatewayUrl, a.label])).toEqual([
          ["https://192.168.1.20:7600", "Local network"],
          ["https://172.20.0.5:7600", "Local network"],
          ["https://omnesis.local:7600", "Local name"],
        ]);
      });
    });

    describe("a gateway in a container whose host's launcher recorded the host's network", () => {
      // What the gateway sees from inside the container on Docker's bridge.
      const CONTAINER: NetworkIdentity[] = [
        { address: "172.20.0.5", label: "LAN (eth0)", kind: "lan", offLan: false },
        { address: "gateway.local", label: "mDNS (.local)", kind: "mdns", offLan: false },
      ];
      // What the launcher on a Mac host records: Wi-Fi, a VM bridge, a VPN
      // tunnel and the Tailscale interface, with the gateway published on 8443.
      const HOST = hostNetworkFromText(
        [
          "# written by the launcher",
          "port 8443",
          "local-name studio-northstar.local",
          "interface lo0 127.0.0.1",
          "interface en0 192.168.1.81",
          "interface bridge100 198.51.100.1",
          "interface utun2 10.1.2.3",
          "interface utun4 100.64.0.7",
        ].join("\n"),
      );
      const recorded = (overrides: Parameters<typeof qr>[3] = {}) => ({
        identities: CONTAINER,
        advertisedLocalName: "omnesis.local",
        inContainer: true,
        listenPort: 7600,
        hostNetwork: HOST,
        ...overrides,
      });

      it("offers an iPhone the host's LAN address and .local name at the published port", async () => {
        const result = await plan("ios", [], recorded());
        expect(result.recommendedUrl).toBe("https://192.168.1.81:8443");
        expect(
          result.addresses.filter((a) => a.usable).map((a) => [a.gatewayUrl, a.label]),
        ).toEqual([
          ["https://192.168.1.81:8443", "Local network"],
          ["https://studio-northstar.local:8443", "Local name"],
        ]);
        expect(result.addresses.find((a) => a.host === "192.168.1.81")).toMatchObject({
          reach: "local-network",
          summary: expect.stringContaining("same network as the gateway"),
        });
        expect(
          result.addresses.filter((a) => !a.usable).map((a) => [a.gatewayUrl, a.label]),
        ).toEqual([
          ["https://100.64.0.7:8443", "Tailscale IP"],
          ["https://172.20.0.5:8443", "Docker container address"],
          ["https://omnesis.local:8443", "Docker container name"],
        ]);
        expect(result.awayFromHome).toEqual({ onTailnet: true, tailscaleName: null });
      });

      it("never offers a container address, a VM bridge or a VPN tunnel as usable", async () => {
        for (const kind of ["ios", "android"] as const) {
          const usable = (await plan(kind, [], recorded())).addresses
            .filter((a) => a.usable)
            .map((a) => a.host);
          for (const host of ["172.20.0.5", "omnesis.local", "gateway.local", "198.51.100.1"]) {
            expect(usable).not.toContain(host);
          }
          expect(usable).not.toContain("10.1.2.3");
          expect(usable).not.toContain("127.0.0.1");
        }
      });

      it("recommends the host's Tailscale IP to Android", async () => {
        const result = await plan("android", [], recorded());
        expect(result.addresses.filter((a) => a.usable).map((a) => a.gatewayUrl)).toEqual([
          "https://100.64.0.7:8443",
          "https://192.168.1.81:8443",
          "https://studio-northstar.local:8443",
        ]);
        expect(result.awayFromHome).toBeNull();
      });

      it("recommends the host's Tailscale name to an iPhone once its certificate covers it", async () => {
        const result = await plan("ios", ["https://studio.tail-example.ts.net:8443"], recorded());
        expect(result.recommendedUrl).toBe("https://studio.tail-example.ts.net:8443");
        expect(result.addresses[0]).toMatchObject({ label: "Tailscale name", systemTrust: true });
        expect(result.addresses.find((a) => a.host === "100.64.0.7")).toMatchObject({
          usable: false,
          reason: expect.stringContaining("studio.tail-example.ts.net"),
        });
      });

      it("leaves out a host's .local name it did not record as answering mDNS", async () => {
        const result = await plan(
          "ios",
          [],
          recorded({
            hostNetwork: hostNetworkFromText("port 7600\ninterface en0 192.168.1.81"),
          }),
        );
        expect(result.addresses.filter((a) => a.usable).map((a) => a.gatewayUrl)).toEqual([
          "https://192.168.1.81:7600",
        ]);
      });

      it("offers only what the record says now, not an address the installer wrote earlier", async () => {
        const result = await plan(
          "ios",
          [],
          recorded({ hostNames: ["studio-northstar", "192.168.1.50"] }),
        );
        const hosts = result.addresses.map((a) => a.host);
        expect(hosts).not.toContain("192.168.1.50");
        expect(result.addresses.filter((a) => a.usable).map((a) => a.gatewayUrl)).toEqual([
          "https://192.168.1.81:8443",
          "https://studio-northstar.local:8443",
          "https://studio-northstar:8443",
        ]);
      });

      it("skips the address a caller inside Docker used, and keeps one from the host", async () => {
        const fromCli = await plan("ios", [], recorded(), {
          requestHost: "studio.tail-example.ts.net",
          requestPort: "7600",
        });
        expect(fromCli.addresses.map((a) => a.host)).not.toContain("studio.tail-example.ts.net");
        const fromContainer = await plan("android", [], recorded(), {
          requestHost: "gateway",
          requestPort: "8443",
        });
        expect(fromContainer.addresses.map((a) => a.host)).not.toContain("gateway");
        const fromBrowser = await plan("android", [], recorded(), {
          requestHost: "studio.example.com",
          requestPort: "8443",
        });
        expect(fromBrowser.addresses.map((a) => a.gatewayUrl)).toContain(
          "https://studio.example.com:8443",
        );
      });

      it("lists the host's identities, not the container's, for other devices", async () => {
        const identities = await qr(fingerprint, [], "android", recorded()).networkIdentities();
        expect(identities.map((i) => i.address)).toEqual([
          "192.168.1.81",
          "studio-northstar.local",
          "100.64.0.7",
        ]);
      });

      it("ignores a record outside a container: a native gateway discovers its own network", async () => {
        const result = await plan("ios", [], recorded({ inContainer: false }));
        expect(result.addresses.filter((a) => a.usable).map((a) => a.gatewayUrl)).toEqual([
          "https://172.20.0.5:7600",
          "https://omnesis.local:7600",
        ]);
      });
    });

    it("omits the port for a gateway reached on the default HTTPS port", async () => {
      const result = await plan(
        "android",
        [],
        { identities: [] },
        { requestHost: "192.168.1.20", requestPort: "" },
      );
      expect(result.recommendedUrl).toBe("https://192.168.1.20");
    });
  });
});

describe("stable key trust", () => {
  it("strict relay QRs bind the served SPKI at encode time", () => {
    const gatewayUrl = "https://public-gateway.example.com";
    let spki = "a".repeat(64);
    const service = qr("b".repeat(64), [gatewayUrl], "ios", {
      strictPinOrigins: [gatewayUrl],
      tlsSpkiFingerprint: () => spki,
    });
    const encode = () => JSON.parse(service.encode({ gatewayUrl, pairingCode: "ABCDEF0123" }));
    expect(encode().tls).toEqual({ mode: "pinned-key-strict", spkiFingerprint: spki });
    spki = "c".repeat(64);
    expect(encode().tls.spkiFingerprint).toBe(spki);
  });
  it("explicit key pinning requires a well formed SPKI, separate from a leaf fingerprint", () => {
    const gatewayUrl = "https://public-gateway.example.com";
    for (const spki of [undefined, "invalid"]) {
      expect(() =>
        qr("b".repeat(64), [gatewayUrl], "ios", { tlsSpkiFingerprint: spki }).encode({
          gatewayUrl,
          pairingCode: "ABCDEF0123",
          trustMode: "pinned-key-strict",
        }),
      ).toThrow("SPKI");
    }
    expect(
      JSON.parse(
        qr(undefined, [gatewayUrl], "ios", { tlsSpkiFingerprint: "a".repeat(64) }).encode({
          gatewayUrl,
          pairingCode: "ABCDEF0123",
          trustMode: "pinned-key-strict",
        }),
      ).tls,
    ).toEqual({ mode: "pinned-key-strict", spkiFingerprint: "a".repeat(64) });
  });
});

describe("duplicate and invalid route metadata", () => {
  it("offers each recorded host once when configured names and container advertisements overlap", async () => {
    const service = qr("a".repeat(64), ["https://192.168.1.20"], "android", {
      inContainer: true,
      hostNames: ["192.168.1.20"],
      identities: IDENTITIES,
      hostNetwork: hostNetworkFromText(
        "port 443\nlocal-name studio.local\ninterface en0 192.168.1.20",
      ),
      advertisedLocalName: "studio.local",
    });
    const plan = await service.pairingAddresses({
      pairingCode: "fictional",
      requestHost: "192.168.1.20",
      requestPort: "443",
    });
    const urls = plan.addresses.map((a) => a.gatewayUrl);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls.filter((url) => url === "https://192.168.1.20")).toHaveLength(1);
    expect(urls.filter((url) => url === "https://studio.local")).toHaveLength(1);
    const withoutAdvertisement = qr("a".repeat(64), [], "android", {
      inContainer: true,
      hostNames: ["192.168.1.20"],
      advertisedLocalName: null,
      identities: [{ kind: "lan", address: "172.20.0.5", label: "Container", offLan: false }],
    });
    expect(
      (
        await withoutAdvertisement.pairingAddresses({
          pairingCode: "fictional",
          requestHost: "gateway",
          requestPort: "443",
        })
      ).addresses.some((a) => a.host === "192.168.1.20"),
    ).toBe(true);
  });
  it("fails closed for a malformed strict-origin configuration and an unsupported internal policy", () => {
    const gatewayUrl = "https://public-gateway.example.com";
    expect(() =>
      qr("a".repeat(64), [gatewayUrl], "ios", { strictPinOrigins: ["bad"] }).encode({
        gatewayUrl,
        pairingCode: "fictional",
      }),
    ).toThrow("absolute HTTPS origin");
    expect(() =>
      qr("a".repeat(64), [gatewayUrl], "ios").encode({
        gatewayUrl,
        pairingCode: "fictional",
        trustMode: "unsupported" as never,
      }),
    ).toThrow();
  });
});

it("deduplicates an allowlisted host repeated by configuration and the local advertiser", async () => {
  const service = qr(
    "a".repeat(64),
    ["https://studio.local", "https://gateway.example.test"],
    "android",
    {
      hostNames: ["gateway.example.test"],
      advertisedLocalName: "studio.local",
      identities: [],
      listenPort: 443,
    },
  );
  const plan = await service.pairingAddresses({
    pairingCode: "fictional",
    requestHost: "gateway.example.test",
    requestPort: "443",
  });
  expect(plan.addresses.map((a) => a.gatewayUrl).sort()).toEqual([
    "https://gateway.example.test",
    "https://studio.local",
  ]);
});

it("keeps direct and Tailscale pairings unchanged beside relay key-pinned pairings on one gateway", () => {
  const relayOrigin = "https://relay-gateway.example.test";
  const tailscaleOrigin = "https://studio.tail-example.ts.net";
  const fingerprint = "a".repeat(64);
  const spkiFingerprint = "b".repeat(64);
  const service = qr(fingerprint, [relayOrigin, tailscaleOrigin], "ios", {
    strictPinOrigins: [relayOrigin],
    tlsSpkiFingerprint: spkiFingerprint,
  });
  const encode = (gatewayUrl: string) =>
    JSON.parse(service.encode({ gatewayUrl, pairingCode: "fictional" }));
  expect(encode(relayOrigin).tls).toEqual({ mode: "pinned-key-strict", spkiFingerprint });
  expect(encode(tailscaleOrigin).tls).toEqual({ mode: "system" });
  expect(encode("https://192.168.1.20:7600")).toMatchObject({ v: 3, fingerprint });
  const directOnly = qr(fingerprint, [tailscaleOrigin], "ios", {
    tlsSpkiFingerprint: spkiFingerprint,
  });
  expect(
    JSON.parse(directOnly.encode({ gatewayUrl: tailscaleOrigin, pairingCode: "fictional" })).tls,
  ).toEqual({ mode: "system" });
  expect(
    JSON.parse(
      directOnly.encode({ gatewayUrl: "https://192.168.1.20:7600", pairingCode: "fictional" }),
    ),
  ).toMatchObject({ v: 3, fingerprint });
});

it("keeps public SNI and direct key pins separate and refuses uninitialized public trust", () => {
  const publicOrigin = "https://public-gateway.example.com";
  const directOrigin = "https://studio.tail-example.ts.net";
  let publicKey: string | undefined = "c".repeat(64);
  const service = qr("a".repeat(64), [publicOrigin, directOrigin], "ios", {
    strictPinOrigins: [publicOrigin],
    tlsSpkiFingerprint: "b".repeat(64),
    strictPinSpkiFingerprint: () => publicKey,
  });
  const encode = (gatewayUrl: string) =>
    JSON.parse(
      service.encode({ gatewayUrl, pairingCode: "fictional", trustMode: "pinned-key-strict" }),
    );
  expect(encode(publicOrigin).tls).toEqual({
    mode: "pinned-key-strict",
    spkiFingerprint: publicKey,
  });
  expect(encode(directOrigin).tls).toEqual({
    mode: "pinned-key-strict",
    spkiFingerprint: "b".repeat(64),
  });
  publicKey = undefined;
  expect(() => encode(publicOrigin)).toThrow("not ready");
  expect(encode(directOrigin).tls.spkiFingerprint).toBe("b".repeat(64));
});

describe("the gateway's Omnesis address", () => {
  const relayOrigin = "https://g-fictional1.relay.example.test";
  const fingerprint = "a".repeat(64);
  const spki = "c".repeat(64);
  const lanOnly: NetworkIdentity[] = [
    { address: "192.168.1.20", label: "LAN (en0)", kind: "lan", offLan: false },
  ];
  const input = { pairingCode: "fictional", requestHost: "192.168.1.20", requestPort: "7600" };
  /** A service whose relay address is whatever `relay.current` holds at each request. */
  function connected(
    kind: DeviceKind,
    relay: { current: RelayPairingAddress | null },
    extra: Parameters<typeof qr>[3] = {},
    systemTrustOrigins: readonly string[] = [],
  ): PairingQrService {
    return qr(fingerprint, systemTrustOrigins, kind, {
      identities: lanOnly,
      listenPort: 7600,
      strictPinSpkiFingerprint: () => spki,
      relayAddress: async () => relay.current,
      ...extra,
    });
  }
  for (const kind of ["ios", "android"] as const) {
    it(`is offered to an ${kind} phone and recommended when nothing else reaches beyond home`, async () => {
      const plan = await connected(kind, {
        current: { origin: relayOrigin, ready: true },
      }).pairingAddresses(input);
      expect(plan.recommendedUrl).toBe(relayOrigin);
      expect(plan.awayFromHome).toBeNull();
      expect(plan.addresses[0]).toEqual({
        gatewayUrl: relayOrigin,
        host: "g-fictional1.relay.example.test",
        label: "Omnesis address",
        kind: "relay",
        usable: true,
        reach: "anywhere",
        systemTrust: false,
        summary: "Works from anywhere. Needs remote access to stay on.",
      });
      expect(plan.addresses.slice(1).map((a) => a.gatewayUrl)).toEqual([
        "https://192.168.1.20:7600",
      ]);
    });
  }

  it("stays behind a trusted Tailscale name and ahead of the local network", async () => {
    const plan = await connected(
      "ios",
      { current: { origin: relayOrigin, ready: true } },
      { identities: IDENTITIES, publiclyTrustedHosts: ["studio.tail-example.ts.net"] },
    ).pairingAddresses(input);
    const usable = plan.addresses.filter((a) => a.usable).map((a) => a.gatewayUrl);
    expect(usable).toEqual([
      "https://studio.tail-example.ts.net:7600",
      relayOrigin,
      "https://192.168.1.20:7600",
    ]);
    expect(plan.recommendedUrl).toBe("https://studio.tail-example.ts.net:7600");
  });

  it("stays behind a Tailscale address an Android phone pins", async () => {
    const plan = await connected(
      "android",
      { current: { origin: relayOrigin, ready: true } },
      { identities: IDENTITIES },
    ).pairingAddresses(input);
    expect(plan.addresses.filter((a) => a.usable).map((a) => a.gatewayUrl)).toEqual([
      "https://studio.tail-example.ts.net:7600",
      "https://100.101.102.103:7600",
      relayOrigin,
      "https://192.168.1.20:7600",
    ]);
  });

  it("follows the relay as it comes and goes while the gateway runs", async () => {
    const relay: { current: RelayPairingAddress | null } = { current: null };
    const service = connected("ios", relay);
    const urls = async () =>
      (await service.pairingAddresses(input)).addresses.map((a) => a.gatewayUrl);
    expect(await urls()).toEqual(["https://192.168.1.20:7600"]);
    relay.current = { origin: relayOrigin, ready: true };
    expect(await urls()).toEqual([relayOrigin, "https://192.168.1.20:7600"]);
    // Remote access turned off: the address is still the gateway's, but not offered.
    relay.current = { origin: relayOrigin, ready: false };
    const off = await service.pairingAddresses(input);
    expect(off.addresses.map((a) => a.gatewayUrl)).toEqual(["https://192.168.1.20:7600"]);
    expect(off.recommendedUrl).toBe("https://192.168.1.20:7600");
    expect(off.awayFromHome).not.toBeNull();
    relay.current = null;
    expect(await urls()).toEqual(["https://192.168.1.20:7600"]);
  });

  it("is not offered when the portal is open at it while remote access is not ready", async () => {
    const service = connected("android", { current: { origin: relayOrigin, ready: false } });
    const plan = await service.pairingAddresses({
      pairingCode: "fictional",
      requestHost: "g-fictional1.relay.example.test",
      requestPort: "",
    });
    expect(plan.addresses.map((a) => a.gatewayUrl)).toEqual(["https://192.168.1.20:7600"]);
  });

  it("replaces the address the portal is open at, rather than listing it twice", async () => {
    const service = connected("android", { current: { origin: relayOrigin, ready: true } });
    const plan = await service.pairingAddresses({
      pairingCode: "fictional",
      requestHost: "g-fictional1.relay.example.test",
      requestPort: "",
    });
    expect(plan.addresses.map((a) => [a.gatewayUrl, a.label])).toEqual([
      [relayOrigin, "Omnesis address"],
      ["https://192.168.1.20:7600", "Local network"],
    ]);
  });

  it("is left out when its status cannot be read", async () => {
    const service = connected(
      "ios",
      { current: null },
      {
        relayAddress: async () => {
          throw new Error("fictional failure");
        },
      },
    );
    expect((await service.pairingAddresses(input)).addresses.map((a) => a.gatewayUrl)).toEqual([
      "https://192.168.1.20:7600",
    ]);
  });

  it("is absent on a gateway that never connected to the relay", async () => {
    for (const service of [
      connected("ios", { current: null }),
      connected("ios", { current: null }, { relayAddress: undefined }),
    ]) {
      const plan = await service.pairingAddresses(input);
      expect(plan.addresses.map((a) => a.gatewayUrl)).toEqual(["https://192.168.1.20:7600"]);
      expect(plan.addresses.every((a) => !("kind" in a))).toBe(true);
      expect(await service.liveAddresses()).toEqual({ relay: null, serve: null });
    }
  });

  for (const kind of ["ios", "android"] as const) {
    it(`pins the gateway's public key in an ${kind} phone's QR code`, async () => {
      const service = connected(kind, { current: { origin: relayOrigin, ready: true } });
      const live = await service.liveAddresses();
      expect(
        JSON.parse(service.encode({ pairingCode: "fictional", gatewayUrl: relayOrigin }, live)),
      ).toEqual({
        v: 4,
        gatewayUrl: relayOrigin,
        pairingCode: "fictional",
        tls: { mode: "pinned-key-strict", spkiFingerprint: spki },
      });
      expect(() =>
        service.encode(
          { pairingCode: "fictional", gatewayUrl: relayOrigin, trustMode: "system" },
          live,
        ),
      ).toThrow("Relay pairing requires a verified gateway certificate pin");
      // Another address on the same gateway keeps its own trust.
      expect(
        JSON.parse(
          service.encode(
            { pairingCode: "fictional", gatewayUrl: "https://192.168.1.20:7600" },
            live,
          ),
        ),
      ).toMatchObject({ v: 3, fingerprint });
    });
  }

  it("refuses a QR code for it until its public key is known", async () => {
    const service = connected(
      "android",
      { current: { origin: relayOrigin, ready: true } },
      { strictPinSpkiFingerprint: () => undefined },
    );
    expect(() =>
      service.encode(
        { pairingCode: "fictional", gatewayUrl: relayOrigin },
        { relay: { origin: relayOrigin, ready: true }, serve: null },
      ),
    ).toThrow("Public gateway TLS identity is not ready for pairing");
  });

  it("refuses a QR code for it while remote access is off", async () => {
    const service = connected("android", { current: { origin: relayOrigin, ready: false } });
    expect(() =>
      service.encode(
        { pairingCode: "fictional", gatewayUrl: relayOrigin },
        { relay: { origin: relayOrigin, ready: false }, serve: null },
      ),
    ).toThrow("Turn on remote access, or pair with another address.");
  });

  it("treats an address that is not an origin as not the relay's, and refuses it as usual", async () => {
    const service = connected("android", { current: { origin: relayOrigin, ready: true } });
    expect(() =>
      service.encode(
        { pairingCode: "fictional", gatewayUrl: "not an address" },
        { relay: { origin: relayOrigin, ready: true }, serve: null },
      ),
    ).toThrow("This is not a valid gateway address.");
  });

  it("leaves an origin the operator allowlisted as it was while the relay is not ready", async () => {
    const relay = { current: { origin: relayOrigin, ready: false } };
    const service = connected("ios", relay, {}, [relayOrigin]);
    const plan = await service.pairingAddresses(input);
    expect(plan.addresses[0]).toMatchObject({
      gatewayUrl: relayOrigin,
      label: "Public address",
      systemTrust: true,
    });
    expect(plan.addresses[0]).not.toHaveProperty("kind");
    relay.current = { origin: relayOrigin, ready: true };
    expect((await service.pairingAddresses(input)).addresses[0]).toMatchObject({
      label: "Omnesis address",
      kind: "relay",
    });
  });
});

describe("the gateway's own tailnet device", () => {
  const fingerprint = "a".repeat(64);
  const tailnetOrigin = "https://omnesis.example-net.ts.net";
  const lanOnly: NetworkIdentity[] = [
    { address: "192.168.1.20", label: "LAN (en0)", kind: "lan", offLan: false },
  ];
  const input = { pairingCode: "fictional", requestHost: "192.168.1.20", requestPort: "7600" };
  const withTailnet = (address: TailnetAddress | null, kind: DeviceKind = "ios") =>
    qr(fingerprint, [], kind, {
      identities: lanOnly,
      listenPort: 7600,
      tailnetAddress: () => address,
    });
  const encoded = (service: PairingQrService, gatewayUrl: string) =>
    JSON.parse(service.encode({ pairingCode: "ABCDEF0123", gatewayUrl })) as Record<
      string,
      unknown
    >;

  it("is never offered on a gateway without the device", async () => {
    const service = qr(fingerprint, [], "android", { identities: lanOnly, listenPort: 7600 });
    const listed = (await service.pairingAddresses(input)).addresses.map((a) => a.gatewayUrl);
    expect(listed).not.toContain(tailnetOrigin);
    expect(encoded(service, "https://192.168.1.20:7600")).not.toHaveProperty("tailnet");
  });

  describe("with the device", () => {
    it("offers a trusted tailnet name first, under system trust, marked as on the tailnet", async () => {
      const service = withTailnet({ origin: `${tailnetOrigin}/`, trusted: true });
      const result = await service.pairingAddresses(input);
      expect(result.addresses[0]).toMatchObject({
        gatewayUrl: tailnetOrigin,
        label: "Tailscale (this gateway's own device)",
      });
      expect(encoded(service, tailnetOrigin)).toMatchObject({
        tls: { mode: "system" },
        tailnet: true,
      });
      // Another address on the same gateway is not marked.
      expect(encoded(service, "https://192.168.1.20:7600")).not.toHaveProperty("tailnet");
    });

    it("puts the tailnet address ahead of the relay's unless the owner chose the relay first", async () => {
      const relayOrigin = "https://g-fictional.relay.example.test";
      let relayFirst = false;
      const service = qr(fingerprint, [], "ios", {
        identities: lanOnly,
        listenPort: 7600,
        tailnetAddress: () => ({ origin: tailnetOrigin, trusted: true }),
        relayAddress: async () => ({ origin: relayOrigin, ready: true }),
        preferRelay: () => relayFirst,
      });
      const order = async () =>
        (await service.pairingAddresses(input)).addresses.map((a) => a.gatewayUrl);
      expect((await order()).slice(0, 2)).toEqual([tailnetOrigin, relayOrigin]);
      relayFirst = true;
      expect((await order()).slice(0, 2)).toEqual([relayOrigin, tailnetOrigin]);
      expect((await service.pairingAddresses(input)).recommendedUrl).toBe(relayOrigin);
    });

    it("moves the relay ahead of the tailnet address only, never ahead of the owner's public address", async () => {
      const relayOrigin = "https://g-fictional.relay.example.test";
      const publicOrigin = "https://omnesis.example.org";
      const service = (tailnet: TailnetAddress | null, preferRelay: boolean) =>
        qr(fingerprint, [], "ios", {
          identities: lanOnly,
          listenPort: 7600,
          publiclyTrustedHosts: ["omnesis.example.org"],
          tailnetAddress: () => tailnet,
          relayAddress: async () => ({ origin: relayOrigin, ready: true }),
          preferRelay: () => preferRelay,
        });
      const order = async (s: PairingQrService) =>
        (
          await s.pairingAddresses({
            ...input,
            requestHost: "omnesis.example.org",
            requestPort: "443",
          })
        ).addresses.map((a) => a.gatewayUrl);
      const tailnet = { origin: tailnetOrigin, trusted: true };
      const before = await order(service(tailnet, false));
      const after = await order(service(tailnet, true));
      expect(before.indexOf(relayOrigin)).toBeGreaterThan(before.indexOf(publicOrigin));
      expect(after.indexOf(relayOrigin)).toBe(after.indexOf(tailnetOrigin) - 1);
      // Every other address keeps its order, the owner's public address after the tailnet's.
      const withoutRelay = (list: string[]) => list.filter((url) => url !== relayOrigin);
      expect(withoutRelay(after)).toEqual(withoutRelay(before));
      // Without a relay address to offer, the choice changes nothing.
      const noRelay = qr(fingerprint, [], "ios", {
        identities: lanOnly,
        listenPort: 7600,
        tailnetAddress: () => tailnet,
        relayAddress: async () => null,
        preferRelay: () => true,
      });
      expect((await noRelay.pairingAddresses(input)).addresses[0]?.gatewayUrl).toBe(tailnetOrigin);
      // Without the tailnet address, the choice changes nothing.
      expect(await order(service(null, true))).toEqual(await order(service(null, false)));
    });

    it("pins the gateway's own certificate when the tailnet cannot certify its name, still marked", () => {
      const service = withTailnet({ origin: tailnetOrigin, trusted: false }, "android");
      const payload = encoded(service, tailnetOrigin);
      expect(payload).toMatchObject({ tailnet: true });
      expect(payload).not.toMatchObject({ tls: { mode: "system" } });
    });

    it("offers nothing when the device is not connected, or reports an address that is not an origin", async () => {
      for (const address of [null, { origin: "not an origin", trusted: true }]) {
        const service = withTailnet(address);
        const listed = (await service.pairingAddresses(input)).addresses.map((a) => a.label);
        expect(listed).not.toContain("Tailscale (this gateway's own device)");
        expect(encoded(service, "https://192.168.1.20:7600")).not.toHaveProperty("tailnet");
      }
    });
  });
});

describe("a gateway that listens on its own computer alone", () => {
  const listening = { listenPort: 7600, listenAddress: "127.0.0.1" };
  const input = { pairingCode: "ABCDEF0123", requestHost: "localhost", requestPort: "7600" };
  const fingerprint = "a".repeat(64);
  const local = "https://localhost:7600";
  const usable = (plan: PairingAddressPlan) =>
    plan.addresses.filter((a) => a.usable).map((a) => a.gatewayUrl);
  const extra = { ...listening, advertisedLocalName: "omnesis.local", hostNames: ["192.168.1.30"] };

  it.each(["ios", "android"] as const)(
    "gives %s no code: nothing answers at its home or Tailscale addresses, and Tailscale would not help",
    async (kind) => {
      const plan = await qr(fingerprint, [], kind, extra).pairingAddresses(input);
      expect(usable(plan)).toEqual([]);
      expect(plan.recommendedUrl).toBeNull();
      expect(plan.awayFromHome).toBeNull();
      const hosts = plan.addresses.map((a) => a.host);
      expect(hosts).toEqual(
        expect.arrayContaining(["192.168.1.20", "192.168.1.30", "omnesis.local"]),
      );
      for (const address of plan.addresses) {
        expect(address).toMatchObject({ reason: expect.stringContaining("OMNESIS_BIND") });
      }
    },
  );

  it.each(["cli", "collector", "integration", "portal", "agent"] as const)(
    "offers a %s the gateway's own computer, the one place it can be used",
    async (kind) => {
      const plan = await qr(fingerprint, [], kind, extra).pairingAddresses({
        ...input,
        ...(kind === "agent" ? { agentOrigins: new Set([local]) } : {}),
      });
      expect(usable(plan)).toEqual([local]);
      expect(plan.recommendedUrl).toBe(local);
    },
  );

  it("offers the address its reverse proxy serves, and nothing beside it to a phone", async () => {
    const proxied = "https://omnesis.example.com";
    const plan = await qr(fingerprint, [proxied], "android", extra).pairingAddresses(input);
    expect(usable(plan)).toEqual([proxied]);
  });

  it("offers what Tailscale forwards from that computer", async () => {
    const serve = "https://studio.tail-example.ts.net";
    const plan = await qr(fingerprint, [], "ios", {
      ...extra,
      serveOrigin: async () => serve,
    }).pairingAddresses(input);
    expect(usable(plan)).toEqual([serve]);
  });

  it("offers an undeclared proxy's address its owner has open, but not a claimed home address", async () => {
    const at = async (requestHost: string, requestPort: string) =>
      usable(
        await qr(fingerprint, [], "android", extra).pairingAddresses({
          ...input,
          requestHost,
          requestPort,
        }),
      );
    expect(await at("proxy.example.com", "443")).toEqual(["https://proxy.example.com"]);
    expect(await at("192.168.1.20", "7600")).toEqual([]);
  });

  it("listening on one home address, a phone is offered that one and its .local name", async () => {
    const plan = await qr(fingerprint, [], "android", {
      ...extra,
      listenAddress: "192.168.1.20",
    }).pairingAddresses(input);
    expect(usable(plan)).toEqual(["https://192.168.1.20:7600", "https://omnesis.local:7600"]);
    const agent = await qr(fingerprint, [], "agent", {
      ...extra,
      listenAddress: "192.168.1.20",
    }).pairingAddresses(input);
    expect(usable(agent)).not.toContain(local);
  });
});

describe("the address Tailscale publishes from the gateway's computer", () => {
  const name = "studio.tail-example.ts.net";
  const serve = `https://${name}:8443`;
  const own = `https://${name}:7600`;
  const input = { pairingCode: "ABCDEF0123", requestHost: "localhost", requestPort: "7600" };
  const fingerprint = "ab12cd34".repeat(8);
  const service = (
    kind: DeviceKind,
    extra: Parameters<typeof qr>[3] = {},
    declared: readonly string[] = [],
  ) =>
    qr(fingerprint, declared, kind, {
      listenPort: 7600,
      serveOrigin: async () => serve,
      ...extra,
    });

  it("is an iPhone's recommended address, with the home network's kept beside it", async () => {
    const plan = await service("ios").pairingAddresses(input);
    expect(plan.recommendedUrl).toBe(serve);
    expect(plan.addresses[0]).toMatchObject({
      label: "Tailscale name",
      usable: true,
      reach: "tailnet",
      systemTrust: true,
      summary: expect.stringContaining("as long as Tailscale is connected on the phone"),
    });
    expect(plan.addresses.find((a) => a.host === "192.168.1.20")).toMatchObject({ usable: true });
    // Nothing is left to fix, so nothing asks for a certificate.
    expect(plan.awayFromHome).toBeNull();
    expect(JSON.stringify(plan)).not.toMatch(/certificate for it|Give the gateway/u);
  });

  it("is never also listed as refused at the gateway's own port", async () => {
    for (const requestHost of ["localhost", name, "192.168.1.20"]) {
      const { addresses } = await service("ios").pairingAddresses({ ...input, requestHost });
      expect(addresses.filter((a) => a.host === name).map((a) => a.gatewayUrl)).toEqual([serve]);
      expect(new Set(addresses.map((a) => a.host)).size).toBe(addresses.length);
    }
  });

  it("is where an iPhone is sent from the Tailscale IP, port included", async () => {
    const { addresses } = await service("ios").pairingAddresses(input);
    expect(addresses.find((a) => a.host === "100.101.102.103")).toMatchObject({
      usable: false,
      reason: expect.stringContaining(`Use its Tailscale name, ${name}:8443, which`),
    });
  });

  it.each(["android", "collector", "agent", "cli"] as const)("leads for %s too", async (kind) => {
    const plan = await service(kind).pairingAddresses(input);
    expect(plan.recommendedUrl).toBe(serve);
  });

  it.each(["ios", "android"] as const)(
    "makes a %s QR code that carries system trust, not the gateway's own certificate",
    async (kind) => {
      const pairing = service(kind);
      const encoded = pairing.encode(
        { pairingCode: "ABCDEF0123", gatewayUrl: serve, trustMode: "auto" },
        await pairing.liveAddresses(),
      );
      expect(JSON.parse(encoded)).toEqual({
        v: 4,
        gatewayUrl: serve,
        pairingCode: "ABCDEF0123",
        tls: { mode: "system" },
        tailnet: true,
      });
    },
  );

  it("vouches for its own port alone: the gateway's port keeps its own certificate", async () => {
    const iphone = service("ios");
    const live = await iphone.liveAddresses();
    expect(() => iphone.encode({ pairingCode: "ABCDEF0123", gatewayUrl: own }, live)).toThrow(
      `Use ${name}:8443 instead`,
    );
    expect(
      JSON.parse(service("android").encode({ pairingCode: "ABCDEF0123", gatewayUrl: own }, live)),
    ).toMatchObject({ v: 3, fingerprint });
  });

  it("gone or unreadable, every address and its true warning are as they were", async () => {
    const without = await qr(fingerprint, [], "ios", { listenPort: 7600 }).pairingAddresses(input);
    expect(without.awayFromHome).toEqual({ onTailnet: true, tailscaleName: name });
    expect(without.addresses.find((a) => a.host === name)).toMatchObject({
      usable: false,
      reason: expect.stringContaining("only once the gateway has a Tailscale certificate"),
    });
    for (const serveOrigin of [
      async () => null,
      async () => "not an address",
      async () => {
        throw new Error("tailscale failed");
      },
    ]) {
      expect(await service("ios", { serveOrigin }).pairingAddresses(input)).toEqual(without);
    }
  });

  it("a request naming a Tailscale host gains it no trust", async () => {
    const plan = await service("ios", { serveOrigin: async () => null }).pairingAddresses({
      ...input,
      requestHost: "claimed.tail-example.ts.net",
      requestPort: "443",
    });
    expect(plan.addresses.find((a) => a.host.startsWith("claimed"))).toMatchObject({
      usable: false,
    });
  });

  it("is listed once when the owner also declared it", async () => {
    const { addresses } = await service("ios", {}, [serve]).pairingAddresses(input);
    expect(addresses.filter((a) => a.gatewayUrl === serve)).toHaveLength(1);
  });

  it("stands beside a gateway behind a Docker bridge, whose own network is refused", async () => {
    const plan = await service("ios", {
      inContainer: true,
      hostNames: ["192.168.1.20"],
      identities: [{ address: "172.18.0.2", label: "LAN", kind: "lan", offLan: false }],
    }).pairingAddresses(input);
    expect(plan.recommendedUrl).toBe(serve);
    expect(plan.addresses.find((a) => a.host === "172.18.0.2")?.usable).toBe(false);
  });

  it("names a refused host once when the page is open at another of its ports", async () => {
    const { addresses } = await service("ios", {
      serveOrigin: async () => null,
    }).pairingAddresses({ ...input, requestHost: "100.101.102.103", requestPort: "8443" });
    const listed = addresses.filter((a) => a.host === "100.101.102.103");
    expect(listed).toHaveLength(1);
    expect(listed[0]?.usable).toBe(false);
  });

  describe("for a browser extension", () => {
    const declared = "https://omnesis.example.com";
    const relay = { origin: "https://gw-fictional.relay.example.net", ready: true };
    const refusing = { ownRefused: true };

    it("the code's verdict and its address list agree on the address", async () => {
      for (const requestHost of ["localhost", name, "192.168.1.20"]) {
        const pairing = service("browser", { relayAddress: async () => relay });
        const request = { ...input, requestHost };
        const plan = await pairing.pairingAddresses({ ...request, browser: refusing });
        const [best] = await pairing.browserTrustedOrigins(request, refusing);
        expect(plan.recommendedUrl).toBe(best?.origin);
      }
    });

    it("is offered the Omnesis address, which an address already in use still precedes", async () => {
      const pairing = service("browser", { relayAddress: async () => relay });
      expect(await pairing.browserTrustedOrigins(input, refusing)).toContainEqual({
        origin: relay.origin,
        reach: "anywhere",
      });
      const atRelay = { requestHost: new URL(relay.origin).hostname, requestPort: "443" };
      expect((await pairing.browserTrustedOrigins(atRelay, refusing))[0]?.origin).toBe(
        relay.origin,
      );
    });

    it("is sent first to the trusted address its owner has open", async () => {
      const pairing = service("browser", {}, [declared]);
      const atServe = { requestHost: name, requestPort: "8443" };
      const atDeclared = { requestHost: new URL(declared).hostname, requestPort: "443" };
      expect((await pairing.browserTrustedOrigins(atServe, refusing))[0]?.origin).toBe(serve);
      expect((await pairing.browserTrustedOrigins(atDeclared, refusing))[0]?.origin).toBe(declared);
    });

    it("says a Tailscale address opens anywhere only while Funnel publishes it", async () => {
      const at = async (internet: boolean) =>
        (
          await service("browser", { serveOnInternet: internet }).browserTrustedOrigins(
            input,
            refusing,
          )
        ).find(({ origin }) => origin === serve)?.reach;
      expect(await at(true)).toBe("anywhere");
      expect(await at(false)).toBe("tailnet");
    });

    it("is told why each other address fails: the container's own, or the certificate", async () => {
      const { addresses } = await service("browser", {
        inContainer: true,
        hostNames: ["192.168.1.20"],
        identities: [{ address: "172.18.0.2", label: "LAN", kind: "lan", offLan: false }],
      }).pairingAddresses({ ...input, browser: refusing });
      const reasonAt = (host: string) => {
        const found = addresses.find((a) => a.host === host);
        return found && !found.usable ? found.reason : undefined;
      };
      expect(reasonAt("172.18.0.2")).toMatch(/container/iu);
      expect(reasonAt("192.168.1.20")).toMatch(/certificate/iu);
    });

    it("is not sent to a declared address that presents the gateway's own certificate", async () => {
      const pairing = service("browser", { serveOrigin: async () => null }, [declared]);
      expect(await pairing.browserTrustedOrigins(input, refusing)).toEqual([
        { origin: declared, reach: "anywhere" },
      ]);
      const met = { ownRefused: true, misdeclared: new Set([declared]) };
      expect(await pairing.browserTrustedOrigins(input, met)).toEqual([]);
    });
  });
});

describe("Tailscale's address opened to the Internet through Funnel", () => {
  const name = "studio.tail-example.ts.net";
  const serve = `https://${name}`;
  const own = `https://${name}:7600`;
  const input = { pairingCode: "ABCDEF0123", requestHost: "localhost", requestPort: "7600" };
  const service = (kind: DeviceKind, serveOnInternet = true, declared: string[] = [own]) =>
    qr("ab12cd34".repeat(8), declared, kind, {
      listenPort: 7600,
      serveOrigin: async () => serve,
      serveOnInternet,
    });

  it.each([
    ["ios", "phone"],
    ["android", "phone"],
    ["cli", "device"],
  ] as const)("works for %s from anywhere, without Tailscale", async (kind, noun) => {
    const plan = await service(kind).pairingAddresses(input);
    expect(plan.recommendedUrl).toBe(serve);
    expect(plan.addresses[0]).toMatchObject({
      gatewayUrl: serve,
      reach: "anywhere",
      summary: `Works from anywhere, with or without Tailscale on the ${noun}.`,
    });
  });

  it("stands in for the same name at the gateway's own port, even one declared public", async () => {
    const { addresses } = await service("ios").pairingAddresses(input);
    expect(addresses.filter((a) => a.host === name).map((a) => a.gatewayUrl)).toEqual([serve]);
  });

  it("is not taken for public while only the tailnet reaches it", async () => {
    const { addresses } = await service("ios", false, []).pairingAddresses(input);
    expect(addresses.find((a) => a.gatewayUrl === serve)).toMatchObject({ reach: "tailnet" });
  });

  it("sends an iPhone there from the Tailscale IP without asking for Tailscale", async () => {
    const { addresses } = await service("ios").pairingAddresses(input);
    expect(addresses.find((a) => a.host === "100.101.102.103")).toMatchObject({
      usable: false,
      reason: expect.stringMatching(/Use its Tailscale name, .*, which works from anywhere\.$/u),
    });
  });

  it("marks a QR code as on the tailnet only while the tailnet alone reaches it", async () => {
    for (const internet of [true, false]) {
      const pairing = service("ios", internet);
      const encoded = JSON.parse(
        pairing.encode(
          { pairingCode: "ABCDEF0123", gatewayUrl: serve, trustMode: "auto" },
          await pairing.liveAddresses(),
        ),
      );
      expect(encoded.tailnet).toBe(internet ? undefined : true);
      expect(encoded.tls).toEqual({ mode: "system" });
    }
  });
});

describe("a code a command redeems", () => {
  const COMMANDS = ["cli", "collector", "integration", "agent"] as const;
  const fingerprint = "AB12CD34".repeat(8);
  const spki = "0f".repeat(32);
  const lan = "https://192.168.1.20:7600";
  const local = "https://studio-northstar.local:7600";
  const loopback = "https://localhost:7600";
  const domain = "https://omnesis.example.com";
  const input = { pairingCode: "ABCDEF0123", requestHost: "192.168.1.20", requestPort: "7600" };
  const OWN = { servedByGateway: true, direct: true, publiclyTrusted: false };
  const TRUSTED = { servedByGateway: false, direct: false, publiclyTrusted: true };
  const PIN = {
    fingerprint: `sha256:${fingerprint.toLowerCase()}`,
    publicKey: `sha256//${Buffer.from(spki, "hex").toString("base64")}`,
  };
  const service = (
    kind: DeviceKind,
    met: Record<string, ServedResource>,
    declared: string[] = [],
    extra: Parameters<typeof qr>[3] = {},
  ) =>
    qr(fingerprint, declared, kind, {
      listenPort: 7600,
      identities: IDENTITIES.slice(0, 2),
      advertisedLocalName: "studio-northstar.local",
      tlsSpkiFingerprint: spki,
      met,
      ...extra,
    });

  it.each(COMMANDS)(
    "%s is told what to trust where the gateway's own certificate names the address",
    async (kind) => {
      const { addresses } = await service(kind, {
        [lan]: { ...OWN, namesAddress: true },
        [local]: { ...OWN, namesAddress: true },
      }).pairingAddresses(input);
      for (const url of [lan, local]) {
        const option = addresses.find((a) => a.gatewayUrl === url);
        expect(option).toMatchObject({ usable: true, certificatePin: PIN });
      }
    },
  );

  it.each(COMMANDS)(
    "%s is refused the addresses the certificate does not name, the others leading",
    async (kind) => {
      const plan = await service(kind, {
        [lan]: { ...OWN, namesAddress: false },
        [local]: { ...OWN, namesAddress: true },
      }).pairingAddresses(input);
      expect(plan.recommendedUrl).toBe(local);
      expect(plan.addresses.find((a) => a.gatewayUrl === lan)).toEqual({
        gatewayUrl: lan,
        host: "192.168.1.20",
        label: "Local network",
        usable: false,
        reason:
          "The gateway's certificate doesn't name 192.168.1.20, so Omnesis programs refuse to connect there.",
      });
      const usable = plan.addresses.map((a) => a.usable);
      expect(usable).toEqual([...usable].sort((a, b) => Number(b) - Number(a)));
    },
  );

  it("with no address the certificate names recommends none", async () => {
    const plan = await service("cli", {
      [lan]: { ...OWN, namesAddress: false },
      [local]: { ...OWN, namesAddress: false },
    }).pairingAddresses(input);
    expect(plan.recommendedUrl).toBeNull();
    expect(plan.addresses.every((a) => !a.usable)).toBe(true);
  });

  it("needs nothing where a public authority vouches for the address", async () => {
    const plan = await service("cli", { [domain]: { ...TRUSTED, namesAddress: true } }, [
      domain,
    ]).pairingAddresses(input);
    expect(plan.recommendedUrl).toBe(domain);
    expect(plan.addresses[0]).not.toHaveProperty("certificatePin");
  });

  it("is judged by what the gateway knows where nothing answered it", async () => {
    const { addresses } = await service("cli", {}, [domain]).pairingAddresses(input);
    expect(addresses.find((a) => a.gatewayUrl === domain)).not.toHaveProperty("certificatePin");
    expect(addresses.find((a) => a.gatewayUrl === lan)).toMatchObject({
      usable: true,
      certificatePin: PIN,
    });
  });

  it("is given no pin the gateway does not know, and no key hash that is not one", async () => {
    const met = { [lan]: { ...OWN, namesAddress: true } };
    const pinAt = async (pairing: PairingQrService) => {
      const { addresses } = await pairing.pairingAddresses(input);
      const option = addresses.find((a) => a.gatewayUrl === lan);
      return option?.certificatePin;
    };
    expect(await pinAt(qr(undefined, [], "cli", { listenPort: 7600, met }))).toBeUndefined();
    for (const tlsSpkiFingerprint of [undefined, "not a hash", () => "zz"])
      expect(await pinAt(service("cli", met, [], { tlsSpkiFingerprint }))).toEqual({
        fingerprint: PIN.fingerprint,
      });
    expect(await pinAt(service("cli", met, [], { tlsSpkiFingerprint: () => spki }))).toEqual(PIN);
  });

  it("a phone and a browser are told of no pin, whatever the certificate names", async () => {
    for (const kind of ["ios", "android", "browser", "portal"] as const) {
      const { addresses } = await service(kind, {
        [lan]: { ...OWN, namesAddress: false },
      }).pairingAddresses(input);
      expect(addresses.find((a) => a.gatewayUrl === lan)?.usable, kind).toBe(true);
      expect(JSON.stringify(addresses)).not.toContain("certificatePin");
    }
  });

  it.each([...COMMANDS, "portal"] as const)(
    "%s is offered the Omnesis address while it is ready",
    async (kind) => {
      const relay = { origin: "https://gw-fictional.relay.example.net", ready: true };
      const at = async (ready: boolean) =>
        (
          await service(kind, {}, [], {
            relayAddress: async () => ({ ...relay, ready }),
          }).pairingAddresses(input)
        ).addresses.find((a) => a.gatewayUrl === relay.origin);
      expect(await at(true)).toMatchObject({ kind: "relay", usable: true, reach: "anywhere" });
      expect(await at(false)).toBeUndefined();
    },
  );

  describe("for an agent, which signs in to MCP where it pairs", () => {
    const named = { ...OWN, namesAddress: true };
    const met = { [lan]: named, [local]: named, [loopback]: named };
    const agent = (agentOrigins?: string[], over = met, declared: string[] = []) =>
      service("agent", over, declared).pairingAddresses({
        ...input,
        ...(agentOrigins ? { agentOrigins: new Set(agentOrigins) } : {}),
      });

    it("refuses home addresses until agents there may sign in, leaving this computer's", async () => {
      const plan = await agent([loopback]);
      expect(plan.recommendedUrl).toBe(loopback);
      expect(plan.addresses[0]).toMatchObject({
        label: "This computer",
        reach: "this-computer",
        summary: "Works only on the computer this gateway runs on.",
        certificatePin: PIN,
      });
      for (const url of [lan, local]) {
        expect(plan.addresses.find((a) => a.gatewayUrl === url)).toMatchObject({
          usable: false,
          reason:
            "Agents on your home network can't sign in yet. Allow them in Settings, Connectivity, MCP server.",
        });
      }
    });

    it("offers home addresses once they may, ahead of this computer's", async () => {
      const usable = (await agent([lan, local, loopback])).addresses
        .filter((a) => a.usable)
        .map((a) => a.gatewayUrl);
      expect(usable).toHaveLength(3);
      expect(usable.at(-1)).toBe(loopback);
    });

    it("refuses an address away from home that MCP does not answer at", async () => {
      const plan = await agent([loopback], met, [domain]);
      expect(plan.addresses.find((a) => a.gatewayUrl === domain)).toMatchObject({
        usable: false,
        reason: "Agents can't sign in to this gateway at this address.",
      });
    });

    it("refuses the Omnesis address while MCP is not served there, and still says which it is", async () => {
      const origin = "https://gw-fictional.relay.example.net";
      const { addresses } = await service("agent", met, [], {
        relayAddress: async () => ({ origin, ready: true }),
      }).pairingAddresses({ ...input, agentOrigins: new Set([loopback]) });
      expect(addresses.find((a) => a.gatewayUrl === origin)).toMatchObject({
        kind: "relay",
        usable: false,
        reason: "Agents can't sign in to this gateway at this address.",
      });
    });

    it("refuses this computer's address when the certificate does not name it", async () => {
      const plan = await agent(undefined, { ...met, [loopback]: { ...OWN, namesAddress: false } });
      expect(plan.addresses.find((a) => a.gatewayUrl === loopback)).toMatchObject({
        usable: false,
        reason: expect.stringContaining("doesn't name localhost"),
      });
    });

    it("no other device is offered this computer's address, and MCP limits none of them", async () => {
      for (const kind of ["cli", "collector", "integration"] as const) {
        const { addresses } = await service(kind, met).pairingAddresses({
          ...input,
          agentOrigins: new Set(),
        });
        expect(addresses.some((a) => a.gatewayUrl === loopback)).toBe(false);
        expect(addresses.find((a) => a.gatewayUrl === lan)?.usable).toBe(true);
      }
    });

    it("a gateway in a container, whose loopback is not the computer's, does not offer it", async () => {
      const { addresses } = await service("agent", met, [], {
        inContainer: true,
        hostNames: ["192.168.1.20"],
        identities: [{ address: "172.18.0.2", label: "LAN", kind: "lan", offLan: false }],
      }).pairingAddresses(input);
      expect(addresses.some((a) => a.gatewayUrl === loopback)).toBe(false);
    });
  });
});
