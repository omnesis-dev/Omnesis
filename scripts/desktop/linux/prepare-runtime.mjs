#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assembleRuntime, checkHelperPolicy } from "../../runtime/assemble-runtime.mjs";
import { parseArguments } from "../arguments.mjs";
import { probeDesktopBridge } from "../bridge-probe.mjs";
import { NODE_RUNTIME } from "../node-runtime.mjs";
import { copyNodeDistribution } from "../runtime-assets.mjs";
import { writeDesktopUpdateMetadata } from "../update-metadata.mjs";
import { assertTreeArchitecture, treeDigest } from "./tree.mjs";

export const RUNTIME_MANIFEST = "desktop-runtime.json";
const launcher = fileURLToPath(new URL("./runtime-launcher.sh", import.meta.url));

/**
 * The runtime names its installed code by the digest of this file, read from beside its Node
 * binary. It holds the digest of everything else, so any other build has another name and the
 * same build has the same one.
 */
export async function writeRuntimeManifest(runtime, details) {
  const manifest = {
    format: 1,
    platform: "linux",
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
export async function readRuntimeManifest(runtime) {
  const manifest = JSON.parse(readFileSync(join(runtime, RUNTIME_MANIFEST), "utf8"));
  if (manifest.format !== 1 || manifest.platform !== "linux")
    throw new Error("This is not a desktop runtime for Linux");
  if (manifest.contentSha256 !== (await treeDigest(runtime, { except: [RUNTIME_MANIFEST] })))
    throw new Error("The desktop runtime changed after it was built");
  return manifest;
}

/** Node and npm sit beside the manifest, where the runtime puts its own folder first on PATH. */
export function installRuntimeTools(distribution, target) {
  copyNodeDistribution(distribution, target, "node");
  for (const command of ["npm", "npx"])
    symlinkSync(`lib/node_modules/npm/bin/${command}-cli.js`, join(target, command));
  cpSync(launcher, join(target, "omnesis"));
  for (const name of ["node", "omnesis"]) chmodSync(join(target, name), 0o755);
}

/** Runs the finished runtime with an empty home, no account and no library. */
export async function smokeLinuxRuntime(runtime, version) {
  const home = await mkdtemp(join(tmpdir(), "omnesis-desktop-smoke-"));
  const env = {
    HOME: home,
    PATH: `${runtime}:/usr/bin:/bin`,
    LANG: "C.UTF-8",
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "off",
    // Printing the version asks this address for a newer one: nothing answers there.
    OMNESIS_GATEWAY_URL: "https://127.0.0.1:1",
  };
  const run = (command, args) =>
    execFileSync(join(runtime, command), args, {
      cwd: home,
      env,
      encoding: "utf8",
      timeout: 60_000,
    });
  try {
    if (run("omnesis", ["--version"]).trim() !== version)
      throw new Error("The bundled command line reports another version");
    const npm = JSON.parse(
      readFileSync(join(runtime, "lib/node_modules/npm/package.json"), "utf8"),
    );
    if (run("npm", ["--version"]).trim() !== npm.version)
      throw new Error("The bundled npm reports another version");
    const databases = run("node", [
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
      join(runtime, "packages/gateway/package.json"),
    ]);
    if (databases.trim() !== "ready") throw new Error("The bundled databases did not answer");
    await probeDesktopBridge(join(runtime, "omnesis"), ["desktop", "bridge"], { cwd: home, env });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

/** Builds on a machine of the target architecture, like every other runtime. */
export async function prepareLinuxRuntime({
  output,
  cache,
  architecture = process.arch,
  build = true,
  tailscaleHelper = "required",
}) {
  checkHelperPolicy(tailscaleHelper);
  if (process.platform !== "linux" || process.arch !== architecture)
    throw new Error("Prepare the Linux desktop runtime on Linux with the target architecture");
  if (!process.report.getReport().header.glibcVersionRuntime)
    throw new Error("The Linux runtime requires a glibc build host");
  return assembleRuntime(
    { output, cache, build, tailscaleHelper },
    async ({ target, distribution, node, env, staged, tailscaleHelperPresent }) => {
      const gateway = join(target, "packages/gateway");
      execFileSync(node, [join(gateway, "duckdb-extensions.mjs"), "--package-dir", gateway], {
        cwd: target,
        env,
        stdio: "inherit",
      });
      installRuntimeTools(distribution, target);
      await writeDesktopUpdateMetadata(target, architecture, staged.productVersion);
      assertTreeArchitecture(target, architecture);
      await writeRuntimeManifest(target, {
        architecture,
        tailscaleHelper: tailscaleHelperPresent ? "present" : "absent",
        ...staged,
      });
      await smokeLinuxRuntime(target, staged.productVersion);
      await readRuntimeManifest(target);
    },
  );
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["out", "cache", "arch"],
    booleans: ["no-build", "tailscale-helper-best-effort"],
    required: ["out", "cache"],
  });
  await prepareLinuxRuntime({
    output: resolve(args.get("out")),
    cache: resolve(args.get("cache")),
    architecture: args.get("arch") ?? process.arch,
    build: !args.has("no-build"),
    tailscaleHelper: args.has("tailscale-helper-best-effort") ? "best-effort" : "required",
  });
}
