// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** `EX_TEMPFAIL`: the daemon ended so that it can start again from newly installed code. */
export const DESKTOP_CODE_CHANGED_EXIT = 75;
const MANIFEST = "desktop-runtime.json";
const MAX_BYTES = 1024 * 1024;
const POLL_MS = 15_000;

/**
 * Names the code an installer placed beside the runtime's Node binary: the digest of the manifest
 * every packaged build writes with its own build identity. Null without a manifest.
 */
export function installedDesktopEpoch(executable: string = process.execPath): string | null {
  let file: number;
  try {
    file = openSync(join(dirname(executable), MANIFEST), "r");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
  try {
    const info = fstatSync(file);
    if (!info.isFile() || info.size === 0 || info.size > MAX_BYTES)
      throw new Error("The installed runtime manifest is invalid");
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } finally {
    closeSync(file);
  }
}

let captured: string | null | undefined;
/** The code this process runs, which an installer may replace on disk at any time. */
export function runningDesktopEpoch(): string | null {
  if (captured === undefined) captured = installedDesktopEpoch();
  return captured;
}

/**
 * Whether an installer replaced or removed the code this process runs. Such a process describes
 * itself with files of another version, so it may neither take a library over nor speak for the
 * installed application.
 */
export function desktopRuntimeReplaced(
  running: string | null = runningDesktopEpoch(),
  read: () => string | null = () => installedDesktopEpoch(),
): boolean {
  if (running === null) return false;
  try {
    return read() !== running;
  } catch {
    return true;
  }
}

/**
 * Resolves once other code, or none, has stayed in the runtime folder for two looks in a row, so a
 * half-written installation is not taken for a finished one.
 */
export async function watchInstalledRuntime(
  signal: AbortSignal,
  dependencies: { running?: string | null; read?: () => string | null; pollMs?: number } = {},
): Promise<"replaced" | "removed"> {
  const running = dependencies.running === undefined ? runningDesktopEpoch() : dependencies.running;
  const read = dependencies.read ?? (() => installedDesktopEpoch());
  let previous: string | null = running;
  for (;;) {
    await delay(dependencies.pollMs ?? POLL_MS, undefined, { signal });
    let current: string | null;
    try {
      current = read();
    } catch {
      continue;
    }
    if (current !== running && current === previous)
      return current === null ? "removed" : "replaced";
    previous = current;
  }
}
