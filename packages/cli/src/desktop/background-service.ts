// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  atomicWriteFile,
  resolveSubprocessEntry,
  systemdEscapeArg,
  type NodeCommandInvocation,
} from "@omnesis/core";
import { defaultExecRunner, type ExecRunner } from "../service/supervisor.js";
import { systemdEnvLine } from "../service/units.js";
import { desktopDaemonListening, stopDesktopDaemon } from "./daemon-control.js";
import { desktopEnvironment, desktopLogDirectory, type DesktopProfile } from "./environment.js";
import { DESKTOP_CODE_CHANGED_EXIT } from "./installed-runtime.js";
import { desktopPlatform, desktopPlatformTestEnvironment } from "./platform/index.js";
import {
  desktopRestoreActivationArguments,
  type DesktopRestoreActivation,
} from "./restore-start-arguments.js";

/** What runs a profile's background daemon while the app is closed. */
export interface DesktopBackgroundService {
  /** Starts the daemon unless it runs, and arranges for it to start at login. */
  start(profile: DesktopProfile, activation?: DesktopRestoreActivation): Promise<void>;
  /**
   * Has everything that would start the daemon again after a failure give up. A daemon that runs
   * goes on, so this comes before it is asked to stop.
   */
  recall(profile: DesktopProfile): Promise<void>;
  /**
   * Gives up the next attempt of a daemon that keeps failing, which nothing can ask to stop
   * meanwhile. Resolves to whether nothing runs and nothing will start it before `start` does.
   */
  cancel(profile: DesktopProfile, signal: AbortSignal): Promise<boolean>;
  /** Forgets the login start. A daemon still running under it is stopped. */
  unregister(profile: DesktopProfile): Promise<void>;
}

const ACTIVATION_VARIABLE = "OMNESIS_DESKTOP_START_ARGUMENTS";
/** Longer than the daemon's own limit for draining its children. */
const STOP_TIMEOUT_SECONDS = 90;
const SETTLE_TIMEOUT_MS = 20_000;
/** Longer than an attempt takes to accept requests once it was started. */
const RECALL_SETTLE_MS = 3_000;

const daemonCommand = (...options: string[]): NodeCommandInvocation => {
  const entry = resolveSubprocessEntry("../index.ts", import.meta.url);
  return { command: entry.command, args: [...entry.args, "desktop", "daemon", ...options] };
};

/** The daemon's log beside the app's own, wherever the app that started it logs. */
export const desktopBackgroundLog = () => join(desktopLogDirectory(), "background.log");
const logEnvironment = () => ({ OMNESIS_LOG_FILE: desktopBackgroundLog() });

export const desktopUnitName = (profile: DesktopProfile): string =>
  `omnesis-${profile.instance}.service`;

