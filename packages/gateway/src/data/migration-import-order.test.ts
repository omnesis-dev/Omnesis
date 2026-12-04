// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, test } from "vitest";

const migrations = resolve("packages/gateway/src/data/keyed-migrations.ts");
const entries = [
  migrations,
  resolve("packages/gateway/src/data/repositories/SyncStateRepository.ts"),
  resolve("packages/gateway/src/indexer/usearch-read-registry.ts"),
];

test.each(entries)("migration constants initialize from a fresh %s entry", (entry) => {
  const script = `await import(${JSON.stringify(pathToFileURL(entry).href)});
    const m = await import(${JSON.stringify(pathToFileURL(migrations).href)});
    if (!Array.isArray(m.KEYED_MIGRATIONS) || typeof m.CURSOR_COMPAT_KEYS !== 'string')
      throw new Error('Migration constants did not initialize');`;
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 20_000, env: { ...process.env, NODE_OPTIONS: "" } },
  );
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
});

test("compiled migration graph initializes in a fresh native Node process", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omnesis-migration-import-"));
  try {
    symlinkSync(resolve("node_modules"), join(scratch, "node_modules"), "junction");
    const outfile = join(scratch, "migrations.mjs");
    await build({
      entryPoints: [migrations],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      logLevel: "silent",
      plugins: [
        {
          name: "workspace-runtime",
          setup(builder) {
            builder.onResolve({ filter: /^[^./]/ }, ({ path }) =>
              isAbsolute(path) || path.startsWith("@omnesis/")
                ? undefined
                : { path, external: true },
            );
          },
        },
      ],
    });
    const result = spawnSync(process.execPath, [outfile], {
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, NODE_OPTIONS: "" },
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
