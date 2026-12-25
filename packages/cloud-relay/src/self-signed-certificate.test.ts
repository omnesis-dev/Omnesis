// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { generateKeyPairSync, X509Certificate, type KeyObject } from "node:crypto";
import { connect, createServer } from "node:tls";
import { describe, expect, it } from "vitest";
import { issueSelfSignedCertificate } from "./self-signed-certificate.js";
import type { AddressInfo } from "node:net";

const keys: Array<[string, () => KeyObject]> = [
  ["RSA", () => generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey],
  ["P-256", () => generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey],
];

describe.each(keys)("a self-signed certificate over an %s key", (_name, generate) => {
  const key = generate();
  const pem = issueSelfSignedCertificate({
    key,
    commonName: "Example Gateway",
    dnsNames: ["localhost", "gateway.example.com"],
    ipAddresses: ["127.0.0.1", "::1"],
    days: 7,
    now: new Date("2026-01-01T00:00:00Z"),
  });
  const certificate = new X509Certificate(pem);

  it("names its hosts, belongs to the key and verifies itself", () => {
    expect(certificate.subject).toBe("CN=Example Gateway");
    expect(certificate.issuer).toBe(certificate.subject);
    expect(certificate.ca).toBe(false);
    expect(certificate.checkHost("gateway.example.com")).toBe("gateway.example.com");
    expect(certificate.checkIP("127.0.0.1")).toBe("127.0.0.1");
    expect(certificate.checkIP("::1")).toBe("::1");
    expect(certificate.keyUsage).toEqual(["1.3.6.1.5.5.7.3.1"]);
    expect(certificate.checkPrivateKey(key)).toBe(true);
    expect(certificate.verify(certificate.publicKey)).toBe(true);
    expect(new Date(certificate.validFrom).toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(new Date(certificate.validTo).toISOString()).toBe("2026-01-08T00:00:00.000Z");
  });

  it("serves a connection that trusts exactly it", async () => {
    const live = issueSelfSignedCertificate({
      key,
      commonName: "Example Gateway",
      dnsNames: ["localhost"],
      days: 7,
    });
    const server = createServer({
      key: key.export({ type: "pkcs8", format: "pem" }),
      cert: live,
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const { port } = server.address() as AddressInfo;
      const authorized = await new Promise<boolean>((resolve, reject) => {
        const socket = connect({ port, host: "127.0.0.1", servername: "localhost", ca: live });
        socket.once("error", reject);
        socket.once("secureConnect", () => {
          resolve(socket.authorized);
          socket.destroy();
        });
      });
      expect(authorized).toBe(true);
    } finally {
      await new Promise((done) => server.close(done));
    }
  });
});

it("refuses a key type a browser would not accept", () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const options = { key: privateKey, commonName: "x", dnsNames: ["localhost"], days: 1 };
  expect(() => issueSelfSignedCertificate(options)).toThrow(/RSA or P-256/);
});

it("refuses an address that is not one", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const options = { key: privateKey, commonName: "x", dnsNames: ["localhost"], days: 1 };
  expect(() =>
    issueSelfSignedCertificate({ ...options, ipAddresses: ["gateway.example.com"] }),
  ).toThrow(/must be an IP address/);
});
