// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * Have macOS Quick Look draw a file — the first frame of a video, the first
 * page of a PDF — as a PNG in `directory`, which the caller owns, keeps
 * private and removes. Returns the PNG's path, or null when Quick Look drew
 * nothing. `run` carries the caller's deadline, and what it throws is thrown.
 */
export async function drawWithQuickLook(
  filePath: string,
  directory: string,
  maxSide: number,
  run: (command: string, args: string[]) => Promise<void>,
): Promise<string | null> {
  await run("qlmanage", ["-t", "-s", String(maxSide), "-o", directory, filePath]);
  const drawn = (await readdir(directory)).find((name) => name.toLowerCase().endsWith(".png"));
  return drawn ? join(directory, drawn) : null;
}
