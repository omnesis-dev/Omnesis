// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { GATEWAY_PROOF_PATH, gatewayProofMessage } from "@omnesis/provider-web/gateway-proof";
import type { ExtensionConfig } from "./storage.js";

/**
 * Whether the server at `origin` is the gateway this browser is paired with. It
 * is asked for something only that gateway can work out, and is sent no
 * credential. Anything but the right answer in time means no.
 */
export async function provesGateway(
  send: typeof fetch,
  origin: string,
  { deviceId, token }: Pick<ExtensionConfig, "deviceId" | "token">,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
    const response = await send(`${origin}${GATEWAY_PROOF_PATH}`, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ deviceId, nonce }),
      signal,
    });
    if (response.status !== 200) return false;
    const { proofs } = (await response.json()) as { proofs?: unknown };
    return (
      Array.isArray(proofs) &&
      proofs.includes(await proofOf(token, gatewayProofMessage(deviceId, nonce)))
    );
  } catch {
    return false;
  }
}

async function proofOf(token: string, message: string): Promise<string> {
  const { subtle } = crypto;
  const bytes = (text: string) => new TextEncoder().encode(text);
  const secret = hex(new Uint8Array(await subtle.digest("SHA-256", bytes(token))));
  const key = await subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(new Uint8Array(await subtle.sign("HMAC", key, bytes(message))));
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
