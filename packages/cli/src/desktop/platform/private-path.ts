// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Builtins only: profile selection and the fixed data hosts load this first.
import { constants } from "node:fs";
import { open } from "node:fs/promises";

/**
 * Whether POSIX permission bits keep other accounts out. Windows reports synthesized bits that say
 * nothing about access: there the profile's own folders carry a protected owner-only access list
 * that everything beneath them inherits, checked by `assertDesktopPrivateRoot`.
 */
export function ownerOnlyMode(info: { mode: number | bigint }): boolean {
  return process.platform === "win32" || (BigInt(info.mode) & 0o077n) === 0n;
}

/** Make a published directory entry durable. Windows cannot open a directory to flush it. */
export async function syncDirectory(path: string): Promise<void> {
  if (process.platform === "win32") return;
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
