// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, X509Certificate } from "node:crypto";
import { AsnConvert, OctetString } from "@peculiar/asn1-schema";
import {
  Certificate,
  Extension,
  Extensions,
  GeneralName,
  GeneralSubtree,
  GeneralSubtrees,
  NameConstraints,
  id_ce_basicConstraints,
  id_ce_nameConstraints,
  id_ce_subjectAltName,
} from "@peculiar/asn1-x509";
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

/**
 * A certificate re-encoded with `change` applied to its extensions. The policy reads only the
 * encoding, names and fingerprint, so the signature, which no longer matches, is irrelevant here.
 */
function reshaped(
  certificate: Issued,
  change: (extensions: Extension[]) => Extension[] | undefined,
): X509Certificate {
  const original = new X509Certificate(certificate.pem);
  const decoded = AsnConvert.parse(original.raw, Certificate);
  const extensions = change([...(decoded.tbsCertificate.extensions ?? [])]);
  decoded.tbsCertificate.extensions = extensions ? new Extensions(extensions) : undefined;
  return encoded(Buffer.from(AsnConvert.serialize(decoded)), original);
}

function encoded(raw: Buffer, names: X509Certificate): X509Certificate {
  return {
    raw,
    subject: names.subject,
    issuer: names.issuer,
    fingerprint256: createHash("sha256").update(raw).digest("hex"),
  } as unknown as X509Certificate;
}

function nameConstraint(...subtrees: GeneralSubtree[]): Extension {
  return new Extension({
    extnID: id_ce_nameConstraints,
    critical: true,
    extnValue: new OctetString(
      AsnConvert.serialize(
        new NameConstraints({ permittedSubtrees: new GeneralSubtrees(subtrees) }),
      ),
    ),
  });
}

const withConstraint = (root: Issued, ...subtrees: GeneralSubtree[]) =>
  reshaped(root, (extensions) => [
    ...extensions.filter((extension) => extension.extnID !== id_ce_nameConstraints),
    nameConstraint(...subtrees),
  ]);

test("an unreadable certificate, a repeated extension or an unreadable extension refuses the chain", () => {
  const root = issue("shape-root", CA),
    leaf = issue("shape-leaf", LEAF, root),
    anchor = new X509Certificate(root.pem);
  expect(() =>
    assertCertificatePathPolicy([encoded(Buffer.from([0x30, 0x00]), anchor)], anchor),
  ).toThrow("Unreadable certificate");
  const repeated = reshaped(leaf, (extensions) => [
    ...extensions,
    extensions.find((extension) => extension.extnID === id_ce_subjectAltName)!,
  ]);
  expect(() => assertCertificatePathPolicy([repeated], anchor)).toThrow("repeats an extension");
  const garbled = reshaped(leaf, (extensions) =>
    extensions.map((extension) =>
      extension.extnID === id_ce_basicConstraints
        ? new Extension({
            extnID: extension.extnID,
            critical: extension.critical,
            extnValue: new OctetString(new Uint8Array([0x04, 0x01, 0x00])),
          })
        : extension,
    ),
  );
  expect(() => assertCertificatePathPolicy([garbled], anchor)).toThrow("unreadable extension");
});

test("a trust anchor without extensions is trusted as a root, a non-root without them is not", () => {
  const root = issue("bare-root", CA),
    intermediate = issue("bare-intermediate", CA, root),
    leaf = issue("bare-leaf", LEAF, intermediate),
    bare = (certificate: Issued) => reshaped(certificate, () => undefined);
  expect(() =>
    assertCertificatePathPolicy([bare(leaf), new X509Certificate(intermediate.pem)], bare(root)),
  ).not.toThrow();
  expect(() =>
    assertCertificatePathPolicy([new X509Certificate(leaf.pem)], bare(intermediate)),
  ).toThrow("not a certificate authority");
});

test("DNS name constraints follow RFC 5280 matching and refuse what they cannot check", () => {
  const dotted = issue(
      "nc-dot-root",
      `${CA}\nnameConstraints=critical,permitted;DNS:.example.test`,
    ),
    dottedLeaf = issue("nc-dot-leaf", LEAF, dotted);
  expect(() => accepts(dottedLeaf, [], dotted)).not.toThrow();
  const apex = issue("nc-apex-root", `${CA}\nnameConstraints=critical,permitted;DNS:.example.test`),
    apexLeaf = issue("nc-apex-leaf", LEAF.replace(`DNS:${hostname}`, "DNS:example.test"), apex);
  expect(() =>
    assertCertificatePathPolicy([new X509Certificate(apexLeaf.pem)], new X509Certificate(apex.pem)),
  ).toThrow("permitted");
  const address = issue(
      "nc-ip-root",
      `${CA}\nnameConstraints=critical,permitted;IP:192.0.2.0/255.255.255.0`,
    ),
    addressLeaf = issue("nc-ip-leaf", LEAF, address);
  expect(() => accepts(addressLeaf, [], address)).not.toThrow();
  const mixed = issue(
      "nc-mixed-root",
      `${CA}\nnameConstraints=critical,permitted;DNS:example.test`,
    ),
    mixedLeaf = issue("nc-mixed-leaf", `${LEAF},IP:192.0.2.7`, mixed);
  expect(() =>
    assertCertificatePathPolicy(
      [new X509Certificate(mixedLeaf.pem)],
      new X509Certificate(mixed.pem),
    ),
  ).toThrow("cannot be checked");

  const root = issue("nc-built-root", CA),
    leaf = new X509Certificate(issue("nc-built-leaf", LEAF, root).pem),
    dns = (name: string) => new GeneralName({ dNSName: name });
  expect(() =>
    assertCertificatePathPolicy(
      [leaf],
      withConstraint(root, new GeneralSubtree({ base: dns("") })),
    ),
  ).not.toThrow();
  expect(() =>
    assertCertificatePathPolicy(
      [leaf],
      withConstraint(root, new GeneralSubtree({ base: dns("example.test"), minimum: 1 })),
    ),
  ).toThrow("unsupported distance");
});
