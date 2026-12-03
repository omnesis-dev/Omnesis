// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hashText } from "../capture/content-hash.js";

/** Browser WebCrypto implementations of the device-enrollment.ts wire transcripts. */
export function base64url(bytes: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const digest = async (value: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
export const opaque = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
export const uuid = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export const hex64 = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export interface EnrollmentRequest {
  requestId: string;
  kind: "browser";
  name: string;
  secret: string;
  devicePublicKey: string;
}

export async function newEnrollmentRequest(name: string): Promise<{
  request: EnrollmentRequest;
  privateKey: CryptoKey;
  nonce: string;
}> {
  const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", key.publicKey));
  const request: EnrollmentRequest = {
    requestId: crypto.randomUUID(),
    kind: "browser",
    name,
    secret: [...crypto.getRandomValues(new Uint8Array(32))]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join(""),
    devicePublicKey: base64url(spki),
  };
  const thumbprint = [...new Uint8Array(await crypto.subtle.digest("SHA-256", spki))]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
  const nonce = base64url(
    await digest(
      JSON.stringify([
        "omnesis-device-enrollment-v3",
        request.requestId,
        request.kind,
        await hashText(name),
        await hashText(request.secret),
        thumbprint,
      ]),
    ),
  );
  return { request, privateKey: key.privateKey, nonce };
}

export async function enrollmentSignature(
  request: EnrollmentRequest,
  privateKey: CryptoKey,
  spki: string,
  challenge: string,
): Promise<string> {
  const publicBytes = Uint8Array.from(
    atob(request.devicePublicKey.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
  const fingerprint = [...new Uint8Array(await crypto.subtle.digest("SHA-256", publicBytes))]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
  const transcript = JSON.stringify([
    "omnesis-device-enrollment-signature-v3",
    request.requestId,
    request.kind,
    await hashText(request.name),
    spki,
    challenge,
    fingerprint,
  ]);
  return base64url(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      new TextEncoder().encode(transcript),
    ),
  );
}

export async function codeCommitment(nonce: string): Promise<string> {
  return base64url(await digest(JSON.stringify(["omnesis-pairing-code-commitment-v1", nonce])));
}

export async function comparisonCode(
  request: EnrollmentRequest,
  fingerprint: string,
  codeNonce: string,
): Promise<string> {
  const bytes = await digest(
    JSON.stringify([
      "omnesis-pairing-code-v3",
      fingerprint,
      request.requestId,
      await hashText(request.secret),
      codeNonce,
    ]),
  );
  let number = 0;
  for (const byte of bytes.slice(0, 6)) number = number * 256 + byte;
  const digits = String(number % 1_000_000).padStart(6, "0");
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

/** Derived hosted names prevent discovery from sending account proofs to arbitrary sites. */
export async function hostedGatewayHostname(gatewayId: string, relayUrl: string): Promise<string> {
  const bytes = await digest(gatewayId.toLowerCase());
  let number = 0;
  for (const byte of bytes.slice(0, 5)) number = number * 256 + byte;
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let label = "g-";
  for (let index = 0; index < 8; index++)
    label += alphabet[Math.floor(number / 2 ** (35 - 5 * index)) & 31];
  const relay = new URL(relayUrl);
  return `${label}.${relay.hostname}`;
}
