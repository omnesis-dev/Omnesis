// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createPublicKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { isIP } from "node:net";
import { AsnConvert, OctetString } from "@peculiar/asn1-schema";
import {
  AlgorithmIdentifier,
  AttributeTypeAndValue,
  AttributeValue,
  BasicConstraints,
  Certificate,
  ExtendedKeyUsage,
  Extension,
  Extensions,
  GeneralName,
  KeyUsage,
  KeyUsageFlags,
  Name,
  RelativeDistinguishedName,
  SubjectAlternativeName,
  SubjectPublicKeyInfo,
  TBSCertificate,
  Validity,
  Version,
  id_ce_basicConstraints,
  id_ce_extKeyUsage,
  id_ce_keyUsage,
  id_ce_subjectAltName,
  id_kp_serverAuth,
} from "@peculiar/asn1-x509";

const DAY_MS = 86_400_000;
const COMMON_NAME = "2.5.4.3";
const SHA256_WITH_RSA = "1.2.840.113549.1.1.11";
const ECDSA_WITH_SHA256 = "1.2.840.10045.4.3.2";
const DER_NULL = Uint8Array.of(5, 0).buffer;

export interface SelfSignedCertificateOptions {
  /** An RSA or P-256 key. It never leaves this process. */
  key: KeyObject;
  commonName: string;
  dnsNames: readonly string[];
  ipAddresses?: readonly string[];
  days: number;
  now?: Date;
}

function algorithm(key: KeyObject): AlgorithmIdentifier {
  if (key.asymmetricKeyType === "rsa")
    return new AlgorithmIdentifier({ algorithm: SHA256_WITH_RSA, parameters: DER_NULL });
  if (key.asymmetricKeyDetails?.namedCurve === "prime256v1")
    return new AlgorithmIdentifier({ algorithm: ECDSA_WITH_SHA256 });
  throw new Error("A server certificate needs an RSA or P-256 key");
}

const extension = (extnID: string, value: unknown, critical = false): Extension =>
  new Extension({
    extnID,
    critical,
    extnValue: new OctetString(AsnConvert.serialize(value)),
  });

/** A server certificate signed by its own key, issued here because Windows ships no OpenSSL. */
export function issueSelfSignedCertificate(options: SelfSignedCertificateOptions): string {
  const ipAddresses = options.ipAddresses ?? [];
  if (!ipAddresses.every((address) => isIP(address)))
    throw new Error("A certificate address must be an IP address");
  const name = new Name([
    new RelativeDistinguishedName([
      new AttributeTypeAndValue({
        type: COMMON_NAME,
        value: new AttributeValue({ utf8String: options.commonName }),
      }),
    ]),
  ]);
  const signatureAlgorithm = algorithm(options.key);
  const serial = randomBytes(16);
  // Positive, and with no redundant leading zero, whatever the random bytes are.
  serial[0] = (serial[0]! & 0x3f) | 0x40;
  const now = options.now ?? new Date();
  const usage = KeyUsageFlags.digitalSignature | KeyUsageFlags.keyEncipherment;
  const tbsCertificate = new TBSCertificate({
    version: Version.v3,
    serialNumber: new Uint8Array(serial).buffer,
    signature: signatureAlgorithm,
    issuer: name,
    validity: new Validity({
      notBefore: now,
      notAfter: new Date(now.getTime() + options.days * DAY_MS),
    }),
    subject: name,
    subjectPublicKeyInfo: AsnConvert.parse(
      createPublicKey(options.key).export({ type: "spki", format: "der" }),
      SubjectPublicKeyInfo,
    ),
    extensions: new Extensions([
      extension(id_ce_basicConstraints, new BasicConstraints({ cA: false }), true),
      extension(id_ce_keyUsage, new KeyUsage(usage), true),
      extension(id_ce_extKeyUsage, new ExtendedKeyUsage([id_kp_serverAuth])),
      extension(
        id_ce_subjectAltName,
        new SubjectAlternativeName([
          ...options.dnsNames.map((dNSName) => new GeneralName({ dNSName })),
          ...ipAddresses.map((iPAddress) => new GeneralName({ iPAddress })),
        ]),
      ),
    ]),
  });
  const signature = sign("sha256", Buffer.from(AsnConvert.serialize(tbsCertificate)), options.key);
  const der = AsnConvert.serialize(
    new Certificate({
      tbsCertificate,
      signatureAlgorithm,
      signatureValue: new Uint8Array(signature).buffer,
    }),
  );
  const lines =
    Buffer.from(der)
      .toString("base64")
      .match(/.{1,64}/gu) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}
