// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { runsInManagedRuntime } from "@omnesis/core";
import { detectInstallMethod, nodeDetectFs, type DetectFs } from "@omnesis/core/release-check";

/** The distribution channel a census report names. Never a path, prefix or package-manager detail. */
export type TelemetryInstallMethod =
  | "source"
  | "npm"
  | "brew-formula"
  | "brew-cask"
  | "apt"
  | "archive"
  | "docker"
  | "desktop"
  | "unknown";

/** Homebrew's default prefixes on Apple silicon and Intel Macs. */
const CASK_RECORDS = ["/opt/homebrew", "/usr/local"].map((prefix) =>
  join(prefix, "Caskroom", "omnesis"),
);

/**
 * How the running gateway was installed. Evidence about the running program
 * decides, so a marker left behind by another installation is never reported.
 */
export function telemetryInstallMethod({
  configDir,
  argv1 = process.argv[1] ?? "",
  env = process.env,
  fs = nodeDetectFs,
}: {
  configDir: string;
  argv1?: string;
  env?: NodeJS.ProcessEnv;
  fs?: DetectFs;
}): TelemetryInstallMethod {
  // The desktop app carries its own runtime, whose layout resembles other channels.
  // Its cask delivers the same app, so only Homebrew's own record tells them apart.
  if (runsInManagedRuntime(env, configDir))
    return CASK_RECORDS.some((path) => fs.exists(path)) ? "brew-cask" : "desktop";
  switch (detectInstallMethod(argv1, fs).method) {
    case "source":
      return "source";
    case "npm-global":
    case "npm-platform":
      return "npm";
    case "brew":
      return "brew-formula";
    case "apt":
      return "apt";
    case "archive":
      return "archive";
    default:
      // The published images declare themselves; nothing at their entry point does.
      return env.OMNESIS_IMAGE_RUNTIME === "1" ? "docker" : "unknown";
  }
}
