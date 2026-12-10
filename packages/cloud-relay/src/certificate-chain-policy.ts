// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { AsnConvert } from "@peculiar/asn1-schema";
import {
  BasicConstraints,
  Certificate,
  KeyUsage,
  KeyUsageFlags,
  NameConstraints,
  SubjectAlternativeName,
  id_ce_basicConstraints,
  id_ce_extKeyUsage,
  id_ce_keyUsage,
  id_ce_nameConstraints,
  id_ce_subjectAltName,
  type GeneralSubtree,
} from "@peculiar/asn1-x509";
import type { X509Certificate } from "node:crypto";

/** The extensions this policy enforces; any other extension marked critical refuses the chain. */
const UNDERSTOOD_CRITICAL = new Set([
  id_ce_basicConstraints,
  id_ce_keyUsage,
  id_ce_extKeyUsage,
  id_ce_subjectAltName,
  id_ce_nameConstraints,
]);

interface ParsedCertificate {
  selfIssued: boolean;
  basicConstraints?: BasicConstraints;
  keyUsage?: number;
  nameConstraints?: NameConstraints;
  /** Every subject alternative name, as `dns:<name>` or `other` for any other kind. */
  alternativeNames: string[];
}

function parse(certificate: X509Certificate): ParsedCertificate {
  let decoded: Certificate;
  try {
    decoded = AsnConvert.parse(certificate.raw, Certificate);
  } catch {
    throw new Error("Unreadable certificate in the chain");
  }
  const seen = new Set<string>();
  const parsed: ParsedCertificate = {
    selfIssued: certificate.subject === certificate.issuer,
    alternativeNames: [],
  };
  for (const extension of decoded.tbsCertificate.extensions ?? []) {
    if (seen.has(extension.extnID)) throw new Error("Certificate repeats an extension");
    seen.add(extension.extnID);
    if (extension.critical && !UNDERSTOOD_CRITICAL.has(extension.extnID))
      throw new Error(`Certificate has an unsupported critical extension ${extension.extnID}`);
    const value = extension.extnValue.buffer;
    try {
      if (extension.extnID === id_ce_basicConstraints)
        parsed.basicConstraints = AsnConvert.parse(value, BasicConstraints);
      else if (extension.extnID === id_ce_keyUsage)
        parsed.keyUsage = AsnConvert.parse(value, KeyUsage).toNumber();
      else if (extension.extnID === id_ce_nameConstraints)
        parsed.nameConstraints = AsnConvert.parse(value, NameConstraints);
      else if (extension.extnID === id_ce_subjectAltName)
        parsed.alternativeNames = AsnConvert.parse(value, SubjectAlternativeName).map((name) =>
          name.dNSName !== undefined ? `dns:${name.dNSName.toLowerCase()}` : "other",
        );
    } catch {
      throw new Error(`Certificate has an unreadable extension ${extension.extnID}`);
    }
  }
  return parsed;
}

/** RFC 5280 dNSName matching; a leading dot (an OpenSSL convention) admits subdomains only. */
function dnsWithin(name: string, constraint: string): boolean {
  const base = constraint.toLowerCase();
  if (base === "") return true;
  if (base.startsWith(".")) return name.endsWith(base);
  return name === base || name.endsWith(`.${base}`);
}

function dnsSubtrees(subtrees: readonly GeneralSubtree[] | undefined): string[] {
  const names: string[] = [];
  for (const subtree of subtrees ?? []) {
    if (subtree.minimum !== 0 || subtree.maximum !== undefined)
      throw new Error("Certificate name constraint uses an unsupported distance");
    if (subtree.base.dNSName !== undefined) names.push(subtree.base.dNSName);
    // An address constraint cannot match a chain that names no address; those are refused below.
    else if (subtree.base.iPAddress === undefined)
      throw new Error("Certificate name constraint has an unsupported name form");
  }
  return names;
}

function assertNameConstraints(constraints: NameConstraints, subjects: ParsedCertificate[]): void {
  const permitted = dnsSubtrees(constraints.permittedSubtrees),
    excluded = dnsSubtrees(constraints.excludedSubtrees);
  for (const subject of subjects)
    for (const name of subject.alternativeNames) {
      if (!name.startsWith("dns:"))
        throw new Error("Certificate name constraints cannot be checked for its names");
      const dns = name.slice(4);
      if (permitted.length > 0 && !permitted.some((base) => dnsWithin(dns, base)))
        throw new Error("Certificate name is outside its issuer's permitted names");
      if (excluded.some((base) => dnsWithin(dns, base)))
        throw new Error("Certificate name is excluded by its issuer");
    }
}

/**
 * The X.509 path rules a TLS server chain must also meet beyond signatures, issuers and dates:
 * no critical extension this check does not understand; a server leaf's key usage allows TLS; every
 * issuer, the trust anchor included, may sign certificates, and its path length limit and DNS name
 * constraints hold for the certificates below it. `chain` starts with the leaf; `anchor` is the
 * trusted root the last certificate chains to (it may be that same certificate).
 */
export function assertCertificatePathPolicy(
  chain: readonly X509Certificate[],
  anchor: X509Certificate,
): void {
  const path =
    chain.at(-1)?.fingerprint256 === anchor.fingerprint256 ? [...chain] : [...chain, anchor];
  const parsed = path.map(parse);
  const leaf = parsed[0]!;
  if (
    leaf.keyUsage !== undefined &&
    (leaf.keyUsage &
      (KeyUsageFlags.digitalSignature |
        KeyUsageFlags.keyEncipherment |
        KeyUsageFlags.keyAgreement)) ===
      0
  )
    throw new Error("ACME certificate key usage does not allow TLS servers");
  for (let index = 1; index < parsed.length; index++) {
    const issuer = parsed[index]!;
    // A trust anchor may predate X.509 v3 and carry no basic constraints; it is trusted as a
    // root already. Every other issuer must say it is a certificate authority.
    const isAnchor = index === parsed.length - 1;
    if (issuer.basicConstraints ? !issuer.basicConstraints.cA : !(isAnchor && issuer.selfIssued))
      throw new Error("Certificate issuer is not a certificate authority");
    if (issuer.keyUsage !== undefined && (issuer.keyUsage & KeyUsageFlags.keyCertSign) === 0)
      throw new Error("Certificate issuer may not sign certificates");
    // Intermediates between this issuer and the leaf; self-issued ones do not count (RFC 5280).
    const below = parsed.slice(1, index).filter((certificate) => !certificate.selfIssued).length;
    const limit = issuer.basicConstraints?.pathLenConstraint;
    if (limit !== undefined && below > limit)
      throw new Error("Certificate chain exceeds an issuer's path length limit");
    if (issuer.nameConstraints)
      assertNameConstraints(
        issuer.nameConstraints,
        parsed
          .slice(0, index)
          .filter((certificate, position) => position === 0 || !certificate.selfIssued),
      );
  }
}
