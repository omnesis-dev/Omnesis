// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertGatewaySourceContract, assertNotCloudflareAccessRefusal } from "@omnesis/core";
import type { GatewayPeerCapabilities } from "./legacy-documents.js";

export class GatewayHealthError extends Error {
  constructor(readonly status: number) {
    super(`Cannot verify gateway source contract: health returned HTTP ${status}`);
  }
}

/**
 * Refuse a gateway whose source contract this collector cannot speak, and
 * report what the gateway can store. No cache: a gateway can be replaced
 * while a collector remains running.
 */
export async function requireGatewaySourceContract(
  gatewayUrl: string,
): Promise<GatewayPeerCapabilities> {
  let response: Response;
  try {
    response = await fetch(`${gatewayUrl}/health`, {
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
  } catch (err) {
    // This check runs before every gateway request, so its failures are the
    // ones an operator is most likely to meet — and `fetch()` rejects with a
    // bare `TypeError: fetch failed` whose stack holds only undici internals.
    // Unnamed, it reads as though the source's own upstream stopped answering.
    throw new Error("Gateway source-contract check (GET /health) failed", { cause: err });
  }
  await assertNotCloudflareAccessRefusal(`${gatewayUrl}/health`, response);
  if (!response.ok) throw new GatewayHealthError(response.status);
  const health: unknown = await response.json();
  assertGatewaySourceContract(health);
  return { documentItems: advertisesDocumentItems(health) };
}

/** Whether `/health` names a `documentItems` capability range that includes version 1. */
function advertisesDocumentItems(health: unknown): boolean {
  const capabilities = (health as { capabilities?: Record<string, unknown> }).capabilities;
  const range = capabilities?.documentItems as { min?: unknown; max?: unknown } | undefined;
  return (
    typeof range?.min === "number" &&
    typeof range.max === "number" &&
    range.min <= 1 &&
    range.max >= 1
  );
}
