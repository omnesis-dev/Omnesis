// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Exact source-build identity for a running process.
 *
 * A source update records its built checkout before restarting a daemon,
 * either as complete or at its durable runtime-starting boundary. The daemon
 * may claim that commit only when it started after that record was written
 * and its own module lives inside the recorded checkout.
 * This keeps a still-running old process from attesting code merely because
 * the checkout underneath it moved.
 */

import { execFileSync } from "node:child_process";
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const SOURCE_COMMIT_PATTERN = /^[0-9a-f]{40}$/u;

type BuiltSourceState = {
  version: 1;
  method: "source";
  rootDir: string;
} & (
  | { phase: "complete"; commit: string }
  | { phase: "runtime-starting"; targetCommit: string; lastCompletedCommit: string }
);

function builtSourceState(value: unknown): value is BuiltSourceState {
  if (!value || typeof value !== "object") return false;
  const state = value as Record<string, unknown>;
  return (
    state.version === 1 &&
    state.method === "source" &&
    typeof state.rootDir === "string" &&
    isAbsolute(state.rootDir) &&
    ((state.phase === "complete" &&
      typeof state.commit === "string" &&
      SOURCE_COMMIT_PATTERN.test(state.commit)) ||
      (state.phase === "runtime-starting" &&
        typeof state.targetCommit === "string" &&
        SOURCE_COMMIT_PATTERN.test(state.targetCommit) &&
        typeof state.lastCompletedCommit === "string" &&
        SOURCE_COMMIT_PATTERN.test(state.lastCompletedCommit)))
  );
}

export function runningSourceCommit(
  configDir: string,
  moduleUrl: string,
  processStartedAt: number,
): string | null {
  const path = resolve(configDir, "update-state.json");
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, "r");
    if (fstatSync(descriptor).mtimeMs >= processStartedAt) return null;
    const parsed: unknown = JSON.parse(readFileSync(descriptor, "utf8"));
    if (!builtSourceState(parsed)) return null;
    const commit = parsed.phase === "complete" ? parsed.commit : parsed.targetCommit;
    const modulePath = fileURLToPath(moduleUrl);
    const fromRoot = relative(resolve(parsed.rootDir), modulePath);
    if (
      fromRoot === "" ||
      fromRoot === ".." ||
      fromRoot.startsWith(`..${sep}`) ||
      isAbsolute(fromRoot)
    ) {
      return null;
    }
    const head = execFileSync("git", ["-C", parsed.rootDir, "rev-parse", "HEAD^{commit}"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (head !== commit) return null;
    return commit;
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}
