// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { UNATTRIBUTED_CALLER, type ToolCaller } from "@omnesis/agent";
import type { DeviceRecord } from "@omnesis/types";

/** Resolve an already authenticated device independently of its admin
 * scope. A missing device or lost harness must not grant owner tools. */
export function deviceToolCaller(
  device: Pick<DeviceRecord, "kind" | "capabilities" | "revokedAt"> | null,
): ToolCaller {
  if (!device || device.revokedAt !== null) return UNATTRIBUTED_CALLER;
  const slug = device.capabilities?.agentIntegration?.harness;
  if (slug) return { kind: "integration", slug };
  return device.kind === "agent" || device.kind === "integration"
    ? UNATTRIBUTED_CALLER
    : { kind: "operator" };
}
