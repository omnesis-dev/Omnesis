// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { createLogger, createSecretStore } from "@omnesis/core";
import { desktopPlatform, desktopSecretBackend } from "./platform/index.js";
import type { DesktopProfile } from "./environment.js";
import type { DesktopProtocolRequest } from "./protocol.js";

const log = createLogger("cli:desktop:keyring");
const execute = promisify(execFile);
const POLL_MS = 5_000;
/** The owner may need to look their password up. */
const PROMPT_TIMEOUT_MS = 120_000;

/** What the owner starts in the app and what reads, writes or removes the library's key. */
const unlockingCommands: ReadonlySet<DesktopProtocolRequest["command"]> = new Set([
  "unlock",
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

/** Whether the library's key is behind a keyring the owner has to unlock. */
export async function desktopKeyringLocked(profile: DesktopProfile): Promise<boolean> {
  return desktopPlatform.secretRecovery !== undefined && !(await available(profile));
}

const lockEntry = (profile: DesktopProfile) => [
  "service",
  profile.secretService,
  "account",
  "unlock",
];

/** Storing is the one request that prompts for a collection holding nothing of ours yet. */
async function promptToUnlock(
  profile: DesktopProfile,
  signal: AbortSignal,
  run: (args: string[], signal: AbortSignal) => Promise<void> = secretTool,
): Promise<void> {
  const entry = lockEntry(profile);
  await run(["store", "--collection=login", "--label", "Omnesis unlock check", ...entry], signal);
  await run(["clear", ...entry], signal);
}

async function secretTool(args: string[], signal: AbortSignal): Promise<void> {
  const operation = execute("secret-tool", args, { signal, timeout: PROMPT_TIMEOUT_MS });
  // A child that ends before it reads is reported by its exit, not by the broken pipe.
  operation.child.stdin?.on("error", () => {});
  operation.child.stdin?.end("unlock\n");
  await operation;
}

/** A prompt can only appear once the desktop is up; a console or SSH session never has one. */
async function desktopShown(): Promise<boolean> {
  try {
    await execute("systemctl", ["--user", "--quiet", "is-active", "graphical-session.target"]);
    return true;
  } catch {
    return false;
  }
}

/** True once per sign-in: the runtime directory lasts exactly as long as the owner's session. */
async function claimPrompt(profile: DesktopProfile): Promise<boolean> {
  const directory = process.env.XDG_RUNTIME_DIR;
  if (!directory) return false;
  try {
    const marker = await open(join(directory, `omnesis-unlock-${profile.instance}`), "wx", 0o600);
    await marker.close();
    return true;
  } catch {
    return false;
  }
}

interface WaitDependencies {
  available: typeof available;
  desktopShown(): Promise<boolean>;
  claimPrompt(profile: DesktopProfile): Promise<boolean>;
  prompt(profile: DesktopProfile, signal: AbortSignal): Promise<void>;
  pollMs: number;
}
const waitDefaults: WaitDependencies = {
  available,
  desktopShown,
  claimPrompt,
  prompt: promptToUnlock,
  pollMs: POLL_MS,
};

/**
 * The background service waits here instead of reading a locked keyring, which would put an unlock
 * prompt in front of the owner at every retry. Signing in with a password opens the keyring;
 * automatic and fingerprint sign-in leave it locked, so the owner is asked once per sign-in.
 * Resolves at once where the store has no such lock.
 */
export async function waitForDesktopKeyring(
  profile: DesktopProfile,
  signal: AbortSignal,
  overrides: Partial<WaitDependencies> = {},
): Promise<void> {
  if (!desktopPlatform.secretRecovery) return;
  const deps = { ...waitDefaults, ...overrides };
  if (await deps.available(profile)) return;
  log.warn("The login keyring is locked; the library starts once it is unlocked");
  do {
    await delay(deps.pollMs, undefined, { signal });
    if (await deps.available(profile)) break;
    if ((await deps.desktopShown()) && (await deps.claimPrompt(profile)))
      await deps.prompt(profile, signal).catch(() => {
        signal.throwIfAborted();
        log.warn("The login keyring was not unlocked; it can be unlocked in Omnesis");
      });
  } while (!(await deps.available(profile)));
  log.info("The login keyring is unlocked");
}

/**
 * Opens the desktop's own unlock prompt for something the owner just asked for. A refused or
 * missing keyring is left for the command itself to report.
 */
export async function unlockDesktopKeyring(
  profile: DesktopProfile,
  command: DesktopProtocolRequest["command"],
  signal: AbortSignal,
  run?: (args: string[]) => Promise<void>,
  isAvailable: typeof available = available,
): Promise<void> {
  if (!desktopPlatform.secretRecovery || !unlockingCommands.has(command)) return;
  if (await isAvailable(profile)) return;
  try {
    await promptToUnlock(profile, signal, run);
  } catch {
    signal.throwIfAborted();
  }
}
