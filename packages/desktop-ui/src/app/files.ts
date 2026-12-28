// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { constants, type BigIntStats } from "node:fs";
import { open, unlink, type FileHandle } from "node:fs/promises";

const MAX_RECOVERY_BYTES = 16_384;

/** Names one local file exactly, so the program that reads it later can tell it is the same one. */
export interface FileSelection {
  readonly path: string;
  readonly device: string;
  readonly inode: string;
  readonly bytes: number;
  readonly mtimeSeconds: string;
  readonly mtimeNanoseconds: string;
}

/** Opens a regular file without following a link or waiting on a pipe. */
async function openRegular(path: string): Promise<{ file: FileHandle; info: BigIntStats }> {
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile()) throw new Error("Not a regular file.");
    if (info.size === 0n) throw new RangeError("That file is empty.");
    return { file, info };
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function selectFile(path: string, maxBytes: number): Promise<FileSelection> {
  const { file, info } = await openRegular(path);
  await file.close();
  const owned = process.getuid === undefined || info.uid === BigInt(process.getuid());
  if (info.size > BigInt(maxBytes)) {
    throw Object.assign(new Error("That file is too large."), { code: "ENOSPC" });
  }
  if (!owned || info.nlink !== 1n) throw new Error("That file cannot be used.");
  return {
    path,
    device: String(info.dev),
    inode: String(info.ino),
    bytes: Number(info.size),
    mtimeSeconds: String(info.mtimeNs / 1_000_000_000n),
    mtimeNanoseconds: String(info.mtimeNs % 1_000_000_000n),
  };
}

/** The content of a recovery file: one small JSON object. */
export async function readRecoveryFile(path: string): Promise<Record<string, unknown>> {
  const { file, info } = await openRegular(path);
  try {
    if (info.size > BigInt(MAX_RECOVERY_BYTES)) throw new Error("Too large for a recovery file.");
    const value: unknown = JSON.parse(await file.readFile("utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("Not a recovery file.");
    }
    return value as Record<string, unknown>;
  } finally {
    await file.close();
  }
}

/** Why a chosen backup was not taken. */
export function backupFileProblem(error: unknown): string {
  if (error instanceof RangeError) return "That file is empty. Choose another copy of your backup.";
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case "ENOSPC":
      return "There isn’t enough free space to open this backup. Free some space, then choose it again.";
    case "EACCES":
    case "EPERM":
      return "Omnesis isn’t allowed to open that file. Check its permissions, or choose another copy.";
    case "ENOENT":
    case "EIO":
      return "That file can’t be read any more. Check that its disk is connected, then choose it again.";
    default:
      return "That file can’t be used. Choose a backup that belongs to you.";
  }
}

/** Why a chosen recovery file was not taken. */
export function recoveryFileProblem(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "EACCES" || code === "EPERM")
    return "Omnesis isn’t allowed to open that file. Check its permissions, or choose another copy.";
  if (code === "ENOENT" || code === "EIO")
    return "That file can’t be read any more. Check that its disk is connected, then choose it again.";
  return "That isn’t an Omnesis recovery file. Choose the file you saved.";
}

/** What a system answers when a file cannot be written where its owner chose. */
const WRITE_PROBLEMS: Readonly<Record<string, string>> = {
  ENOSPC: "There isn’t enough free space there.",
  EDQUOT: "There isn’t enough free space there.",
  EFBIG: "That disk can’t hold a file this large.",
  EACCES: "Omnesis isn’t allowed to write to that place.",
  EPERM: "Omnesis isn’t allowed to write to that place.",
  EROFS: "Nothing can be written to that disk.",
  ENOENT: "That place isn’t there any more. Its disk may have been disconnected.",
  ENODEV: "That place isn’t there any more. Its disk may have been disconnected.",
  EIO: "That disk doesn’t answer. It may have been disconnected.",
  ENOTCONN: "That disk doesn’t answer. It may have been disconnected.",
};

export function writeProblem(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code !== undefined && Object.hasOwn(WRITE_PROBLEMS, code)
    ? WRITE_PROBLEMS[code]
    : undefined;
}

/** Creates a file only its owner can read. It never replaces or follows an existing one. */
export async function savePrivateFile(path: string, content: string | Uint8Array): Promise<void> {
  const file = await open(path, "wx", 0o600);
  try {
    await file.writeFile(content);
    await file.sync();
  } catch (error) {
    await file.close();
    await unlink(path).catch(() => {});
    throw error;
  }
  await file.close();
}
