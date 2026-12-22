// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import {
  managedDesktopBackgroundStartInvocation,
  resolveSubprocessEntry,
  spawnOwnedChildProcess,
} from "@omnesis/core";
import { desktopBackgroundService } from "./background-service.js";
import { stopDesktopDaemon } from "./daemon-control.js";
import { desktopComponentLog, desktopEnvironment, type DesktopProfile } from "./environment.js";
import {
  desktopRestoreActivationArguments,
  type DesktopRestoreActivation,
} from "./restore-start-arguments.js";

/**
 * Stops the daemon, or gives up its next attempt when it keeps failing and none runs now. Resolves
 * to whether nothing runs any more, which only the native app can tell where it owns the daemon.
 */
export async function stopDesktopBackgroundDaemon(
  profile: DesktopProfile,
  signal: AbortSignal,
  dependencies: { service?: typeof desktopBackgroundService; stop?: typeof stopDesktopDaemon } = {},
): Promise<boolean> {
  const service = await (dependencies.service ?? desktopBackgroundService)();
  // Another keeper may be waiting for its next attempt while this daemon runs.
  await service?.recall(profile);
  if (await (dependencies.stop ?? stopDesktopDaemon)(profile, signal)) return true;
  return (await service?.cancel(profile, signal)) ?? false;
}

/** Native managed failure is terminal; only the explicit source adapter may detach Node. */
export async function startDesktopBackgroundDaemon(
  profile: DesktopProfile,
  activation?: DesktopRestoreActivation,
  signal?: AbortSignal,
  dependencies: {
    service?: typeof desktopBackgroundService;
    invocation?: typeof managedDesktopBackgroundStartInvocation;
    owned?: typeof spawnOwnedChildProcess;
    sourceSpawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  } = {},
): Promise<void> {
  signal?.throwIfAborted();
  const service = await (dependencies.service ?? desktopBackgroundService)();
  if (service) return service.start(profile, activation);
  const invocation = (dependencies.invocation ?? managedDesktopBackgroundStartInvocation)(
    profile,
    activation,
    import.meta.url,
  );
  const env = desktopEnvironment(profile);
  if (invocation) {
    const owner = (dependencies.owned ?? spawnOwnedChildProcess)(
      invocation.command,
      invocation.args,
      { env },
    );
    const active = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(90000)]);
    const stop = () => {
      void owner.stop().catch(() => undefined);
    };
    let exit: number | null = null;
    owner.child.once("exit", (code) => {
      exit = code;
    });
    owner.child.stdout?.resume();
    owner.child.stderr?.resume();
    owner.child.stdin?.end();
    active.addEventListener("abort", stop, { once: true });
    try {
      if (active.aborted) stop();
      await owner.ready;
      await owner.joined;
      active.throwIfAborted();
      if (exit !== 0) throw new Error("The native background app could not confirm owned startup");
    } finally {
      active.removeEventListener("abort", stop);
      if (!owner.joinedConfirmed) await owner.stop();
    }
    return;
  }
  const entry = resolveSubprocessEntry("../index.ts", import.meta.url);
  const child = (dependencies.sourceSpawn ?? spawn)(
    entry.command,
    [...entry.args, "desktop", "daemon", ...desktopRestoreActivationArguments(activation)],
    // Its output is discarded, so it logs where the native background app
    // would: beside this process's private log, when this process has one.
    { env: { ...env, ...desktopComponentLog("background") }, detached: true, stdio: "ignore" },
  );
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  child.unref();
}
