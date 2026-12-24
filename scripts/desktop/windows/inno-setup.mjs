// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const INNO_SETUP = JSON.parse(
  readFileSync(new URL("./inno-setup.json", import.meta.url), "utf8"),
);

/**
 * The compiler of the installer, unpacked into `cache` from its pinned release. Nothing is
 * registered on this computer.
 */
export async function acquireInnoSetup(cache, { fetchFile = fetch, run = execFileSync } = {}) {
  const folder = join(cache, `inno-setup-${INNO_SETUP.version}`);
  const compiler = join(folder, "ISCC.exe");
  if (existsSync(compiler)) return compiler;
  mkdirSync(cache, { recursive: true });
  const response = await fetchFile(INNO_SETUP.source);
  if (!response.ok) throw new Error(`The Inno Setup download failed: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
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
