// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Standard Webhooks signing, the profile both MCP Events dialects use: an
 * HMAC-SHA256 over `webhook-id.webhook-timestamp.body` with the decoded bytes
 * of a client-supplied `whsec_` secret, sent as `v1,<base64>`.
 */

const SECRET_PREFIX = "whsec_";

/**
 * The key bytes of a `whsec_` secret, or null when the value is not one: the
 * prefix followed by base64 that decodes to 24 to 64 bytes.
 */
export function parseWebhookSecret(secret: string): Buffer | null {
  if (!secret.startsWith(SECRET_PREFIX)) return null;
  const encoded = secret.slice(SECRET_PREFIX.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded) || encoded.length % 4 !== 0) return null;
  const bytes = Buffer.from(encoded, "base64");
  return bytes.byteLength >= 24 && bytes.byteLength <= 64 ? bytes : null;
}

/**
 * The `webhook-signature` header for one message: one `v1,` signature per
 * secret, space-separated, so a rotation verifies under either key.
 */
export function signWebhook(input: {
  secrets: readonly string[];
  webhookId: string;
  timestampSeconds: number;
  body: string;
}): string {
  const content = `${input.webhookId}.${input.timestampSeconds}.${input.body}`;
  return input.secrets
    .map((secret) => {
      const key = parseWebhookSecret(secret);
      if (!key) throw new Error("A stored webhook secret is not a valid whsec_ value.");
      return `v1,${createHmac("sha256", key).update(content, "utf8").digest("base64")}`;
    })
    .join(" ");
}

/** A header-safe, high-entropy message id. */
export function newWebhookMessageId(kind?: string): string {
  const random = randomBytes(18).toString("base64url");
  return kind ? `msg_${kind}_${random}` : `msg_${random}`;
}

/** A single-use verification challenge. */
export function newChallenge(): string {
  return randomBytes(24).toString("base64url");
}

/** Constant-time equality for a returned challenge. */
export function challengeMatches(expected: string, received: unknown): boolean {
  if (typeof received !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(received, "utf8");
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}
