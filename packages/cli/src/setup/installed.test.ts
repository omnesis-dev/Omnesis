// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { configureInstalled } from "./installed.js";
import { SETUP_RECORD } from "./journal.js";

describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "setup profile ownership",
  () => {
    let root: string;
    let configDir: string;
    let entry: string;
    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "setup-owner-"));
      configDir = join(root, "profile");
      entry = join(root, "packages/cli/dist/index.js");
      await mkdir(join(root, "packages/cli/dist"), { recursive: true });
      await mkdir(join(root, "bin"));
      await mkdir(configDir, { mode: 0o700 });
      for (const file of [entry, join(root, "bin/omnesis"), join(root, "bin/node")])
        await writeFile(file, "");
      await writeFile(join(root, "runtime.json"), '{"format":1,"productVersion":"1.2.3"}');
      await writeFile(join(root, "omnesis-distribution.json"), '{"format":1,"method":"archive"}');
    });
    afterEach(async () => rm(root, { recursive: true, force: true }));
    const setup = () =>
      configureInstalled({
        configDir,
        entry,
        role: "both",
        flags: ["--no-service", "--no-prompt", "--no-model"],
      });
    test.each(["started", "configured", "released"])(
      "adopt refuses missing or incompatible release evidence (%s)",
      async (phase) => {
        const original = JSON.stringify({
          format: 1,
          role: "both",
          method: "apt",
          launcher: "/usr/bin/omnesis",
          phase,
          releasedVersion: "0.0.0",
        });
        const journal = join(configDir, SETUP_RECORD);
        await writeFile(journal, original);
        await expect(
          configureInstalled({ configDir, entry, role: "both", flags: ["--dry-run"], adopt: true }),
        ).rejects.toThrow("same version and role");
        await expect(readFile(journal, "utf8")).resolves.toBe(original);
      },
    );
    test.each(["omnesis.db", "collector-token", "docker-compose.yml", "unrelated"])(
      "does not claim a directory containing %s",
      async (file) => {
        await writeFile(join(configDir, file), "preserved");
        await expect(setup()).rejects.toThrow("empty directory");
        await expect(readFile(join(configDir, file), "utf8")).resolves.toBe("preserved");
        await expect(readFile(join(configDir, SETUP_RECORD))).rejects.toMatchObject({
          code: "ENOENT",
        });
      },
    );
    test.each([{ role: "gateway" }, { method: "apt" }, { launcher: "/other/omnesis" }])(
      "refuses an implicit handoff %j even after service removal",
      async (patch) => {
        const original = JSON.stringify({
          format: 1,
          role: "both",
          method: "archive",
          launcher: join(root, "bin/omnesis"),
          phase: "configured",
          ...patch,
        });
        const journal = join(configDir, SETUP_RECORD);
        await writeFile(journal, original);
        await expect(setup()).rejects.toThrow("another role or installation method");
        await expect(readFile(journal, "utf8")).resolves.toBe(original);
      },
    );
  },
);
