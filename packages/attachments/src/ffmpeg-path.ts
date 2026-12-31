// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/**
 * `ffmpeg-static` is an optional dependency, imported through a non-literal
 * specifier so a build that did not install it still type-checks and runs.
 */
const FFMPEG_STATIC_SPECIFIER = "ffmpeg-static";

/** Resolve the bundled ffmpeg binary path, or null if ffmpeg-static is absent. */
export async function resolveFfmpegPath(): Promise<string | null> {
  try {
    const mod = (await import(FFMPEG_STATIC_SPECIFIER)) as { default?: string | null } | string;
    const path = typeof mod === "string" ? mod : mod.default;
    if (path && path.length > 0) return path;
    return process.platform === "win32" && process.arch === "arm64"
      ? emulatedFfmpegPath(createRequire(import.meta.url).resolve(FFMPEG_STATIC_SPECIFIER))
      : null;
  } catch {
    return null;
  }
}

/**
 * ffmpeg-static names no program for Windows on ARM, where Windows runs the x64 one.
 * `scripts/ci/npm-ci.mjs` puts it beside the package's `entry`.
 */
export function emulatedFfmpegPath(entry: string): string | null {
  const path = join(dirname(entry), "ffmpeg.exe");
  return existsSync(path) ? path : null;
}
