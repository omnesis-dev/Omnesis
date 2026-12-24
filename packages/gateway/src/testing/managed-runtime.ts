// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MANAGED_INSTALLATION_FILE, type ManagedInstallation } from "@omnesis/core";

let configDir: string | undefined;

/**
 * The environment a managing program gives the processes it launches in its runtime: the launch
 * variable plus a configuration directory whose declaration owns the runtime, so
 * `runsInManagedRuntime` holds. The directory is shared by the test file and removed on exit.
 */
export function managedRuntimeEnv(): {
  OMNESIS_DESKTOP_MANAGED: "1";
  OMNESIS_SECRET_STORE: "macos-keychain";
  OMNESIS_CONFIG_DIR: string;
} {
  if (!configDir) {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-managed-runtime-"));
    const declaration: ManagedInstallation = {
      version: 1,
      by: "the example app",
      owns: [{ kind: "runtime" }],
    };
    writeFileSync(join(dir, MANAGED_INSTALLATION_FILE), JSON.stringify(declaration));
    process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
    configDir = dir;
  }
  return {
    OMNESIS_DESKTOP_MANAGED: "1",
    OMNESIS_SECRET_STORE: "macos-keychain",
    OMNESIS_CONFIG_DIR: configDir,
  };
}
