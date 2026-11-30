// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const script = join(dirname(fileURLToPath(import.meta.url)), "cli-surface.mjs");

test.skipIf(process.platform === "win32")(
  "a reader that is slow to start on a pipe still receives the whole surface",
  () => {
    // The reader takes nothing for a moment, so the script fills the pipe's
    // buffer and has the rest still to hand over when it is done.
    const run = spawnSync("sh", ["-c", 'node "$1" | (sleep 2; cat)', "sh", script], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120_000,
    });
    expect(run.status, run.stderr).toBe(0);
    expect(Buffer.byteLength(run.stdout)).toBeGreaterThan(64 * 1024);
    const surface = JSON.parse(run.stdout);
    expect(surface.commands.pair.flags).toHaveProperty("code-file");
  },
  120_000,
);
