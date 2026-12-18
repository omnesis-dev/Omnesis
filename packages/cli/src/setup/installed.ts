// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  atomicWriteFile,
  liveGatewayHolder,
  readPackageVersion,
  acquireUpdateLock,
} from "@omnesis/core";
import { detectInstallMethod, isDistribution } from "@omnesis/core/release-check";
import { distributionService, checkDistributionUnits } from "../service/distribution.js";
import { createSupervisor } from "../service/supervisor.js";
import { refuseManagedRuntime } from "../managed-refusal.js";
import { CliError, EXIT_FAILURE, EXIT_USER_ERROR } from "../utils.js";
import { planServices, withSetupLease, type HeadlessRole } from "./plan.js";
import { readSetupJournal, SETUP_RECORD } from "./journal.js";

function refuse(message: string): never {
  throw new CliError(message, EXIT_USER_ERROR);
}

async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)
    refuse("Setup needs an owned directory that other users cannot change.");
}

export type SetupRequest = {
  configDir: string;
  role: HeadlessRole;
  flags: string[];
  adopt?: boolean;
  entry: string;
};

/** Use only the installer shipped with this CLI. In particular, never download code at setup time. */
export async function configureInstalled({ configDir, role, flags, entry, adopt }: SetupRequest) {
  const preview = flags.includes("--dry-run");
  if (process.platform !== "linux" && process.platform !== "darwin")
    refuse("Service setup requires Linux or macOS.");
  if (!preview && process.getuid?.() === 0)
    refuse("Run omnesis setup as the user who will own the library, without sudo.");
  refuseManagedRuntime(configDir, "runtime.service");
  const install = detectInstallMethod(entry);
  if (install.method === "invalid-distribution")
    refuse("Repair the installation before running setup.");
  const packaged = isDistribution(install);
  const bin = packaged
    ? join(install.rootDir, "bin", "omnesis")
    : install.method === "source"
      ? join(homedir(), ".local", "bin", "omnesis")
      : realpathSync(entry);
  const staged = fileURLToPath(new URL("../install.sh", import.meta.url));
  const script = existsSync(staged)
    ? staged
    : fileURLToPath(new URL("../../../../scripts/install.sh", import.meta.url));
  if (!existsSync(script))
    refuse("This build has no native setup adapter. Use the original installer.");
  if (!preview && install.method === "source") {
    const launcher = await readFile(bin, "utf8").catch(() => "");
    if (
      !launcher
        .split("\n")
        .includes("SOURCE_ROOT='" + install.rootDir.replaceAll("'", "'\\''") + "'")
    )
      refuse("Use install.sh to create this checkout’s source launcher before setup.");
  }
  if (!preview && install.method === "unknown")
    refuse("Cannot identify the installation. Use its original installer.");
  const apply = (resume = false) => {
    const result = spawnSync(
      "/bin/sh",
      [script, "--setup-installed", bin, ...flags, ...(resume ? ["--resume-paired"] : [])],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          OMNESIS_CONFIG_DIR: configDir,
          OMNESIS_DRY_RUN: preview ? "1" : "0",
          PATH: [dirname(process.execPath), process.env.PATH].join(":"),
        },
      },
    );
    if (result.error || result.status !== 0)
      throw new CliError("Setup did not finish. Check the diagnostic above.", EXIT_FAILURE);
  };
  if (preview && !adopt && (!packaged || !existsSync(configDir))) return apply();
  const binding = distributionService(entry);
  const launcher = binding?.command ?? bin;
  const run = async () => {
    if (!preview) await privateDirectory(configDir);
    refuseManagedRuntime(configDir, "runtime.service");
    const journal = join(configDir, SETUP_RECORD);
    const prior = await readSetupJournal(configDir);
    if (adopt) {
      if (
        !binding ||
        prior?.phase !== "released" ||
        prior.role !== role ||
        prior.releasedVersion !== readPackageVersion(import.meta.url) ||
        !["brew", "apt", "archive", "npm-platform"].includes(prior.method) ||
        liveGatewayHolder(configDir)
      )
        refuse(
          "First remove the services with the original package's omnesis uninstall. Adoption requires the same version and role.",
        );
      const supervisor = createSupervisor();
      if ((["gateway", "collector"] as const).some((name) => existsSync(supervisor.unitPath(name))))
        refuse("Remove existing services before adopting a library.");
    } else if (
      prior &&
      (prior.role !== role || prior.method !== install.method || prior.launcher !== launcher)
    )
      refuse(
        "This library has another role or installation method. Keep its original services until you transfer it explicitly.",
      );
    if (
      ["install-method", "docker-compose.yml"].some((file) => existsSync(join(configDir, file))) ||
      (!prior && (await readdir(configDir)).length > 0)
    )
      refuse(
        "Setup needs an empty directory or its own setup record. Use its existing installer or a separate configuration directory.",
      );
    if (binding)
      await checkDistributionUnits(
        binding,
        createSupervisor(),
        ["gateway", "collector"],
        undefined,
        configDir,
      );
    if (preview) return apply();
    const { services } = planServices({ kind: "native", role });
    const registered = () => {
      const supervisor = createSupervisor();
      return services.every((name) => existsSync(supervisor.unitPath(name)));
    };
    const manual = flags.includes("--no-service");
    if (prior?.phase === "configured" && (manual || registered())) {
      process.stdout.write(
        "Already configured. No settings changed. Check running services with omnesis service status.\n",
      );
      return;
    }
    const write = (phase: "started" | "configured") =>
      atomicWriteFile(
        journal,
        JSON.stringify({ format: 1, role, method: install.method, launcher, phase }) + "\n",
        { mode: 0o600 },
      );
    const lock = prior ? acquireUpdateLock(configDir, { owner: "omnesis setup" }) : undefined;
    try {
      if (prior && JSON.stringify(await readSetupJournal(configDir)) !== JSON.stringify(prior))
        refuse("The library changed while preparing setup. Try again.");
      await write("started");
      try {
        apply(role === "collector" && existsSync(join(configDir, "collector-token")));
      } catch (error) {
        if (!prior && (await readdir(configDir)).every((file) => file === SETUP_RECORD))
          await unlink(journal);
        throw error;
      }
      if (!manual && !registered())
        refuse("Service registration is incomplete. Check omnesis service status and retry setup.");
      if (!manual && role !== "collector" && !liveGatewayHolder(configDir))
        refuse("The gateway did not claim this library. Check the port and service logs.");
      await write("configured");
    } finally {
      lock?.release();
    }
  };
  if (preview) return run();
  await withSetupLease(configDir, privateDirectory, run);
}
