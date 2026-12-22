// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { privateFileInvocation, privateFileResultBytes } from "./windows-private-file-operation.js";
import { runWindowsOwnedProcess } from "./windows-owned-process.js";

export interface WindowsVolume {
  /** A network drive, mapped to a letter or named by its server. */
  remote: boolean;
  /** Whether files keep their own access lists, which FAT and exFAT cannot. */
  accessLists: boolean;
  /** `NTFS`, `ReFS`, `exFAT`, … */
  format: string;
}

export function windowsVolumeResult(bytes: Buffer): WindowsVolume {
  const value = JSON.parse(bytes.toString("utf8")) as Partial<WindowsVolume> | null;
  if (
    typeof value?.remote !== "boolean" ||
    typeof value.accessLists !== "boolean" ||
    typeof value.format !== "string"
  )
    throw new Error("Windows described the volume in an unknown way");
  return { remote: value.remote, accessLists: value.accessLists, format: value.format };
}

/** The volume that holds an existing folder, following drives mounted inside others. */
export async function describeWindowsVolume(path: string): Promise<WindowsVolume> {
  const run = privateFileInvocation({ action: "volume", path });
  return windowsVolumeResult(
    privateFileResultBytes(
      await runWindowsOwnedProcess(run, run.input, { timeoutMs: run.timeoutMs }),
    ),
  );
}
