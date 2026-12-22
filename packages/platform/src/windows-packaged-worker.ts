// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  WINDOWS_WORKER_CONFIG,
  WINDOWS_WORKER_SOURCE_HASH,
} from "./native/windows-worker-source.js";

export const PACKAGED_WORKER = "omnesis-worker.exe";
export const PACKAGED_WORKER_MANIFEST = "omnesis-worker.json";
const MAX_WORKER_BYTES = 16 * 1024 * 1024;

function installedFile(path: string): Buffer {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > MAX_WORKER_BYTES) throw new Error("Not a packaged file");
  return readFileSync(path);
}

/**
 * The native worker an installer put in `folder`, when it is the one this code was built with.
 *
 * It needs no protected cache of its own: it sits beside the Node binary that runs this code, so
 * whoever could replace it could replace Node itself. The hashes only recognise an incomplete or
 * mixed installation, where the caller builds its own worker instead.
 */
export function packagedWorkerIn(folder: string): string | undefined {
  try {
    const executable = join(folder, PACKAGED_WORKER);
    const manifest: unknown = JSON.parse(
      installedFile(join(folder, PACKAGED_WORKER_MANIFEST)).toString("utf8"),
    );
    if (
      !manifest ||
      typeof manifest !== "object" ||
      !("format" in manifest) ||
      manifest.format !== 1 ||
      !("sourceHash" in manifest) ||
      manifest.sourceHash !== WINDOWS_WORKER_SOURCE_HASH ||
      !("binaryHash" in manifest) ||
      manifest.binaryHash !==
        createHash("sha256").update(installedFile(executable)).digest("hex") ||
      installedFile(`${executable}.config`).toString("utf8") !== WINDOWS_WORKER_CONFIG
    )
      return undefined;
    return executable;
  } catch {
    return undefined;
  }
}

let packaged: string | undefined;
let looked = false;

/** The packaged worker of this Node binary, looked for once in the life of the process. */
export function packagedWindowsWorker(): string | undefined {
  if (!looked) {
    looked = true;
    if (process.platform === "win32") packaged = packagedWorkerIn(dirname(process.execPath));
  }
  return packaged;
}
