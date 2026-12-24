// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID, webcrypto } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readPublic, type ReadPublic } from "./public.js";

import { baseline, releaseAsset, useSignedRelease } from "./updates.js";

// Minimum standalone release, also used on systems without gpgv.
const assets = {
  "linux-x64": ["yt-dlp_linux", "57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a"],
  "linux-arm64": [
    "yt-dlp_linux_aarch64",
    "13bfe554bc33a4c476a57f95484ddc3003a67d57381002ce2193005b84cbb81a",
  ],
  "darwin-x64": [
    "yt-dlp_macos",
    "1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619",
  ],
  "darwin-arm64": [
    "yt-dlp_macos",
    "1f5896e8d8f6a29c97ce1b9831923284cbe852d086a52b9d7286065e5bbed619",
  ],
  "win32-x64": ["yt-dlp.exe", "4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6"],
  "win32-arm64": [
    "yt-dlp_arm64.exe",
    "3d672ebda85418e572033f6239c9f93f1c93b0db4f85460a84e62333e3e2a229",
  ],
} as const;
const maxBytes = 48 * 1024 * 1024;

async function verified(bytes: Uint8Array, expected: string): Promise<boolean> {
  const hash = await webcrypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Buffer.from(hash).toString("hex") === expected;
}

export async function ensureHelper(
  cacheDir: string,
  signal: AbortSignal,
  read: ReadPublic = readPublic,
): Promise<string> {
  const key = [process.platform, process.arch].join("-");
  const asset = assets[key as keyof typeof assets];
  if (!asset) throw new Error("No helper for platform");
  const dir = await prepare(cacheDir, signal);
  return (
    (await useSignedRelease(dir, asset[0], signal, read, (version, digest) =>
      installVerified(cacheDir, [asset[0], digest], signal, read, version),
    )) ?? installVerified(cacheDir, asset, signal, read)
  );
}

async function prepare(cacheDir: string, signal: AbortSignal) {
  const dir = join(cacheDir, "share-media");
  signal.throwIfAborted();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const folder = await lstat(dir);
  if (
    !folder.isDirectory() ||
    (process.platform !== "win32" && (folder.uid !== process.getuid?.() || folder.mode & 0o077))
  )
    throw new Error("Insecure helper directory");
  return dir;
}
export async function installVerified(
  cacheDir: string,
  [name, digest]: readonly [string, string],
  signal: AbortSignal,
  read: ReadPublic,
  release = baseline,
): Promise<string> {
  const dir = await prepare(cacheDir, signal);
  const path = join(dir, release + "-" + name);
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (existing) {
    if (
      !existing.isFile() ||
      existing.nlink !== 1 ||
      existing.size > maxBytes ||
      !(await verified(await readFile(path, { signal }), digest))
    )
      throw new Error("Invalid helper");
    return path;
  }
  const body = await releaseAsset(name, release, maxBytes, signal, read);
  if (!(await verified(body, digest))) throw new Error("Invalid release digest");
  const temporary = join(dir, randomUUID());
  try {
    await writeFile(temporary, body, { flag: "wx", mode: 0o600, signal });
    signal.throwIfAborted();
    await chmod(temporary, 0o700);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return path;
}
