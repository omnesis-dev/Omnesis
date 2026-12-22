// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeDesktopBridge } from "./bridge-probe.mjs";
import { NODE_RUNTIME } from "./node-runtime.mjs";
import { treeDigest } from "./tree.mjs";

/** The screens these applications draw. No published package contains them. */
export const SCREEN_PACKAGES = ["@omnesis/desktop-ui"];

/** What the Linux package and the Windows installer share about the runtime inside them. */
export const RUNTIME_MANIFEST = "desktop-runtime.json";

/**
 * The runtime names its installed code by the digest of this file, read from beside its Node
 * binary. It holds the digest of everything else, so any other build has another name and the
 * same build has the same one.
 */
export async function writeRuntimeManifest(runtime, details) {
  const manifest = {
    format: 1,
    nodeVersion: NODE_RUNTIME.version,
    ...details,
    contentSha256: await treeDigest(runtime, { except: [RUNTIME_MANIFEST] }),
  };
  writeFileSync(join(runtime, RUNTIME_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: "wx",
  });
  return manifest;
}

/** The manifest of a runtime whose files are still the ones it was written for. */
export async function readRuntimeManifest(runtime, platform) {
  const manifest = JSON.parse(readFileSync(join(runtime, RUNTIME_MANIFEST), "utf8"));
  if (manifest.format !== 1 || manifest.platform !== platform)
    throw new Error(`This is not a desktop runtime for ${platform}`);
  if (manifest.contentSha256 !== (await treeDigest(runtime, { except: [RUNTIME_MANIFEST] })))
    throw new Error("The desktop runtime changed after it was built");
  return manifest;
}

/** Runs the finished runtime with an empty home, no account and no library. */
export async function smokePackagedRuntime(
  runtime,
  version,
  { omnesis, node, npm, npmPackage, gatewayPackage, environment },
) {
  const home = await mkdtemp(join(tmpdir(), "omnesis-desktop-smoke-"));
  const env = {
    ...environment(home),
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "off",
    // Printing the version asks this address for a newer one: nothing answers there.
    OMNESIS_GATEWAY_URL: "https://127.0.0.1:1",
  };
  const run = (program, args) =>
    execFileSync(program, args, { cwd: home, env, encoding: "utf8", timeout: 60_000 }).trim();
  try {
    if (run(omnesis, ["--version"]) !== version)
      throw new Error("The bundled command line reports another version");
    const [program, ...entry] = npm;
    if (
      run(program, [...entry, "--version"]) !== JSON.parse(readFileSync(npmPackage, "utf8")).version
    )
      throw new Error("The bundled npm reports another version");
    const databases = run(node, [
      "--input-type=module",
      "--eval",
      `import { createRequire } from "node:module";
       const require = createRequire(process.argv[1]);
       for (const name of ["better-sqlite3", "better-sqlite3-multiple-ciphers"]) {
         const db = new (require(name))(":memory:");
         if (db.prepare("SELECT 42 AS n").get().n !== 42) throw new Error(name);
         db.close();
       }
       const { DuckDBInstance } = require("@duckdb/node-api");
       const connection = await (await DuckDBInstance.create(":memory:")).connect();
       const rows = await connection.runAndReadAll("SELECT 42 AS n");
       if (rows.getRowObjects()[0].n !== 42) throw new Error("duckdb");
       console.log("ready");`,
      gatewayPackage,
    ]);
    if (databases !== "ready") throw new Error("The bundled databases did not answer");
    await probeDesktopBridge(omnesis, ["desktop", "bridge"], { cwd: home, env });
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
