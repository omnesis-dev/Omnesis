// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, createHmac, timingSafeEqual, verify } from "node:crypto";

const RECIPIENT_COMPONENTS = '("@status" "@method";req "@target-uri";req)';
const DECISION_COMPONENTS = '("@method" "@target-uri" "content-digest")';
const MAX_HEADER_LENGTH = 1024;
const FUTURE_CLOCK_SKEW_SECONDS = 30;

/**
 * The fixed RFC 9421 profile accepts one Ed25519 signature named `omnesis`.
 * Its ordered Structured Field parameters are deliberately restricted; an
 * unsupported profile fails closed instead of selecting different components.
 */
function signatureParameters(
  headers: Headers,
  components: string,
  tag: string,
  nonce: string,
  now: number,
  lifetimeSeconds: number,
): string | null {
  const input = headers.get("signature-input");
  if (!input || input.length > MAX_HEADER_LENGTH || !Number.isSafeInteger(now) || now < 0) {
    return null;
  }
  const prefix = `omnesis=${components};created=`;
  if (!input.startsWith(prefix)) return null;
  const metadata =
    /^(0|[1-9][0-9]{0,14});expires=(0|[1-9][0-9]{0,14});nonce="([A-Za-z0-9_-]{1,128})";alg="ed25519";tag="([a-z-]+)"$/.exec(
      input.slice(prefix.length),
    );
  if (!metadata) return null;
  const created = Number(metadata[1]);
  const expires = Number(metadata[2]);
  const nowSeconds = Math.floor(now / 1000);
  if (
    metadata[3] !== nonce ||
    metadata[4] !== tag ||
    created > nowSeconds + FUTURE_CLOCK_SKEW_SECONDS ||
    expires <= nowSeconds ||
    expires <= created ||
    expires - created > lifetimeSeconds
  ) {
    return null;
  }
  return input.slice("omnesis=".length);
}

function validSignature(publicKey: string, headers: Headers, base: string): boolean {
  const signature = headers.get("signature");
  if (!signature || signature.length > MAX_HEADER_LENGTH) return false;
  const match = /^omnesis=:([A-Za-z0-9+/]{86}==):$/.exec(signature);
  if (!match) return false;
  const bytes = Buffer.from(match[1]!, "base64");
  return (
    bytes.length === 64 &&
    bytes.toString("base64") === match[1] &&
    verify(null, Buffer.from(base, "utf8"), publicKey, bytes)
  );
}

function targetUri(value: string): string | null {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
  return url.href;
}

/** Verify a content-free response before sending the proposed disclosure. */
export function verifyApprovalHookRecipient(input: {
  publicKey: string;
  url: string;
  challenge: string;
  response: Response;
  /** Current time in milliseconds; signature timestamps are Unix seconds. */
  now: number;
}): boolean {
  try {
    if (!input.response.ok) return false;
    const url = targetUri(input.url);
    if (!url) return false;
    const parameters = signatureParameters(
      input.response.headers,
      RECIPIENT_COMPONENTS,
      "omnesis-approval-recipient",
      input.challenge,
      input.now,
      60,
    );
    if (!parameters) return false;
    const base = [
      `"@status": ${input.response.status}`,
      '"@method";req: POST',
      `"@target-uri";req: ${url}`,
      `"@signature-params": ${parameters}`,
    ].join("\n");
    return validSignature(input.publicKey, input.response.headers, base);
  } catch {
    return false;
  }
}

/** Verify the exact decision HTTP content and its gateway audience. */
export function verifyApprovalHookDecision(input: {
  publicKey: string;
  method: string;
  url: string;
  body: string;
  headers: Headers;
  /** Current time in milliseconds; signature timestamps are Unix seconds. */
  now: number;
  receipt: string;
}): boolean {
  try {
    if (input.method !== "POST") return false;
    const url = targetUri(input.url);
    if (!url) return false;
    const parameters = signatureParameters(
      input.headers,
      DECISION_COMPONENTS,
      "omnesis-approval-decision",
      input.receipt,
      input.now,
      300,
    );
    if (!parameters) return false;
    const contentDigest = input.headers.get("content-digest");
    const match = /^sha-256=:([A-Za-z0-9+/]{43}=):$/.exec(contentDigest ?? "");
    if (!match) return false;
    const suppliedDigest = Buffer.from(match[1]!, "base64");
    const digest = createHash("sha256").update(input.body, "utf8").digest();
    if (
      suppliedDigest.length !== digest.length ||
      suppliedDigest.toString("base64") !== match[1] ||
      !timingSafeEqual(suppliedDigest, digest)
    ) {
      return false;
    }
    const base = [
      '"@method": POST',
      `"@target-uri": ${url}`,
      `"content-digest": ${contentDigest}`,
      `"@signature-params": ${parameters}`,
    ].join("\n");
    return validSignature(input.publicKey, input.headers, base);
  } catch {
    return false;
  }
}

/** Authenticate the exact outbound event without sending the decision bearer. */
export function signApprovalHookEvent(input: {
  tokenHash: string;
  url: string;
  body: string;
  receipt: string;
  now: number;
  expiresAt: number | null;
}): Headers {
  const url = targetUri(input.url);
  const created = Math.floor(input.now / 1000);
  const expires = Math.min(
    created + 300,
    input.expiresAt === null ? Infinity : Math.floor(input.expiresAt / 1000),
  );
  if (
    !url ||
    !/^[a-f0-9]{64}$/.test(input.tokenHash) ||
    !/^[a-f0-9]{64}$/.test(input.receipt) ||
    !Number.isSafeInteger(input.now) ||
    input.now < 0 ||
    !Number.isSafeInteger(expires) ||
    expires <= created
  ) {
    throw new Error("Approval event authentication is unavailable.");
  }
  const contentDigest = `sha-256=:${createHash("sha256").update(input.body, "utf8").digest("base64")}:`;
  const parameters = `${DECISION_COMPONENTS};created=${created};expires=${expires};nonce="${input.receipt}";alg="hmac-sha256";tag="omnesis-approval-event"`;
  const base = [
    '"@method": POST',
    `"@target-uri": ${url}`,
    `"content-digest": ${contentDigest}`,
    `"@signature-params": ${parameters}`,
  ].join("\n");
  const signature = createHmac("sha256", Buffer.from(input.tokenHash, "hex"))
    .update(base, "utf8")
    .digest("base64");
  return new Headers({
    "content-digest": contentDigest,
    "signature-input": `omnesis=${parameters}`,
    signature: `omnesis=:${signature}:`,
  });
}
