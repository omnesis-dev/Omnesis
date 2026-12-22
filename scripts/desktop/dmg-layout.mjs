// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { constants } from "node:fs";
import { copyFile, lstat, readlink } from "node:fs/promises";
import { join } from "node:path";

/** Stages a Finder window without launching Finder or changing the signed app. */
export async function stageInstallerLayout(volume) {
  if (
    !(await lstat(join(volume, "Omnesis.app"))).isDirectory() ||
    (await readlink(join(volume, "Applications"))) !== "/Applications"
  ) {
    throw new Error("The installer needs Omnesis.app and a link to /Applications");
  }
  for (const [asset, destination] of [
    ["installer.tiff", ".install.tiff"],
    ["installer.dsstore", ".DS_Store"],
  ]) {
    await copyFile(
      new URL(asset, import.meta.url),
      join(volume, destination),
      constants.COPYFILE_EXCL,
    );
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error("Usage: node dmg-layout.mjs <staging directory>");
  await stageInstallerLayout(process.argv[2]);
}
