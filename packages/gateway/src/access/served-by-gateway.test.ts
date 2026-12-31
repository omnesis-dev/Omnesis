// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter } from "node:events";
import { connect, createServer, type Server, type TLSSocket } from "node:tls";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { generateSelfSigned } from "../tls.js";
import {
  createServedByGatewayCheck,
  probeServedCertificate,
  type PresentedCertificate,
} from "./served-by-gateway.js";
import type { AddressInfo } from "node:net";

vi.mock("node:tls", async (original) => {
  const real = await original<typeof import("node:tls")>();
  return { ...real, connect: vi.fn(real.connect) };
});

const NAMES = "DNS:gateway.example.org, IP Address:192.0.2.7";

/** A connection that ends the way a test says, so no name is looked up. */
function fakeSocket(raw: Buffer | undefined, authorized: boolean, subjectaltname = NAMES) {
  const destroy = vi.fn();
  const setTimeout = vi.fn();
  const socket = Object.assign(new EventEmitter(), {
    destroy,
    setTimeout,
    authorized,
    getPeerCertificate: () => ({ raw, subject: {}, subjectaltname }),
  });
  vi.mocked(connect).mockReturnValueOnce(socket as unknown as TLSSocket);
  return { socket, destroy, setTimeout };
}

describe("probeServedCertificate", () => {
  let server: Server;
  let port: number;
  let fingerprint: string;

  beforeAll(async () => {
    const material = await generateSelfSigned();
    fingerprint = material.fingerprintSha256;
    server = createServer({ cert: material.cert, key: material.key }, (socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  test("fingerprints the certificate a TLS client meets, trusted or not", async () => {
    // A self-signed certificate is seen and fingerprinted, and is not public.
    expect(await probeServedCertificate(new URL(`https://127.0.0.1:${port}/mcp`))).toEqual({
      fingerprint,
      publiclyTrusted: false,
      namesAddress: true,
    });
  });

  test("answers null when nothing answers", async () => {
    const closed = createServer({});
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const unusedPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    expect(await probeServedCertificate(new URL(`https://127.0.0.1:${unusedPort}/mcp`))).toBeNull();
  });
});

describe("how probeServedCertificate connects", () => {
  test("a name is dialled on 443 with that name, judged against the public authorities", async () => {
    const { socket, destroy } = fakeSocket(Buffer.from("certificate"), true);
    const answer = probeServedCertificate(new URL("https://gateway.example.org/mcp"));
    expect(connect).toHaveBeenLastCalledWith(
      expect.objectContaining({
        host: "gateway.example.org",
        port: 443,
        servername: "gateway.example.org",
        rejectUnauthorized: false,
        ca: expect.any(Array),
      }),
    );
    socket.emit("secureConnect");
    expect(await answer).toEqual({
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/u),
      publiclyTrusted: true,
      namesAddress: true,
    });
    expect(destroy).toHaveBeenCalledOnce();
  });

  test.each([
    ["https://gateway.example.org:7600/mcp", true],
    ["https://localhost:7600/mcp", false],
    ["https://192.0.2.7:7600/mcp", true],
    ["https://192.0.2.8:7600/mcp", false],
  ])("%s: whether the certificate names it, whoever vouches for it", async (url, named) => {
    for (const trusted of [true, false]) {
      const { socket } = fakeSocket(Buffer.from("certificate"), trusted);
      const answer = probeServedCertificate(new URL(url));
      socket.emit("secureConnect");
      expect(await answer).toMatchObject({ publiclyTrusted: trusted, namesAddress: named });
    }
  });

  test("an IP address is dialled without brackets and without a server name", async () => {
    const { socket } = fakeSocket(Buffer.from("certificate"), false);
    const answer = probeServedCertificate(new URL("https://[2001:db8::7]:8443/mcp"));
    const [options] = vi.mocked(connect).mock.lastCall as unknown as [object];
    expect(options).toMatchObject({ host: "2001:db8::7", port: 8443 });
    expect(options).not.toHaveProperty("servername");
    socket.emit("secureConnect");
    expect(await answer).toMatchObject({ publiclyTrusted: false });
  });

  test("a connection that never completes is given up on after two seconds", async () => {
    const { destroy, setTimeout } = fakeSocket(undefined, false);
    const answer = probeServedCertificate(new URL("https://gateway.example.org/mcp"));
    const [ms, giveUp] = setTimeout.mock.lastCall as [number, () => void];
    expect(ms).toBe(2_000);
    giveUp();
    expect(await answer).toBeNull();
    expect(destroy).toHaveBeenCalledOnce();
  });

  test("a connection that shows no certificate answers null", async () => {
    const { socket } = fakeSocket(undefined, false);
    const answer = probeServedCertificate(new URL("https://gateway.example.org/mcp"));
    socket.emit("secureConnect");
    expect(await answer).toBeNull();
  });
});

describe("createServedByGatewayCheck", () => {
  const OWN = "ab".repeat(32);
  const DIRECT = "https://gateway.example.org:7600/mcp";
  const PROXIED = "https://gateway.example.org/mcp";
  const UNREACHABLE = "https://offline.example.org/mcp";
  const SELF_SIGNED: PresentedCertificate = {
    fingerprint: OWN,
    publiclyTrusted: false,
    namesAddress: false,
  };

  test("counts a resource as the gateway's only when it presents the gateway's certificate", async () => {
    const check = createServedByGatewayCheck({
      fingerprint: () => OWN.toUpperCase(),
      probe: async (resource) =>
        (
          ({
            [DIRECT]: { fingerprint: OWN, publiclyTrusted: false, namesAddress: false },
            [PROXIED]: { fingerprint: "cd".repeat(32), publiclyTrusted: true, namesAddress: true },
          }) as Record<string, PresentedCertificate>
        )[resource.toString()] ?? null,
    });
    expect(Object.fromEntries(await check([DIRECT, PROXIED, UNREACHABLE]))).toEqual({
      [DIRECT]: {
        servedByGateway: true,
        direct: true,
        publiclyTrusted: false,
        namesAddress: false,
      },
      [PROXIED]: {
        servedByGateway: false,
        direct: false,
        publiclyTrusted: true,
        namesAddress: true,
      },
      [UNREACHABLE]: { servedByGateway: false, direct: false, publiclyTrusted: false },
    });
  });

  test("a proxy serving the gateway's own certificate on another port is not direct", async () => {
    // A tailnet funnel on 443 in front of a gateway that serves its
    // Tailscale certificate presents that same certificate: a client there can
    // still check the fingerprint, but the gateway is not what it dialled.
    const FUNNEL = "https://gateway.example.org/mcp";
    const check = createServedByGatewayCheck({
      fingerprint: () => OWN,
      listenPort: 7600,
      probe: async () => SELF_SIGNED,
    });
    expect(Object.fromEntries(await check([DIRECT, FUNNEL]))).toEqual({
      [DIRECT]: {
        servedByGateway: true,
        direct: true,
        publiclyTrusted: false,
        namesAddress: false,
      },
      [FUNNEL]: {
        servedByGateway: true,
        direct: false,
        publiclyTrusted: false,
        namesAddress: false,
      },
    });
  });

  test("a gateway listening on 443 is direct at an address with no port", async () => {
    const check = createServedByGatewayCheck({
      fingerprint: () => OWN,
      listenPort: 443,
      probe: async () => SELF_SIGNED,
    });
    expect((await check([PROXIED])).get(PROXIED)).toEqual({
      servedByGateway: true,
      direct: true,
      publiclyTrusted: false,
      namesAddress: false,
    });
  });

  test("reuses an answer briefly and probes again after the certificate changes or time passes", async () => {
    let own = OWN;
    let clock = 0;
    const probe = vi.fn(async () => SELF_SIGNED);
    const check = createServedByGatewayCheck({ fingerprint: () => own, probe, now: () => clock });

    expect((await check([DIRECT])).get(DIRECT)?.servedByGateway).toBe(true);
    expect((await check([DIRECT])).get(DIRECT)?.servedByGateway).toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);

    own = "ef".repeat(32);
    expect((await check([DIRECT])).get(DIRECT)?.servedByGateway).toBe(false);
    expect(probe).toHaveBeenCalledTimes(2);

    clock = 61_000;
    await check([DIRECT]);
    expect(probe).toHaveBeenCalledTimes(3);
  });

  test("asks again next time when an address did not answer", async () => {
    // A Tailscale name whose certificate is still being issued may not answer
    // yet; a remembered miss would keep it untrusted after it comes up.
    let presented: PresentedCertificate | null = null;
    const probe = vi.fn(async () => presented);
    const check = createServedByGatewayCheck({ fingerprint: () => OWN, probe, now: () => 0 });

    expect((await check([DIRECT])).get(DIRECT)?.publiclyTrusted).toBe(false);
    presented = { fingerprint: "cd".repeat(32), publiclyTrusted: true, namesAddress: true };
    expect((await check([DIRECT])).get(DIRECT)?.publiclyTrusted).toBe(true);
    expect(probe).toHaveBeenCalledTimes(2);
    // A real answer is remembered as before.
    await check([DIRECT]);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  test("treats every resource as proxied when the gateway has no certificate to compare", async () => {
    const probe = vi.fn(async () => SELF_SIGNED);
    const check = createServedByGatewayCheck({ fingerprint: () => undefined, probe });
    expect((await check([DIRECT])).get(DIRECT)).toEqual({
      servedByGateway: false,
      direct: false,
      publiclyTrusted: false,
    });
    expect(probe).not.toHaveBeenCalled();
  });

  test("a probe that fails is an address that did not answer, asked again next time", async () => {
    const probe = vi
      .fn<(resource: URL) => Promise<PresentedCertificate | null>>()
      .mockRejectedValueOnce(new Error("socket failure"))
      .mockResolvedValue({ fingerprint: OWN, publiclyTrusted: true, namesAddress: true });
    const check = createServedByGatewayCheck({ fingerprint: () => OWN, probe });
    expect((await check([DIRECT])).get(DIRECT)).toEqual({
      servedByGateway: false,
      direct: false,
      publiclyTrusted: false,
    });
    expect((await check([DIRECT])).get(DIRECT)).toMatchObject({
      servedByGateway: true,
      publiclyTrusted: true,
    });
  });

  test("the port an address leaves out is the one its scheme implies", async () => {
    const probe = async () => ({ fingerprint: OWN, publiclyTrusted: false, namesAddress: true });
    const on = async (listenPort: number, resource: string) =>
      (
        await createServedByGatewayCheck({ fingerprint: () => OWN, listenPort, probe })([resource])
      ).get(resource)!.direct;
    expect(await on(80, "http://localhost/mcp")).toBe(true);
    expect(await on(443, "http://localhost/mcp")).toBe(false);
    expect(await on(443, "https://gateway.example.org/mcp")).toBe(true);
  });

  test("connects to the address itself unless it is given another way to look", async () => {
    const { socket } = fakeSocket(undefined, false);
    const answer = createServedByGatewayCheck({ fingerprint: () => OWN })([PROXIED]);
    socket.emit("error", new Error("refused"));
    expect((await answer).get(PROXIED)).toEqual({
      servedByGateway: false,
      direct: false,
      publiclyTrusted: false,
    });
    expect(connect).toHaveBeenLastCalledWith(
      expect.objectContaining({ host: "gateway.example.org" }),
    );
  });
});
