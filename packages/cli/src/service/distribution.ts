// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { CliError, EXIT_USER_ERROR } from "@omnesis/cli-shared";
import {
  detectInstallMethod,
  isDistribution,
  NPM_PLATFORM_ENTRY,
  type Distribution,
} from "@omnesis/core/release-check";
import { readSetupJournal } from "../setup/journal.js";
import { serviceConfigDir } from "./rebind.js";
import { stableNodeBinDir } from "./node-bin-dir.js";
import { COMPONENT_ARGV, type ServiceComponent } from "./types.js";
import type { Supervisor } from "./supervisor.js";

export interface DistributionService {
  method: Exclude<Distribution["method"], "invalid-distribution">;
  /** The stable path the service manager should run on the next login. */
  command: string;
  /** Its resolved target at the point the unit was prepared. */
  target: string;
  nodeBinDir: string;
}

function refuse(): never {
  throw new CliError(
    "Cannot verify the package launcher for this Omnesis installation. Repair the original installation before changing its services.",
    EXIT_USER_ERROR,
  );
}

function verifiedLink(link: string, target: string): boolean {
  try {
    return realpathSync(link) === target;
  } catch {
    return false;
  }
}

/**
 * Bind only to this copy's verified launcher. Never persist a transient npm
 * extraction path, a versioned Homebrew keg, or an unrelated copy on PATH.
 */
export function distributionService(argv1: string, override?: string): DistributionService | null {
  const install = detectInstallMethod(argv1);
  if (!isDistribution(install)) return null;
  if (install.method === "invalid-distribution") refuse();
  const { rootDir, method } = install;
  let target = join(rootDir, "bin", "omnesis");
  let command = target;
  let nodeBinDir = dirname(target);
  if (install.method === "npm-platform") {
    // Only a global npm prefix can own a persistent service. An npx cache
    // or a project-local node_modules tree can disappear at any moment.
    target = install.launcher;
    const suffix = join("lib", NPM_PLATFORM_ENTRY);
    const prefix = target.slice(0, -suffix.length);
    if (join(prefix, suffix) !== target || !verifiedLink(install.node, install.node)) refuse();
    command = join(prefix, "bin", "omnesis");
    nodeBinDir = stableNodeBinDir(install.node);
  } else if (method === "brew") {
    const cellar = resolve(rootDir, "../../..");
    if (
      basename(cellar) !== "Cellar" ||
      basename(dirname(dirname(rootDir))) !== "omnesis" ||
      basename(rootDir) !== "libexec"
    )
      refuse();
    const stableRoot = join(dirname(cellar), "opt", "omnesis", "libexec");
    command = join(stableRoot, "bin", "omnesis");
    nodeBinDir = join(stableRoot, "bin");
  } else if (method === "apt") {
    if (rootDir !== "/usr/lib/omnesis") refuse();
    command = "/usr/bin/omnesis";
  }
  if (override) {
    // Setup calls the bundled launcher directly even when npm extracted it.
    const bundled =
      method === "npm-platform" && resolve(override) === join(rootDir, "bin", "omnesis");
    if (!bundled && !verifiedLink(resolve(override), target)) refuse();
    if (method === "archive") command = resolve(override);
  }
  if (
    !verifiedLink(command, target) ||
    /[\r\n]/u.test(command) ||
    nodeBinDir.includes(delimiter) ||
    /[\r\n]/u.test(nodeBinDir)
  )
    refuse();
  return { method, command, target, nodeBinDir };
}

/** Validate every unit before mutating the first. Recheck after interactive confirmation. */
export async function checkDistributionUnits(
  binding: DistributionService | null,
  supervisor: Supervisor,
  components: readonly ServiceComponent[],
  instance?: string,
  configDir?: string,
): Promise<void> {
  for (const component of components) {
    const path = supervisor.unitPath(component, instance);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (binding && lstatSync(`${path}.d`, { throwIfNoEntry: false }))
      throw new CliError(
        "Remove the previous service overrides before using this package.",
        EXIT_USER_ERROR,
      );
    if (!file) continue;
    const contents = file.isFile() ? readFileSync(path, "utf8") : "";
    // A legacy CLI aimed at another profile must not take over the package's
    // existing service merely because its own profile has no receipt.
    const installedDir = serviceConfigDir(supervisor.platform, contents);
    if (installedDir && isAbsolute(installedDir)) await verifySetupOwner(installedDir, binding);
    if (!binding) continue;
    const { serviceInvocation } = await import("../update/service-definitions.js");
    const invocation = serviceInvocation(supervisor.platform, contents);
    const command = invocation?.exec[0];
    if (
      !invocation ||
      !command ||
      !isAbsolute(command) ||
      !verifiedLink(command, binding.target) ||
      invocation.exec.length !== 3 ||
      !COMPONENT_ARGV[component].every((arg, i) => invocation.exec[i + 1] === arg) ||
      invocation.instance !== instance ||
      !invocation.configDir ||
      !isAbsolute(invocation.configDir) ||
      (configDir && resolve(invocation.configDir) !== resolve(configDir))
    ) {
      throw new CliError(
        `Cannot verify that the ${component} service belongs to this installation. Use its own launcher and configuration or select a different --instance.`,
        EXIT_USER_ERROR,
      );
    }
  }
}

/** A service file may be gone after uninstall. Keep protecting the library itself. */
export async function verifySetupOwner(
  configDir: string,
  binding: DistributionService | null,
  requireJournal = false,
) {
  const record = await readSetupJournal(configDir);
  if (!record && !requireJournal) return null;
  if (
    record &&
    (binding
      ? record.method === binding.method && record.launcher === binding.command
      : record.method === "source" || record.method === "npm-global")
  )
    return record;
  throw new CliError(
    "Cannot verify ownership of this library. Use its original Omnesis installation.",
    EXIT_USER_ERROR,
  );
}
