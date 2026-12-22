// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createSecretStore } from "@omnesis/core";
import { desktopPlatform, desktopSecretBackend } from "./platform/index.js";
import type { DesktopProfile } from "./environment.js";
import type { DesktopProtocolRequest } from "./protocol.js";

const execute = promisify(execFile);
const POLL_MS = 5_000;
/** The owner may need to look their password up. */
const PROMPT_TIMEOUT_MS = 120_000;

/** What the owner starts in the app and what reads, writes or removes the library's key. */
const unlockingCommands: ReadonlySet<DesktopProtocolRequest["command"]> = new Set([
  "prepare",
  "connect",
  "restart",
  "openPortal",
  "freshInstall",
  "remove",
  "restoreApply",
  "recoveryPrepare",
  "recoveryCommit",
]);

/** Whether the system's secret store answers now. Asking never opens an unlock prompt. */
async function available(profile: DesktopProfile): Promise<boolean> {
  const store = createSecretStore({
    configDir: profile.configDir,
    service: profile.secretService,
    backend: desktopSecretBackend,
  });
  return (await store.status()).available;
}

/**
 * The background service waits here instead of reading a locked keyring, which would put an unlock
 * prompt in front of the owner at every retry. Resolves at once where the store has no such lock.
 */
export async function waitForDesktopKeyring(
  profile: DesktopProfile,
  signal: AbortSignal,
  dependencies: { available: typeof available; pollMs: number } = { available, pollMs: POLL_MS },
): Promise<void> {
  if (!desktopPlatform.secretRecovery) return;
  while (!(await dependencies.available(profile)))
    await delay(dependencies.pollMs, undefined, { signal });
}

const lockEntry = (profile: DesktopProfile) => [
  "service",
  profile.secretService,
  "account",
  "unlock",
];

/**
 * Opens the desktop's own unlock prompt for something the owner just asked for. A refused or
 * missing keyring is left for the command itself to report.
 */
export async function unlockDesktopKeyring(
  profile: DesktopProfile,
  command: DesktopProtocolRequest["command"],
  signal: AbortSignal,
  run: (args: string[]) => Promise<void> = async (args) => {
    const operation = execute("secret-tool", args, { signal, timeout: PROMPT_TIMEOUT_MS });
    operation.child.stdin?.end("unlock\n");
    await operation;
  },
  isAvailable: typeof available = available,
): Promise<void> {
  if (!desktopPlatform.secretRecovery || !unlockingCommands.has(command)) return;
  if (await isAvailable(profile)) return;
  try {
    // Storing is the one request that prompts for a collection holding nothing of ours yet.
    const entry = lockEntry(profile);
    await run(["store", "--collection=login", "--label", "Omnesis unlock check", ...entry]);
    await run(["clear", ...entry]);
  } catch {
    signal.throwIfAborted();
  }
}
