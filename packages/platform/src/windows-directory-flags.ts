// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { privateFileInvocation, privateFileResultBytes } from "./windows-private-file-operation.js";
import { runWindowsOwnedProcess } from "./windows-owned-process.js";

/** Names Windows treats specially in one folder. */
export interface WindowsDirectoryFlags {
  /** Files and folders with the Hidden attribute. */
  hidden: ReadonlySet<string>;
  /** Files whose bytes a cloud or archive service fetches when something reads them. */
  onlineOnly: ReadonlySet<string>;
}

/** Folders one worker lists; it bounds what a request and its answer hold. */
const FOLDERS_PER_REQUEST = 500;
const REQUEST_TIMEOUT_MS = 120_000;

const isNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((name) => typeof name === "string");

export function windowsDirectoryFlagsResult(
  bytes: Buffer,
  expected: number,
): Array<WindowsDirectoryFlags | null> {
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (!Array.isArray(value) || value.length !== expected)
    throw new Error("Windows described the folders in an unknown way");
  return value.map((entry: unknown) => {
    const { error, hidden, onlineOnly } = (entry ?? {}) as Record<string, unknown>;
    if (typeof error === "number") return null;
    if (!isNames(hidden) || !isNames(onlineOnly))
      throw new Error("Windows described the folders in an unknown way");
    return { hidden: new Set(hidden), onlineOnly: new Set(onlineOnly) };
  });
}

/**
 * The hidden and online-only entries of each folder, without opening any of
 * them. A folder that could not be listed is null.
 */
export async function readWindowsDirectoryFlags(
  folders: readonly string[],
): Promise<Map<string, WindowsDirectoryFlags | null>> {
  const flags = new Map<string, WindowsDirectoryFlags | null>();
  for (let start = 0; start < folders.length; start += FOLDERS_PER_REQUEST) {
    const paths = folders.slice(start, start + FOLDERS_PER_REQUEST);
    const run = privateFileInvocation(
      { action: "directory-flags", paths },
      undefined,
      true,
      REQUEST_TIMEOUT_MS,
    );
    const listed = windowsDirectoryFlagsResult(
      privateFileResultBytes(
        await runWindowsOwnedProcess(run, run.input, { timeoutMs: run.timeoutMs }),
      ),
      paths.length,
    );
    paths.forEach((path, index) => flags.set(path, listed[index]!));
  }
  return flags;
}
