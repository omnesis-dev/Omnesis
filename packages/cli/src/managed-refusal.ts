// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The CLI's lifecycle commands on an installation another program manages (see
 * `managed-installation.ts` in `@omnesis/core`). That program installs, updates, starts, stops
 * and removes it, so `omnesis update`, `omnesis service` and `omnesis uninstall` refuse with the
 * same sentence the gateway and the portal show, instead of leaving the program and the
 * installation disagreeing.
 */

import { managedRefusal, readManagedInstallation } from "@omnesis/core";
import { CliError, EXIT_USER_ERROR } from "./utils.js";

export type ManagedRuntimeAction = "runtime.update" | "runtime.service" | "runtime.uninstall";

/** The refusal for `action` on the installation in `configDir`, or null when it may go ahead. */
export function managedRuntimeRefusal(
  configDir: string,
  action: ManagedRuntimeAction,
): CliError | null {
  const read = readManagedInstallation(configDir);
  if (read.state === "absent") return null;
  const refusal = managedRefusal(read.declaration, { action });
  return refusal ? new CliError(refusal.message, EXIT_USER_ERROR) : null;
}

export function refuseManagedRuntime(configDir: string, action: ManagedRuntimeAction): void {
  const refusal = managedRuntimeRefusal(configDir, action);
  if (refusal) throw refusal;
}
