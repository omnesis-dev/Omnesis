// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import { afterAll, expect, test } from "vitest";
import { validateAcmeCertificate } from "./acme-gateway.js";
import { assertCertificatePathPolicy } from "./certificate-chain-policy.js";

const hostname = "gateway.example.test";
const directory = mkdtempSync(join(tmpdir(), "omnesis-chain-policy-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

interface Issued {
  name: string;
  pem: string;
  key: string;
}
let serial = 0;
/** Issues a certificate with exactly the given extensions, signed by `issuer` or by itself. */
function issue(name: string, extensions: string, issuer?: Issued, subject = `/CN=${name}`): Issued {
  const key = join(directory, `${name}.key`),
    csr = join(directory, `${name}.csr`),
    ext = join(directory, `${name}.ext`),
    out = join(directory, `${name}.pem`);
  execFileSync(
    "openssl",
    ["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", key],
    {
      stdio: "ignore",
    },
  );
  execFileSync("openssl", ["req", "-new", "-key", key, "-subj", subject, "-out", csr], {
    stdio: "ignore",
  });
  writeFileSync(ext, `${extensions}\n`);
  const signer = issuer
    ? [
        "-CA",
        join(directory, `${issuer.name}.pem`),
        "-CAkey",
        join(directory, `${issuer.name}.key`),
      ]
    : ["-signkey", key];
  execFileSync(
    "openssl",
    [
      "x509",
      "-req",
      "-in",
      csr,
      ...signer,
      "-set_serial",
      String(++serial),
      "-days",
      "30",
      "-extfile",
      ext,
      "-out",
      out,
    ],
    { stdio: "ignore" },
  );
  return { name, pem: readFileSync(out, "utf8"), key: readFileSync(key, "utf8") };
}

const KEY_CERT_SIGN = "keyUsage=critical,keyCertSign,cRLSign";
const CA = `basicConstraints=critical,CA:TRUE\n${KEY_CERT_SIGN}`;
const caWithPathLength = (length: number) =>
  `basicConstraints=critical,CA:TRUE,pathlen:${length}\n${KEY_CERT_SIGN}`;
const LEAF = `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${hostname}`;

function accepts(leaf: Issued, intermediates: Issued[], root: Issued) {
  return validateAcmeCertificate(
    [leaf, ...intermediates].map((certificate) => certificate.pem).join(""),
    leaf.key,
    hostname,
    [root.pem],
  );
}

test("a chain within every path rule is accepted, with and without the root included", () => {
  const root = issue("ok-root", caWithPathLength(1)),
    intermediate = issue("ok-intermediate", caWithPathLength(0), root),
    leaf = issue("ok-leaf", LEAF, intermediate);
  expect(accepts(leaf, [intermediate], root).subjectAltName).toBe(`DNS:${hostname}`);
  expect(() => accepts(leaf, [intermediate, root], root)).not.toThrow();
});

test("an issuer's path length limit is enforced, the trust anchor's included", () => {
  const root = issue("short-root", caWithPathLength(0)),
    intermediate = issue("short-intermediate", CA, root),
    leaf = issue("short-leaf", LEAF, intermediate);
  expect(() => accepts(leaf, [intermediate], root)).toThrow("path length");
  const deepRoot = issue("deep-root", CA),
    first = issue("deep-first", caWithPathLength(0), deepRoot),
    second = issue("deep-second", CA, first),
    deepLeaf = issue("deep-leaf", LEAF, second);
  expect(() => accepts(deepLeaf, [second, first], deepRoot)).toThrow("path length");
});

test("an issuer's DNS name constraints are enforced", () => {
  const outside = issue(
      "nc-outside-root",
      `${CA}\nnameConstraints=critical,permitted;DNS:other.example.test`,
    ),
    outsideLeaf = issue("nc-outside-leaf", LEAF, outside);
  expect(() => accepts(outsideLeaf, [], outside)).toThrow("permitted");
  const excluded = issue(
      "nc-excluded-root",
      `${CA}\nnameConstraints=critical,excluded;DNS:example.test`,
    ),
    excludedLeaf = issue("nc-excluded-leaf", LEAF, excluded);
  expect(() => accepts(excludedLeaf, [], excluded)).toThrow("excluded");
  const within = issue(
      "nc-within-root",
      `${CA}\nnameConstraints=critical,permitted;DNS:example.test`,
    ),
    intermediate = issue("nc-within-intermediate", CA, within),
    withinLeaf = issue("nc-within-leaf", LEAF, intermediate);
  expect(() => accepts(withinLeaf, [intermediate], within)).not.toThrow();
  const directoryForm = issue(
      "nc-directory-root",
      `${CA}\nnameConstraints=critical,permitted;dirName:constraint_dn\n[constraint_dn]\nCN=constraint.example.test`,
    ),
    directoryLeaf = issue("nc-directory-leaf", LEAF, directoryForm);
  expect(() => accepts(directoryLeaf, [], directoryForm)).toThrow("unsupported name form");
});

test("a critical extension the check does not understand refuses the chain", () => {
  const root = issue("crit-root", CA),
    leaf = issue("crit-leaf", `${LEAF}\n1.3.6.1.4.1.55555.1=critical,ASN1:NULL`, root);
  expect(() => accepts(leaf, [], root)).toThrow("unsupported critical extension");
  const intermediate = issue(
      "crit-intermediate",
      `${CA}\n1.3.6.1.4.1.55555.2=critical,ASN1:NULL`,
      root,
    ),
    below = issue("crit-below", LEAF, intermediate);
  expect(() => accepts(below, [intermediate], root)).toThrow("unsupported critical extension");
  // The same extension without the critical mark is ignored, as path validation requires.
  const quiet = issue("quiet-leaf", `${LEAF}\n1.3.6.1.4.1.55555.1=ASN1:NULL`, root);
  expect(() => accepts(quiet, [], root)).not.toThrow();
});

test("an intermediate must declare itself a certificate authority that may sign certificates", () => {
  const root = issue("flag-root", CA),
    unflagged = issue("flag-missing", "keyUsage=critical,keyCertSign,cRLSign", root),
    unflaggedLeaf = issue("flag-missing-leaf", LEAF, unflagged);
  expect(() => accepts(unflaggedLeaf, [unflagged], root)).toThrow("Invalid ACME certificate chain");
  const notCa = issue(
      "flag-false",
      "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,keyCertSign",
      root,
    ),
    notCaLeaf = issue("flag-false-leaf", LEAF, notCa);
  expect(() => accepts(notCaLeaf, [notCa], root)).toThrow("Invalid ACME certificate chain");
  const noSigning = issue(
      "flag-nosign",
      "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,cRLSign",
      root,
    ),
    noSigningLeaf = issue("flag-nosign-leaf", LEAF, noSigning);
  expect(() => accepts(noSigningLeaf, [noSigning], root)).toThrow("Invalid ACME certificate chain");
  // The path rules refuse each of them on their own, without relying on the issuer check above.
  const path = (...certificates: Issued[]) =>
    certificates.map((certificate) => new X509Certificate(certificate.pem));
  expect(() =>
    assertCertificatePathPolicy(path(unflaggedLeaf, unflagged), new X509Certificate(root.pem)),
  ).toThrow("not a certificate authority");
  expect(() =>
    assertCertificatePathPolicy(path(notCaLeaf, notCa), new X509Certificate(root.pem)),
  ).toThrow("not a certificate authority");
  expect(() =>
    assertCertificatePathPolicy(path(noSigningLeaf, noSigning), new X509Certificate(root.pem)),
  ).toThrow("may not sign");
});

test("a server leaf's key usage must allow TLS", () => {
  const root = issue("ku-root", CA),
    leaf = issue(
      "ku-leaf",
      `basicConstraints=critical,CA:FALSE\nkeyUsage=critical,cRLSign\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${hostname}`,
      root,
    );
  expect(() => accepts(leaf, [], root)).toThrow("key usage");
});
