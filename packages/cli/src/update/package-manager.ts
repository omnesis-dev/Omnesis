// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join, posix } from "node:path";
import {
  isStableReleaseVersion,
  managerCandidate,
  type Distribution,
} from "@omnesis/core/release-check";
import type { DistributionService } from "../service/distribution.js";

export type ManagedPackage = Exclude<Distribution, { method: "invalid-distribution" }>;
type Command = (file: string, args: string[], capture: boolean) => string;

function run(runtimeRoot: string, file: string, args: string[], capture: boolean): string {
  // The headless launcher puts its private Node first. Never use that Node to
  // seed another npm runtime or keep a brew process inside a keg it may remove.
  const path = (process.env.PATH ?? "").split(delimiter);
  if (path[0] === dirname(process.execPath) && path[0] === join(runtimeRoot, "bin")) path.shift();
  const result = spawnSync(file, args, {
    cwd: homedir(),
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: path.join(delimiter),
      HOMEBREW_NO_AUTO_UPDATE: "1",
      OMNESIS_GATEWAY_URL: "https://127.0.0.1:1",
    },
    ...(capture ? { timeout: 180_000 } : {}),
  });
  if (result.error || result.status !== 0)
    throw new Error(`Could not run ${file}. Check the package manager output and permissions.`);
  return result.stdout?.trim() ?? "";
}

/** Only the local update command can invoke this adapter. No shell, no privileged Omnesis process. */
export function packageManager(
  install: ManagedPackage,
  binding: DistributionService,
  execute: Command = run.bind(null, install.rootDir),
  candidate = managerCandidate,
) {
  const sudo = (args: string[]) => execute("/usr/bin/sudo", ["/usr/bin/apt-get", ...args], false);
  // Homebrew exists only on macOS and Linux, so its prefix is a POSIX path,
  // like the fixed APT commands above.
  const brew = posix.resolve(install.rootDir, "../../../../bin/brew");
  const prefix = dirname(dirname(binding.command));
  const npm = join(install.rootDir, "lib/node_modules/npm/bin/npm-cli.js");
  const name = "@omnesis/omnesis";
  return {
    version() {
      // Never execute a Node path supplied by a mutable runtime receipt.
      return execute(binding.command, ["--version"], true);
    },
    async plan(refresh: boolean) {
      switch (install.method) {
        case "npm-platform": {
          const version = execute(
            process.execPath,
            [npm, "view", name + "@latest", "version", "--json", "--global"],
            true,
          );
          const parsed: unknown = JSON.parse(version);
          const target: unknown = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed;
          if (!isStableReleaseVersion(target))
            throw new Error("npm did not return a stable release.");
          return {
            target,
            apply: () =>
              execute(
                process.execPath,
                [
                  npm,
                  "install",
                  "--global",
                  "--prefix",
                  prefix,
                  "--ignore-scripts",
                  "--engine-strict",
                  name + "@" + target,
                ],
                false,
              ),
          };
        }
        case "apt": {
          if (refresh) sudo(["update", "--error-on=any"]);
          const exact = await candidate({ method: "apt", rootDir: install.rootDir });
          if (!exact || !/^\d+\.\d+\.\d+-\d+$/.test(exact))
            throw new Error("No APT candidate. Check the configured Omnesis repository.");
          return {
            target: exact.split("-")[0]!,
            apply: () =>
              sudo(["install", "--only-upgrade", "--no-remove", "-y", "omnesis=" + exact]),
          };
        }
        case "brew": {
          if (refresh) execute(brew, ["update"], false);
          const target = await candidate({ method: "brew", rootDir: install.rootDir });
          if (!isStableReleaseVersion(target))
            throw new Error("Cannot verify the installed Homebrew tap and formula.");
          return { target, apply: () => execute(brew, ["upgrade", "--formula", "omnesis"], false) };
        }
        default:
          throw new Error("Use the original package manager.");
      }
    },
  };
}