export function desktopSystemdUnit(
  profile: DesktopProfile,
  command: NodeCommandInvocation = daemonCommand(),
  parent: NodeJS.ProcessEnv = process.env,
): string {
  const environment: Record<string, string> = {
    ...logEnvironment(),
    ...desktopPlatformTestEnvironment,
  };
  // The user manager may not have the variables that placed this library.
  for (const key of ["XDG_DATA_HOME", "XDG_STATE_HOME"])
    if (parent[key]) environment[key] = parent[key];
  return [
    "[Unit]",
    "Description=Omnesis library in the background",
    "Documentation=https://github.com/omnesis-dev/Omnesis",
    // Removing the application leaves this unit in the user's own folder, with nothing to run.
    `ConditionPathExists=${command.command.replace(/%/gu, "%%")}`,
    "StartLimitIntervalSec=0",
    "",
    "[Service]",
    "Type=exec",
    // Present only for the start that finishes a restore; expands to no argument otherwise.
    systemdEnvLine(ACTIVATION_VARIABLE, ""),
    `EnvironmentFile=-%t/${desktopUnitName(profile)}.start`,
    `ExecStart=${[command.command, ...command.args].map(systemdEscapeArg).join(" ")} $${ACTIVATION_VARIABLE}`,
    ...Object.entries(environment).map(([key, value]) => systemdEnvLine(key, value)),
    "UMask=0077",
    "Restart=on-failure",
    // Ending to run newly installed code is no failure, but still starts it again.
    `SuccessExitStatus=${DESKTOP_CODE_CHANGED_EXIT}`,
    `RestartForceExitStatus=${DESKTOP_CODE_CHANGED_EXIT}`,
    "RestartSec=1",
    "RestartSteps=6",
    "RestartMaxDelaySec=60",
    // The daemon drains its own children; the rest of the group is killed only if it cannot.
    "KillMode=mixed",
    `TimeoutStopSec=${STOP_TIMEOUT_SECONDS}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

interface SystemdDependencies {
  exec: ExecRunner;
  home: string;
  listening: typeof desktopDaemonListening;
  runtimeDirectory: string | undefined;
}

/** A unit of the user's own systemd manager, separate from every headless installation's. */
export class SystemdDesktopService implements DesktopBackgroundService {
  readonly #deps: SystemdDependencies;
  constructor(dependencies: Partial<SystemdDependencies> = {}) {
    this.#deps = {
      exec: defaultExecRunner,
      home: homedir(),
      listening: desktopDaemonListening,
      runtimeDirectory: process.env.XDG_RUNTIME_DIR,
      ...dependencies,
    };
  }

  async start(profile: DesktopProfile, activation?: DesktopRestoreActivation): Promise<void> {
    const unit = desktopUnitName(profile);
    const directory = this.#directory();
    const path = join(directory, unit);
    const definition = desktopSystemdUnit(profile);
    await mkdir(desktopLogDirectory(), { recursive: true, mode: 0o700 });
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if ((await readFile(path, "utf8").catch(() => null)) !== definition) {
      await atomicWriteFile(path, definition, { mode: 0o600 });
      await this.#systemctl("daemon-reload");
    }
    await this.#systemctl("enable", unit);
    if (await this.#running(profile, unit)) return;
    const start = activation && (await this.#recordActivation(unit, activation));
    try {
      // `start` would wait out the pause before the next attempt of a daemon that keeps failing, and
      // the pause would go on growing from there. An unknown unit has none to forget.
      await this.#deps.exec("systemctl", ["--user", "reset-failed", unit]);
      await this.#systemctl("restart", unit);
    } finally {
      // The unit is `Type=exec`: its command line is settled once `restart` returns.
      if (start) await rm(start, { force: true });
    }
  }

  /** The unit is the only thing that starts it, and stays off once its daemon stopped on purpose. */
  recall(): Promise<void> {
    return Promise.resolve();
  }

  async cancel(profile: DesktopProfile): Promise<boolean> {
    const unit = desktopUnitName(profile);
    // An unknown unit is refused, and just as stopped.
    await this.#deps.exec("systemctl", ["--user", "stop", unit]);
    const state = await this.#deps.exec("systemctl", ["--user", "is-active", unit]);
    return ["inactive", "failed", "unknown"].includes(state.stdout.trim());
  }

  async unregister(profile: DesktopProfile): Promise<void> {
    const unit = desktopUnitName(profile);
    const path = join(this.#directory(), unit);
    if ((await readFile(path, "utf8").catch(() => null)) === null) return;
    await this.#systemctl("disable", "--now", unit);
    await rm(path, { force: true });
    await this.#systemctl("daemon-reload");
  }

  #directory(): string {
    return join(this.#deps.home, ".config", "systemd", "user");
  }

  /** A daemon that just stopped is still active for a moment, when starting it would do nothing. */
  async #running(profile: DesktopProfile, unit: string): Promise<boolean> {
    const deadline = Date.now() + SETTLE_TIMEOUT_MS;
    for (;;) {
      const state = await this.#deps.exec("systemctl", ["--user", "is-active", unit]);
      if (!["active", "deactivating"].includes(state.stdout.trim())) return false;
      if (await this.#deps.listening(profile)) return true;
      if (Date.now() >= deadline)
        throw new Error("The background service is neither ready nor stopped");
      await delay(100);
    }
  }

  async #recordActivation(unit: string, activation: DesktopRestoreActivation): Promise<string> {
    if (!this.#deps.runtimeDirectory) throw new Error("The user session has no runtime directory");
    const path = join(this.#deps.runtimeDirectory, `${unit}.start`);
    // systemd unquotes twice, reading this file and splitting the variable into arguments. The
    // arguments are identifiers in JSON, which never holds a single quote.
    const words = desktopRestoreActivationArguments(activation).map((word) => `'${word}'`);
    await atomicWriteFile(path, `${ACTIVATION_VARIABLE}=${JSON.stringify(words.join(" "))}\n`, {
      mode: 0o600,
    });
    return path;
  }

  async #systemctl(...args: string[]): Promise<void> {
    const result = await this.#deps.exec("systemctl", ["--user", ...args]);
    if (result.code !== 0)
      throw new Error(
        `systemctl --user ${args[0]} failed: ${result.stderr.trim() || `exit ${result.code}`}`,
      );
  }
}

/** Starts a keeper process, which outlives the app and restarts the daemon when it fails. */
export async function startDesktopKeeper(
  profile: DesktopProfile,
  activation?: DesktopRestoreActivation,
): Promise<void> {
  const command = daemonCommand("--keep", ...desktopRestoreActivationArguments(activation));
  await mkdir(desktopLogDirectory(), { recursive: true, mode: 0o700 });
  const child = spawn(command.command, command.args, {
    env: { ...desktopEnvironment(profile), ...logEnvironment() },
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  child.unref();
}

const keeperRecallPath = (profile: DesktopProfile) =>
  join(profile.configDir, "runtime-owner", "keeper-recall");

/** Names the latest recall of the profile's keepers; one that finds another name gives up. */
export async function desktopKeeperRecall(profile: DesktopProfile): Promise<string | null> {
  return readFile(keeperRecallPath(profile), "utf8").catch(() => null);
}

const RETRIES_ONLY = "retries:";

// See #2525. Leave the control channel open while the app asks the running daemon to drain.
export function desktopKeeperCancelsStart(recall: string | null): boolean {
  return !recall?.startsWith(RETRIES_ONLY);
}

/** Every change prevents a retry. Only cancel asks a keeper to stop a child still starting. */
async function recallDesktopKeepers(
  profile: DesktopProfile,
  scope: "retries" | "cancel",
): Promise<boolean> {
  const path = keeperRecallPath(profile);
  try {
    await mkdir(dirname(path), { mode: 0o700 });
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT") return false;
    if (code !== "EEXIST") throw error;
  }
  const name = scope === "retries" ? RETRIES_ONLY + randomUUID() : randomUUID();
  await atomicWriteFile(path, name, { mode: 0o600 });
  return true;
}

/** Recalls every keeper, and stops an attempt that began before it could notice. */
export async function cancelDesktopKeepers(
  profile: DesktopProfile,
  signal: AbortSignal,
  stop: typeof stopDesktopDaemon = stopDesktopDaemon,
  settleMs = RECALL_SETTLE_MS,
): Promise<boolean> {
  if (!(await recallDesktopKeepers(profile, "cancel"))) return true;
  const deadline = Date.now() + settleMs;
  while (Date.now() < deadline) {
    if (await stop(profile, signal)) return true;
    await delay(250, undefined, { signal });
  }
  return true;
}

/** A session without systemd: the daemon outlives the app but starts again only with it. */
export class DetachedDesktopService implements DesktopBackgroundService {
  constructor(private readonly keeper: typeof startDesktopKeeper = startDesktopKeeper) {}
  start(profile: DesktopProfile, activation?: DesktopRestoreActivation): Promise<void> {
    return this.keeper(profile, activation);
  }
  async recall(profile: DesktopProfile): Promise<void> {
    await recallDesktopKeepers(profile, "retries");
  }
  cancel(profile: DesktopProfile, signal: AbortSignal): Promise<boolean> {
    return cancelDesktopKeepers(profile, signal);
  }
  unregister(): Promise<void> {
    return Promise.resolve();
  }
}

const RUN_KEY = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`;
/** Windows ignores a longer `Run` entry. */
const RUN_COMMAND_LIMIT = 260;

/** Of an installed application: starts the bundled daemon command without a window. */
const BACKGROUND_PROGRAM = "omnesis-background.exe";

/**
 * An installed application has a program of its own, so Windows lists the entry as Omnesis. A
 * checkout goes through the console host, which opens no window, unlike `node.exe` itself.
 */
export function windowsLoginCommand(
  systemRoot: string,
  command: NodeCommandInvocation,
  exists: (path: string) => boolean = existsSync,
): string {
  const own = win32.join(win32.dirname(command.command), BACKGROUND_PROGRAM);
  const words = exists(own)
    ? [own]
    : [
        win32.join(systemRoot, "System32", "conhost.exe"),
        "--headless",
        command.command,
        ...command.args,
      ];
  const line = words
    .map((value) => {
      if (/["\r\n]/u.test(value)) throw new Error("The application path cannot start at login");
      return /[\s&()^;,]/u.test(value) ? `"${value}"` : value;
    })
    .join(" ");
  if (line.length > RUN_COMMAND_LIMIT)
    throw new Error("The application folder's path is too long to start Omnesis at login");
  return line;
}

interface WindowsDependencies {
  exec: ExecRunner;
  keeper: typeof startDesktopKeeper;
  systemRoot: string;
  command(): NodeCommandInvocation;
}

/** The signed-in user's `Run` key; no scheduled task, service or administrator right is needed. */
export class WindowsDesktopService implements DesktopBackgroundService {
  readonly #deps: WindowsDependencies;
  constructor(dependencies: Partial<WindowsDependencies> = {}) {
    this.#deps = {
      exec: defaultExecRunner,
      keeper: startDesktopKeeper,
      systemRoot: process.env.SystemRoot ?? String.raw`C:\Windows`,
      command: () => daemonCommand("--keep"),
      ...dependencies,
    };
  }

  async start(profile: DesktopProfile, activation?: DesktopRestoreActivation): Promise<void> {
    const command = windowsLoginCommand(this.#deps.systemRoot, this.#deps.command());
    const name = ["/v", this.#valueName(profile)];
    const result = await this.#reg("add", RUN_KEY, ...name, "/t", "REG_SZ", "/d", command, "/f");
    if (result.code !== 0) throw new Error("Windows did not accept the start at login");
    await this.#deps.keeper(profile, activation);
  }

  async recall(profile: DesktopProfile): Promise<void> {
    await recallDesktopKeepers(profile, "retries");
  }

  cancel(profile: DesktopProfile, signal: AbortSignal): Promise<boolean> {
    return cancelDesktopKeepers(profile, signal);
  }

  async unregister(profile: DesktopProfile): Promise<void> {
    const name = ["/v", this.#valueName(profile)];
    if ((await this.#reg("query", RUN_KEY, ...name)).code !== 0) return;
    const result = await this.#reg("delete", RUN_KEY, ...name, "/f");
    if (result.code !== 0) throw new Error("Windows still starts Omnesis at login. Retry.");
  }

  #valueName(profile: DesktopProfile): string {
    return `Omnesis ${profile.instance}`;
  }
  #reg(...args: string[]) {
    return this.#deps.exec(win32.join(this.#deps.systemRoot, "System32", "reg.exe"), args);
  }
}

/**
 * The user's systemd manager, when it manages this home folder. A process given another `HOME`
 * still reaches the account's one manager, which must not learn of a library it cannot place.
 */
async function systemdAvailable(exec: ExecRunner = defaultExecRunner): Promise<boolean> {
  if (homedir() !== userInfo().homedir) return false;
  return (await exec("systemctl", ["--user", "show-environment"])).code === 0;
}

/** Null where the signed native app owns the background process. */
export async function desktopBackgroundService(): Promise<DesktopBackgroundService | null> {
  switch (desktopPlatform.name) {
    case "macos":
      return null;
    case "linux":
      return (await systemdAvailable())
        ? new SystemdDesktopService()
        : new DetachedDesktopService();
    case "windows":
      return new WindowsDesktopService();
  }
}

/** After this the daemon no longer starts with the user's session. */
export async function unregisterDesktopBackgroundService(profile: DesktopProfile): Promise<void> {
  await (await desktopBackgroundService())?.unregister(profile);
}
