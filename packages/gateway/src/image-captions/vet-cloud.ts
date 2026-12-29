// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether a cloud account's model may be assigned to describe pictures. HTTP
 * backends are asked by the inference registry; the accounts' runtimes belong
 * to the gateway, so their models are asked here.
 */

import { probeVision } from "./vision-probe.js";
import type { CompleteCapability, ResolvedAssignment } from "@omnesis/core";

export async function vetCloudCaptioner(
  resolved: ResolvedAssignment,
  opts: {
    load: (resolved: ResolvedAssignment) => CompleteCapability | null;
    /** The config write that assigns it, which can also be what allows remote models. */
    body: unknown;
    signal: AbortSignal;
  },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (
    resolved.kind !== "anthropic" &&
    resolved.kind !== "codex" &&
    resolved.kind !== "claude-code"
  ) {
    return { ok: true };
  }
  const completer = opts.load({
    ...resolved,
    allowRemoteInference: resolved.allowRemoteInference || allowsRemoteModels(opts.body),
  });
  // Without consent or a signed-in account there is nobody to ask. The service
  // asks before it sends the first picture.
  if (!completer) return { ok: true };
  try {
    const verdict = await probeVision(completer, opts.signal);
    if (verdict.sees) return { ok: true };
    return {
      ok: false,
      reason: `${completer.modelId} cannot describe pictures: ${verdict.detail}`,
    };
  } catch {
    return { ok: true };
  } finally {
    await completer.dispose();
  }
}

/** Whether a config write gives consent to remote models. */
export function allowsRemoteModels(body: unknown): boolean {
  const inference = (body as { inference?: { allowRemoteInference?: unknown } } | null)?.inference;
  return inference?.allowRemoteInference === true;
}
