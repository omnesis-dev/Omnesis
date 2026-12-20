// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { acquireUpdateLock, readPackageVersion } from "@omnesis/core";
import { compareStableReleaseVersions } from "@omnesis/core/release-check";
import {
  checkDistributionUnits,
  distributionService,
  verifySetupOwner,
} from "../service/distribution.js";
import { createSupervisor, type Supervisor } from "../service/supervisor.js";
import { planServices, type HeadlessRole } from "../setup/plan.js";
import { refuseManagedRuntime } from "../managed-refusal.js";
import { CliError, EXIT_USER_ERROR } from "../utils.js";
import { gatewayBackupEnvironment } from "./service-definitions.js";
import { gatewayRunning, takeOfflineGatewayBackup } from "./host-state.js";
import { updateInterruptionRouter, type UpdateSignal } from "./interruption.js";
import { packageManager, type ManagedPackage } from "./package-manager.js";

type Component = "gateway" | "collector";

export interface UpdateOptions {
  dryRun: boolean;
  backup: boolean;
  confirm(question: string): Promise<void>;
  prepareHealth(): Promise<void>;
  healthy(version: string): Promise<void>;
}

interface UpdateHost extends UpdateOptions {
  switching?: boolean;
  manager: {
    version(): string;
    plan(refresh: boolean): Promise<{ target: string; apply(): string | Promise<void> }>;
  };
  supervisor: Pick<Supervisor, "start" | "stop" | "status">;
  verify(): Promise<HeadlessRole>;
  gatewayRunning(): boolean;
  backupGateway(): Promise<void>;
  current: string;
  method: ManagedPackage["method"] | "source";
  print(line: string): void;
}

function refuse(message: string): never {
  throw new CliError(message, EXIT_USER_ERROR);
}

/** Run only for an operator at the local CLI. Fleet requests cannot drive sudo or npm. */
export async function runManagedUpdate(
  install: ManagedPackage,
  entry: string,
  configDir: string,
  options: UpdateOptions,
) {
  if (process.getuid?.() === 0)
    refuse("Run omnesis update as the service owner. Only APT needs sudo.");
  refuseManagedRuntime(configDir, "runtime.update", { preview: options.dryRun });
  const binding = distributionService(entry);
  if (!binding || binding.method !== install.method) refuse("Cannot verify the package launcher.");
  const supervisor = createSupervisor();
  const current = readPackageVersion(import.meta.url);
  const print = (message: string) => process.stdout.write(message + "\n");
  async function verify() {
    const record = await verifySetupOwner(configDir, binding, true);
    if (record?.phase !== "configured") refuse("Finish omnesis setup before updating.");
    await checkDistributionUnits(
      binding,
      supervisor,
      ["gateway", "collector"],
      undefined,
      configDir,
    );
    return record.role;
  }
  await verify();
  const lock = options.dryRun
    ? undefined
    : acquireUpdateLock(configDir, { owner: "omnesis update" });
  try {
    await updateServices({
      ...options,
      verify,
      print,
      current,
      method: install.method,
      supervisor,
      manager: packageManager(install, binding),
      gatewayRunning: () => gatewayRunning(configDir),
      async backupGateway() {
        const result = await takeOfflineGatewayBackup({
          configDir,
          version: current,
          env: await gatewayBackupEnvironment(configDir, supervisor),
          purpose: "pre-update",
          note: "Before package manager upgrade",
          log: { info: print, warn: print },
        });
        if (result.kind === "gateway-running")
          refuse("Stop the gateway before taking an offline backup.");
        if (result.kind === "nothing-to-copy")
          refuse("Cannot find the configured gateway database for the requested backup.");
        print("Backup saved to " + result.path);
      },
    });
  } finally {
    lock?.release();
  }
}

export async function updateServices(host: UpdateHost) {
  const { manager, current, supervisor, method } = host;
  const role = await host.verify();
  const { services, gateway } = planServices({ kind: "native", role });
  if (manager.version() !== current)
    refuse("The installed version changed. Run the installed command again.");
  if (!host.switching && !host.dryRun && (method === "apt" || method === "brew"))
    await host.confirm(
      method === "apt" ? "Refresh APT package lists with sudo?" : "Refresh the Homebrew taps?",
    );
  const { target, apply } = await manager.plan(!host.dryRun);
  const order = compareStableReleaseVersions(current, target);
  if (order === null || order > 0)
    refuse("No compatible stable upgrade. Keeping the installed version.");
  if (!host.switching && order === 0) {
    host.print(
      `No newer version in ${method}${host.dryRun ? " (without refreshing package lists)" : ""}. Installed ${current}.`,
    );
    return;
  }
  host.print(`Omnesis ${current} → ${target} via ${method}. Only running services will restart.`);
  if (host.dryRun) return;
  await host.confirm(
    `Install Omnesis ${target}${host.backup && gateway ? " after backing up the gateway" : ""}?`,
  );
  if ((await host.verify()) !== role || manager.version() !== current)
    refuse("Installation changed during confirmation. Retry.");
  const running: Component[] = [];
  for (const name of services) {
    const { state } = await supervisor.status(name);
    if (state === "running") running.push(name);
    else if (host.switching || state !== "stopped")
      refuse(
        `Cannot safely update the ${name} service (${state}). For a manual installation, stop the processes and upgrade through the package manager.`,
      );
  }
  if (host.gatewayRunning() !== running.includes("gateway"))
    refuse("The gateway lock and service state disagree. Check omnesis service status.");
  if (running.includes("gateway")) await host.prepareHealth();
  const stopped: Component[] = [];
  async function resume(version: string) {
    while (stopped.length) {
      const name = stopped[0]!;
      await supervisor.start(name);
      if (name === "gateway") await host.healthy(version);
      stopped.shift();
    }
  }
  let interrupted: UpdateSignal | undefined;
  const release = updateInterruptionRouter.claim((signal) => {
    interrupted = signal;
  });
  function checkInterrupted() {
    if (interrupted) throw new Error("Update interrupted by " + interrupted);
  }
  try {
    try {
      for (const name of running.reverse()) {
        checkInterrupted();
        await supervisor.stop(name);
        stopped.unshift(name);
      }
      if (host.gatewayRunning()) refuse("A gateway is still using this library.");
      if (host.backup && gateway) await host.backupGateway();
      checkInterrupted();
      await apply();
      // For npm this also downloads and verifies the exact new runtime as the service owner.
      if (manager.version() !== target)
        refuse("The package manager did not install the expected version.");
    } catch (error) {
      // Do not roll back a package in place or boot an unknown replacement.
      if (stopped.length) {
        try {
          if (manager.version() === current && (await host.verify()) === role)
            await resume(current);
        } finally {
          if (stopped.length)
            host.print(
              "Check the installation and service status before restarting: " + stopped.join(", "),
            );
        }
      }
      throw error;
    }
    await resume(target);
    host.print(`Installed Omnesis ${target}.`);
  } finally {
    release();
  }
}
