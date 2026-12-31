// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { emulatedFfmpegPath } from "./ffmpeg-path.js";

test("Windows on ARM takes the x64 ffmpeg beside the package, when it is there", () => {
  const folder = mkdtempSync(join(tmpdir(), "omnesis-emulated-ffmpeg-"));
  try {
    const entry = join(folder, "index.js");
    expect(emulatedFfmpegPath(entry)).toBeNull();
    writeFileSync(join(folder, "ffmpeg.exe"), "program");
    expect(emulatedFfmpegPath(entry)).toBe(join(folder, "ffmpeg.exe"));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
