// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";
import { acquireUpdateLock, readPackageVersion } from "@omnesis/core";
import { type InstallMethod } from "@omnesis/core/release-check";
import { refuseManagedRuntime } from "../managed-refusal.js";
import {
  checkDistributionUnits,
  distributionService,
  verifySetupOwner,
} from "../service/distribution.js";
import { rebindServiceExecutable } from "../service/rebind.js";
import { createSupervisor } from "../service/supervisor.js";
import { COMPONENT_ARGV } from "../service/types.js";
import { escapeXml, SERVICE_BASE_PATH, systemdEnvLine } from "../service/units.js";
import { SETUP_RECORD } from "../setup/journal.js";
import { withSetupLease, type HeadlessRole } from "../setup/plan.js";
import { assertCompletedSourceState, assertServiceDefinition } from "./package-migration-plan.js";
import { commitSwitch, edit, checkRecovery, type Edit } from "./method-files.js";
import { UPDATE_STATE_FILE } from "./detect.js";
import { gatewayRunning, takeOfflineGatewayBackup } from "./host-state.js";
import { updateServices, type UpdateOptions } from "./managed-update.js";
import {
  launcherVersion,
  inspectTarget,
  refuseSwitch,
  sourceBin,
  sourceRoot,
  sourceProof,
  type Method,
} from "./method-target.js";
import {
  captureOwnedSourceLauncher,
  captureOptionalRegularFile,
} from "./package-migration-files.js";
import {
  serviceStoreEnvironment,
  serviceInvocation,
  serviceNodeSelection,
} from "./service-definitions.js";

type Platform = "linux" | "darwin";
type Component = "gateway" | "collector";

export function rebindUnit(
  platform: Platform,
  component: Component,
  content: string,
  config: string,
  from: string,
  to: string,
  nodeBinDir: string,
) {
  const invocation = serviceInvocation(platform, content);
  const path = serviceNodeSelection(platform, content)?.path;
  if (
    !invocation ||
    invocation.configDir !== config ||
    invocation.instance !== undefined ||
    !isDeepStrictEqual(invocation.exec, [from, ...COMPONENT_ARGV[component]]) ||
    !path?.endsWith(":" + SERVICE_BASE_PATH) ||
    path.slice(0, -SERVICE_BASE_PATH.length - 1).includes(":")
  )
    refuseSwitch(`Cannot safely rebind a custom or unrelated ${component} service.`);
  const exec = rebindServiceExecutable(platform, content, from, to);
  const render = (value: string) =>
    platform === "linux"
      ? systemdEnvLine("PATH", value)
      : `<key>PATH</key>\n      <string>${escapeXml(value)}</string>`;
  const parts = exec.split(render(path));
  if (parts.length !== 2) refuseSwitch("Cannot safely replace the service PATH.");
  const next = nodeBinDir + ":" + SERVICE_BASE_PATH;
  const result = parts.join(render(next));
  if (
    serviceNodeSelection(platform, result)?.path !== next ||
    serviceInvocation(platform, result)?.exec[0] !== to
  )
    refuseSwitch("Cannot verify the new service definition.");
  return result;
}

