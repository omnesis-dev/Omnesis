// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** The source of each module the native tests place side by side in a fixture runtime. */
const MODULES = [
  "packages/core/src/openssl-private-input.ts",
  "packages/core/src/node-command.ts",
  "packages/core/src/gateway-lock.ts",
  "packages/platform/src/windows-powershell.ts",
  "packages/core/src/managed-runtime-bootstrap.ts",
  "packages/cli/src/desktop/environment.ts",
  "packages/cli/src/desktop/generation.ts",
  "packages/cli/src/desktop/fresh-install-errors.ts",
  "packages/cli/src/desktop/data-operation-frame.ts",
  "packages/cli/src/desktop/snapshot-retention-errors.ts",
  "packages/cli/src/desktop/snapshot-retention-host.ts",
  "packages/cli/src/desktop/snapshot-retention-delete.ts",
  "packages/cli/src/desktop/snapshot-retention-record.ts",
  "packages/cli/src/desktop/snapshot-retention-witness.ts",
  "packages/cli/src/desktop/snapshot-owner.ts",
];
const compiledName = (path) => basename(path).replace(/\.ts$/, ".js");

/**
 * Fixture modules import one another as siblings; any other local file one of them needs is
 * compiled into it, so the set of files the native tests copy does not follow every split.
 */
const siblingModules = {
  name: "sibling-modules",
  setup(context) {
    const siblings = new Set(MODULES.map((path) => resolve(root, path)));
    context.onResolve({ filter: /^\.\.?\// }, (args) => {
      if (args.kind === "entry-point") return undefined;
      // Only phases the fixture does not run load these.
      if (args.kind === "dynamic-import") return { path: args.path, external: true };
      // Core re-exports the process helpers the gateway lock uses from this platform module.
      if (args.path === "./windows-process-tree.js")
        return { path: "./windows-powershell.js", external: true };
      const source = resolve(args.resolveDir, args.path).replace(/\.js$/, ".ts");
      return siblings.has(source)
        ? { path: `./${compiledName(source)}`, external: true }
        : undefined;
    });
  },
};

/** Compile the actual private-key and lifetime-lock helpers for native composition tests. */
export async function privateKeyTestFixture() {
  const compiled = await build({
    absWorkingDir: root,
    entryPoints: MODULES.map((path) => ({ in: path, out: basename(path, ".ts") })),
    outdir: root,
    write: false,
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    target: "es2022",
    logLevel: "silent",
    plugins: [siblingModules],
  });
  const files = { "package.json": '{"type":"module"}\n' };
  for (const file of compiled.outputFiles) files[basename(file.path)] = file.text;
  files["test.mjs"] = await readFile(
    resolve(root, "scripts/desktop/private-key-test-program.mjs"),
    "utf8",
  );
  const hashes = Object.fromEntries(
    Object.entries(files).map(([name, value]) => [
      name,
      createHash("sha256").update(value).digest("hex"),
    ]),
  );
  return { files, hashes };
}
