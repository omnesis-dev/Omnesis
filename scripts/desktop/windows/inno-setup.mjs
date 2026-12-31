// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const INNO_SETUP = JSON.parse(
  readFileSync(new URL("./inno-setup.json", import.meta.url), "utf8"),
);

const DOWNLOAD_RETRY_DELAYS_MS = [5_000, 20_000];

/** The download, asked for again while its host is unreachable or overloaded. */
async function downloadInnoSetup(fetchFile, wait) {
  for (const pause of [...DOWNLOAD_RETRY_DELAYS_MS, null]) {
    let failure;
    try {
      const response = await fetchFile(INNO_SETUP.source, { signal: AbortSignal.timeout(120_000) });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
      failure = new Error(`The Inno Setup download failed: ${response.status}`);
      if (response.status !== 429 && response.status < 500) throw failure;
    } catch (error) {
      // Fetch reports a connection that failed or broke off as a TypeError.
      if (!(error instanceof TypeError) && error?.name !== "TimeoutError") throw error;
      failure = error;
    }
    if (pause === null) throw failure;
    await wait(pause);
  }
}

/**
 * The compiler of the installer, unpacked into `cache` from its pinned release. Nothing is
 * registered on this computer.
 */
export async function acquireInnoSetup(
  cache,
  { fetchFile = fetch, run = execFileSync, wait = delay } = {},
) {
  const folder = join(cache, `inno-setup-${INNO_SETUP.version}`);
  const compiler = join(folder, "ISCC.exe");
  if (existsSync(compiler)) return compiler;
  mkdirSync(cache, { recursive: true });
  const bytes = await downloadInnoSetup(fetchFile, wait);
  if (createHash("sha256").update(bytes).digest("hex") !== INNO_SETUP.sha256)
    throw new Error("The Inno Setup download does not match its pinned checksum");
  const scratch = mkdtempSync(join(cache, "inno-setup-"));
  try {
    const installer = join(scratch, "innosetup.exe");
    writeFileSync(installer, bytes);
    run(installer, [
      "/PORTABLE=1",
      "/VERYSILENT",
      "/SUPPRESSMSGBOXES",
      "/CURRENTUSER",
      "/NOICONS",
      `/DIR=${folder}`,
    ]);
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  if (!existsSync(compiler)) throw new Error("Inno Setup did not unpack its compiler");
  return compiler;
}