export async function switchMethod(
  install: InstallMethod,
  entry: string,
  config: string,
  method: Method,
  specified: string | undefined,
  options: UpdateOptions,
) {
  if (process.getuid?.() === 0) refuseSwitch("Switch methods as the service owner.");
  const current = readPackageVersion(import.meta.url);
  const binding = distributionService(entry);
  if (install.method !== "source" && !binding)
    refuseSwitch("Switching requires an installer-managed source release or headless package.");
  const from = binding?.command ?? sourceBin();
  const supervisor = createSupervisor();
  const print = (line: string) => process.stdout.write(line + "\n");
  async function plan() {
    refuseManagedRuntime(config, "runtime.update", { preview: options.dryRun });
    if (["install-method", "docker-compose.yml"].some((name) => existsSync(join(config, name))))
      refuseSwitch("Use the original installer for this profile.");
    const prior = await verifySetupOwner(config, binding, !!binding);
    if (
      prior &&
      (prior.phase !== "configured" || prior.method !== install.method || prior.launcher !== from)
    )
      refuseSwitch("Finish setup with the original installer.");
    if (install.method === "source") sourceProof(from, config, current, install.rootDir);
    await checkDistributionUnits(binding, supervisor, ["gateway", "collector"], undefined, config);
    const target = inspectTarget(method, config, current, install, specified);
    let storeEnv: NodeJS.ProcessEnv = {};
    const units: Component[] = [];
    const edits: Edit[] = [];
    for (const name of ["gateway", "collector"] as const) {
      const path = supervisor.unitPath(name);
      if (lstatSync(path + ".d", { throwIfNoEntry: false }))
        refuseSwitch("Remove service overrides before switching.");
      const change = edit(path, "");
      if (!change.before) continue;
      await assertServiceDefinition(name, path, null, { supervisor, configDir: config });
      change.after = rebindUnit(
        supervisor.platform,
        name,
        change.before.content,
        config,
        from,
        target.command,
        target.nodeBinDir,
      );
      if (name === "gateway")
        storeEnv = serviceStoreEnvironment(
          supervisor.platform,
          change.before.content,
          captureOptionalRegularFile(join(config, ".env"))?.content ?? "",
        );
      edits.push(change);
      units.push(name);
    }
    const role: HeadlessRole | undefined = units.length === 2 ? "both" : units[0];
    if (!role || (prior && role !== prior.role))
      refuseSwitch("Cannot verify all installed services. Check omnesis service status.");
    if (target.source) {
      const { rootDir, commit, launcher } = target.source;
      const wrapper = edit(target.command, launcher.content, 0o755);
      if (wrapper.before && wrapper.before.content !== launcher.content) {
        const old = sourceRoot(wrapper.before.content);
        captureOwnedSourceLauncher(target.command, old, config, homedir());
        assertCompletedSourceState(
          config,
          old,
          execFileSync("git", ["rev-parse", "HEAD"], { cwd: old, encoding: "utf8" }).trim(),
        );
      }
      if (wrapper.before?.content !== launcher.content) edits.push(wrapper);
      edits.push(
        edit(
          join(config, UPDATE_STATE_FILE),
          JSON.stringify({ version: 1, method: "source", phase: "complete", rootDir, commit }) +
            "\n",
        ),
      );
    }
    edits.push(
      edit(
        join(config, SETUP_RECORD),
        JSON.stringify({
          format: 1,
          phase: "configured",
          role,
          method: target.method,
          launcher: target.command,
        }) + "\n",
      ),
    );
    return { edits, role, target, storeEnv };
  }
  async function run() {
    checkRecovery(config);
    const original = await plan();
    const { target, role } = original;
    let applied = false;
    const verify = async () => {
      if (!isDeepStrictEqual(original, await plan()))
        refuseSwitch("The installation changed. Retry with the original command.");
      return role;
    };
    print(
      `Switch ${install.method} → ${method} (${role}). Use ${target.command} after the switch. Previous files will remain installed.`,
    );
    await updateServices({
      ...options,
      backup: true,
      prepareHealth: async () => {
        await options.prepareHealth();
        await options.healthy(current);
      },
      current,
      method: target.method,
      verify,
      print,
      supervisor: {
        status: (component) => supervisor.status(component),
        stop: (component) => supervisor.stop(component),
        start: async (component) => {
          if (!applied) return supervisor.start(component);
          await supervisor.reload(component);
          if ((await supervisor.status(component)).state !== "running")
            refuseSwitch(`Check the ${component} service after switching.`);
        },
      },
      gatewayRunning: () => gatewayRunning(config),
      backupGateway: async () => {
        const result = await takeOfflineGatewayBackup({
          configDir: config,
          version: current,
          purpose: "pre-update",
          env: original.storeEnv,
          note: "Before switching installation method",
          log: { info: print, warn: print },
        });
        if (result.kind !== "copied")
          refuseSwitch("Cannot make a complete offline gateway backup.");
        print("Backup saved to " + result.path);
      },
      manager: {
        version: () =>
          applied
            ? launcherVersion(target.command, config, target.nodeBinDir)
            : launcherVersion(from, config, binding?.nodeBinDir ?? dirname(process.execPath)),
        plan: () =>
          Promise.resolve({
            target: target.version,
            apply: async () => {
              await verify();
              if (target.source)
                mkdirSync(dirname(target.command), { recursive: true, mode: 0o700 });
              commitSwitch(config, original.edits, current, target.version);
              applied = true;
            },
          }),
      },
      switching: true,
    });
  }
  if (options.dryRun) return run();
  return withSetupLease(
    config,
    (dir) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const path of [dir, config]) {
        const stat = lstatSync(path);
        if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)
          refuseSwitch("Use private, owned setup directories.");
      }
      return Promise.resolve();
    },
    async () => {
      const lock = acquireUpdateLock(config, { owner: "omnesis update --method" });
      try {
        await run();
      } finally {
        lock.release();
      }
    },
  );
}
