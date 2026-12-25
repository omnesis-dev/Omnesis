// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { accessSync, constants } from "node:fs";

const SHELL = "/bin/sh";
/** What `process.getActiveResourcesInfo()` calls a pending `dns.lookup()`. */
const LOOKUP = "GetAddrInfoReqWrap";

/** The parts of the process this exit uses. */
export type ExitingProcess = Pick<
  NodeJS.Process,
  "emit" | "execve" | "exit" | "getActiveResourcesInfo"
>;

/**
 * Ends a process that has closed everything it owns.
 *
 * `process.exit()` joins the threads that run blocking work. A name lookup runs on one of them, in
 * the system resolver, and nothing can cancel it: aborting the request that needed the name leaves
 * the lookup running. On a network that drops packets it lasts 20 seconds or more, and lookups
 * queue behind each other. Replacing the process image ends those threads at once and keeps the
 * process id and the exit code, which service managers and parent processes read.
 *
 * The new image is the shell, because an installer may have removed this program's own file. A
 * pending file operation is still waited for. So is a lookup on Windows, which cannot replace a
 * process.
 */
export function exitStoppedProcess(code: number, self: ExitingProcess = process): never {
  const active = self.getActiveResourcesInfo();
  if (
    self.execve &&
    active.includes(LOOKUP) &&
    !active.some((name) => name.startsWith("FSReq")) &&
    // Node aborts when it cannot start the new image.
    executable(SHELL)
  ) {
    // Replacing the image runs no exit handlers.
    self.emit("exit", code);
    self.execve(SHELL, ["sh", "-c", `exit ${code}`], {});
  }
  return self.exit(code);
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
