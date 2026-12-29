// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, type ChildProcess } from "node:child_process";
import { sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createLogger, resolveSubprocessEntry, setLogFile } from "@omnesis/core";
import {
  desktopBackgroundLog,
  desktopKeeperRecall,
  startDesktopKeeper,
} from "./background-service.js";
import { DESKTOP_CODE_CHANGED_EXIT } from "./installed-runtime.js";
import { requestDesktopChildStop } from "./parent-lifetime.js";
import {
  desktopRestoreActivationArguments,
  type DesktopRestoreActivation,
} from "./restore-start-arguments.js";
import { DesktopLibraryFolderError } from "./generation.js";
import type { DesktopProfile } from "./environment.js";

const log = createLogger("cli:desktop:keeper");
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 60_000;
const STABLE_MS = 60_000;
const STOP_TIMEOUT_MS = 75_000;
const RECALL_CHECK_MS = 1_000;
const FOLDER_CHECK_MS = 5_000;

interface KeeperDependencies {
  spawn(activation?: DesktopRestoreActivation): ChildProcess;
  relaunch: typeof startDesktopKeeper;
  recall: typeof desktopKeeperRecall;
  recallCheckMs: number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  now(): number;
}
const defaults: KeeperDependencies = {
  spawn: (activation) => {
    const entry = resolveSubprocessEntry("../index.ts", import.meta.url);
    return spawn(
      entry.command,
      [...entry.args, "desktop", "daemon", ...desktopRestoreActivationArguments(activation)],
      // The channel ends the daemon with its keeper; on Windows the process job does so as well.
      { env: process.env, stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true },
    );
  },
  relaunch: startDesktopKeeper,
  recall: desktopKeeperRecall,
  recallCheckMs: RECALL_CHECK_MS,
  sleep: async (ms, signal) => {
    await delay(ms, undefined, { signal });
  },
  now: Date.now,
};

/**
 * Runs the daemon until it stops on purpose, restarting it with a growing wait when it fails and
 * nobody recalled it meanwhile.
 * After new application code was installed, a keeper from that code replaces this one.
 */
export async function keepDesktopDaemon(
  profile: DesktopProfile,
  options: { signal: AbortSignal; activation?: DesktopRestoreActivation },
  overrides: Partial<KeeperDependencies> = {},
): Promise<void> {
  const deps = { ...defaults, ...overrides };
  let attempt = 0;
  let activation = options.activation;
  const recall = await deps.recall(profile);
  while (!options.signal.aborted) {
    const started = deps.now();
    const recalled = new AbortController();
    const ended = new AbortController();
    const recalling = watchRecall(profile, recall, deps, ended.signal, () => recalled.abort());
    const stop = AbortSignal.any([options.signal, recalled.signal]);
    const code = await runOnce(deps.spawn(activation), stop);
    ended.abort();
    await recalling;
    activation = undefined;
    if (code === 0 || stop.aborted) return;
    if (code === DESKTOP_CODE_CHANGED_EXIT) {
      await deps.relaunch(profile);
      return;
    }
    if (deps.now() - started >= STABLE_MS) attempt = 0;
    const wait = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(attempt++, 6));
    log.warn(`Background service ended (${code ?? "no exit code"}); starting it in ${wait} ms`);
    await deps.sleep(wait, options.signal).catch(() => undefined);
    if ((await deps.recall(profile)) !== recall) return;
  }
}

/** A daemon that is still starting cannot be asked to stop, so its keeper looks for a recall. */
async function watchRecall(
  profile: DesktopProfile,
  known: string | null,
  deps: Pick<KeeperDependencies, "recall" | "recallCheckMs">,
  ended: AbortSignal,
  onRecall: () => void,
): Promise<void> {
  for (let waited = 0; waited < STABLE_MS; waited += deps.recallCheckMs) {
    await delay(deps.recallCheckMs, undefined, { signal: ended }).catch(() => undefined);
    if (ended.aborted) return;
    if ((await deps.recall(profile)) !== known) return onRecall();
  }
}

function runOnce(child: ChildProcess, signal: AbortSignal): Promise<number | null> {
  return new Promise((resolve) => {
    let deadline: NodeJS.Timeout | undefined;
    const stop = () => {
      requestDesktopChildStop(child);
      deadline = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
    };
    const settle = (code: number | null) => {
      signal.removeEventListener("abort", stop);
      clearTimeout(deadline);
      resolve(code);
    };
    child.once("error", () => {
      if (child.pid === undefined) settle(null);
    });
    child.once("exit", settle);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}

/**
 * A disk can appear well after the login that starts this process, so a library that is away is
 * waited for. Another library, or none, in its place has its own start: undefined.
 */
export async function awaitDesktopLibrary(
  find: () => DesktopProfile,
  signal: AbortSignal,
  sleep: KeeperDependencies["sleep"] = defaults.sleep,
): Promise<DesktopProfile | undefined> {
  let away: string | undefined;
  while (!signal.aborted) {
    try {
      const profile = find();
      return away === undefined || profile.configDir.startsWith(away + sep) ? profile : undefined;
    } catch (error) {
      if (!(error instanceof DesktopLibraryFolderError) || error.reason !== "away") throw error;
      if (away === undefined) log.warn("The library's folder is away; waiting for it");
      else if (away !== error.folder) return undefined;
      away = error.folder;
    }
    await sleep(FOLDER_CHECK_MS, signal).catch(() => undefined);
  }
  return undefined;
}

/** Runs in the background process the app or the login starts. */
export async function runDesktopKeeperEntry(
  find: () => DesktopProfile,
  activation?: DesktopRestoreActivation,
  overrides: Partial<KeeperDependencies> = {},
): Promise<void> {
  // A start at login names no log. The daemon inherits this one.
  process.env.OMNESIS_LOG_FILE = desktopBackgroundLog();
  setLogFile(process.env.OMNESIS_LOG_FILE);
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    const profile = await awaitDesktopLibrary(find, stop.signal, overrides.sleep);
    if (profile) await keepDesktopDaemon(profile, { signal: stop.signal, activation }, overrides);
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
