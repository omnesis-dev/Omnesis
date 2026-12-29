// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Loaded before any configuration module: import nothing here that reads configuration.
import { dirname } from "node:path";
import {
  desktopProfile,
  initializeDesktopEnvironment,
  initializeDesktopInterface,
} from "./environment.js";
import { DesktopLibraryFolderError } from "./generation.js";

/** Windows' code for a refusal of access, as against a folder that others can open too. */
const ACCESS_DENIED = 5;

/**
 * Selects the desktop application's folder and reads the settings file in it, for the command in
 * `args`. When the folder can't be used, the interface opens anyway and tells the owner what its
 * engine answers here, and a start at login waits for a disk that is away.
 */
export async function prepareDesktopEnvironment(args: readonly string[]): Promise<void> {
  try {
    await openDesktopEnvironment();
  } catch (error) {
    if (args[1] === "ui") initializeDesktopInterface();
    else if (args[1] === "bridge") await refuseDesktopStart(error);
    else if (args[1] === "daemon" && args.includes("--keep")) {
      const { awaitDesktopLibrary } = await import("./library-wait.js");
      if (!(await awaitDesktopLibrary(error, desktopProfile))) process.exit(0);
      await openDesktopEnvironment();
    } else throw error;
  }
}

let settingsRead = false;
/** Whether this process has read the settings file already, so that nothing reads it again. */
export const desktopSettingsRead = (): boolean => settingsRead;

async function openDesktopEnvironment(): Promise<void> {
  initializeDesktopEnvironment();
  const { DotEnvBootstrapError, loadBootstrapDotEnv } =
    await import("@omnesis/config/dotenv-bootstrap");
  try {
    loadBootstrapDotEnv();
    settingsRead = true;
  } catch (error) {
    throw error instanceof DotEnvBootstrapError ? folderProblem(error) : error;
  }
}

/** A settings file that can't be read is explained by the folder it is in. */
export function folderProblem(refusal: { path: string; cause?: unknown }): Error {
  const { path, cause } = refusal;
  if (cause instanceof Error && "nativeCode" in cause && cause.nativeCode === ACCESS_DENIED)
    return Object.assign(new Error("The settings file can't be opened", { cause }), {
      code: "EACCES",
      path,
    });
  const shared = new DesktopLibraryFolderError("shared", dirname(path), "Others can open it");
  shared.cause = cause;
  return shared;
}

async function refuseDesktopStart(error: unknown): Promise<void> {
  const { answerDesktopStartRefusal, desktopStartRefusal } = await import("./start-refusal.js");
  const reason = desktopStartRefusal(error);
  if (reason === undefined) throw error;
  process.stderr.write(`${String(error)}\n`);
  await answerDesktopStartRefusal(reason, {
    input: process.stdin,
    output: process.stdout,
    recovered: () =>
      openDesktopEnvironment().then(
        () => true,
        () => false,
      ),
  });
  process.exit(0);
}
