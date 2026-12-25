// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { inspectWindowsPrivatePaths } from "@omnesis/core";

/**
 * Whether only this person's account can open a managed Codex path the caller has already read the
 * metadata of. Windows has no permission bits, so its access list answers there. Nothing is changed.
 */
export async function isOwnerPrivate(
  path: string,
  kind: "directory" | "file",
  info: { readonly mode: number | bigint; readonly uid: number | bigint },
): Promise<boolean> {
  if (process.platform === "win32") {
    const [status] = await inspectWindowsPrivatePaths([{ path, kind }]);
    return status?.private === true;
  }
  return (
    (Number(info.mode) & 0o077) === 0 && (!process.getuid || Number(info.uid) === process.getuid())
  );
}
