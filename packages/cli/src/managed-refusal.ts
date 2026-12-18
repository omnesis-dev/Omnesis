// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The CLI's lifecycle commands on an installation another program manages (see
 * `managed-installation.ts` in `@omnesis/core`). That program installs, updates, starts, stops
 * and removes it, so `omnesis update`, `omnesis service` and `omnesis uninstall` refuse with the
 * same sentence the gateway and the portal show, instead of leaving the program and the
 * installation disagreeing.
 */

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { managedRefusal, readManagedInstallation } from "@omnesis/core";
import { CliError, EXIT_USER_ERROR } from "./utils.js";

export type ManagedRuntimeAction = "runtime.update" | "runtime.service" | "runtime.uninstall";

/**
 * The refusal for `action` on the installation in `configDir`, or null when it may go ahead.
 * With `preview`, the refusal says that no preview is available either, since the program that
 * manages the installation decides its updates.
 */
export function managedRuntimeRefusal(
  configDir: string,
  action: ManagedRuntimeAction,
  opts: { preview?: boolean } = {},
): CliError | null {
  const read = readManagedInstallation(configDir);
  const refusal = read.state === "absent" ? null : managedRefusal(read.declaration, { action });
  if (!refusal) {
    // Desktop claims its journal before publishing a runtime declaration. Even a
    // damaged or dangling journal is evidence against headless ownership.
    if (!lstatSync(join(configDir, "desktop-install.json"), { throwIfNoEntry: false })) return null;
    return new CliError(
      "This profile belongs to Omnesis Desktop. Open the app to manage it.",
      EXIT_USER_ERROR,
    );
  }
  const message = opts.preview
    ? `${refusal.message} A preview is unavailable on a managed installation.`
    : refusal.message;
  return new CliError(message, EXIT_USER_ERROR);
}

export function refuseManagedRuntime(
  configDir: string,
  action: ManagedRuntimeAction,
  opts: { preview?: boolean } = {},
): void {
  const refusal = managedRuntimeRefusal(configDir, action, opts);
  if (refusal) throw refusal;
}
