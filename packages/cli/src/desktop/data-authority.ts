// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  assertManagedDesktopDataAuthority,
  managedDesktopDataOperationInvocation,
  resolveSubprocessEntry,
  type NodeCommandInvocation,
} from "@omnesis/core";
import { desktopPlatform } from "./platform/index.js";
import type { DesktopDataPurpose } from "./data-operation-channel.js";
import type { DesktopProfile } from "./environment.js";

/** Names one operation on one library; a request that differs from it is refused. */
function operationArguments(
  profile: DesktopProfile,
  purpose: DesktopDataPurpose,
  operationId: string,
): string[] {
  const { configDir, instance, secretService } = profile;
  const scope = JSON.stringify({ configDir, instance, secretService });
  return [purpose, operationId, Buffer.from(scope).toString("base64url")];
}

const host = () => resolveSubprocessEntry("./data-operation.ts", import.meta.url);

/**
 * How to start the process that performs one exclusive data operation. macOS starts it through the
 * signed native launcher, which holds a kernel lock for it. Elsewhere it is this installation's own
 * host module, and the operation's leases keep every other process of the library out.
 */
export function desktopDataOperationInvocation(
  profile: DesktopProfile,
  purpose: DesktopDataPurpose,
  operationId: string,
): NodeCommandInvocation {
  if (desktopPlatform.codeOwner === "application")
    return managedDesktopDataOperationInvocation(profile, purpose, operationId);
  const entry = host();
  return {
    command: entry.command,
    args: [...entry.args, ...operationArguments(profile, purpose, operationId)],
  };
}

/** Refuses unless this process was started for exactly this operation. */
export function assertDesktopDataAuthority(
  profile: DesktopProfile,
  purpose: DesktopDataPurpose,
  operationId: string,
  argv: readonly string[] = process.argv,
): void {
  if (desktopPlatform.codeOwner === "application")
    return assertManagedDesktopDataAuthority(profile, purpose, operationId);
  const expected = [host().args.at(-1), ...operationArguments(profile, purpose, operationId)];
  if (JSON.stringify(argv.slice(1)) !== JSON.stringify(expected))
    throw new Error("The data operation was not started for this request");
}
