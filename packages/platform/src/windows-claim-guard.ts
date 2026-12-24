// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { privateFileInvocation } from "./windows-private-file-operation.js";

/**
 * Starts a process that holds `path` exclusively until its input ends or this process does.
 * Once it holds the file it prints `ready:` and the creation times of `pid` and of the process
 * named by `record`, sampled under the claim, as one line of JSON.
 */
export function spawnWindowsClaimGuard(
  path: string,
  record: string,
  pid: number,
): ChildProcessWithoutNullStreams {
  const { command, args, input } = privateFileInvocation({
    action: "claim-guard",
    path,
    record,
    pid,
  });
  const keeper = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  keeper.stdin.write(input);
  return keeper;
}
