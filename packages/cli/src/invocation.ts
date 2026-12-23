// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Whether these arguments start a process that runs until it is stopped, rather than a command
 * that does one thing and exits. Such a process handles its own signals.
 */
export function runsUntilStopped(args: readonly string[]): boolean {
  return (
    (args[0] === "gateway" && args[1] === "serve") ||
    (args[0] === "collector" && args[1] === "run") ||
    args[0] === "desktop"
  );
}
