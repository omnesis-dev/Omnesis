#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assembleRuntime, checkHelperPolicy } from "../../runtime/assemble-runtime.mjs";
import { parseArguments } from "../arguments.mjs";
import { CUDA_PACKAGES } from "../native-dependency-assets.mjs";
import {
  readRuntimeManifest,
  SCREEN_PACKAGES,
  smokePackagedRuntime,
  writeRuntimeManifest,
} from "../packaged-runtime.mjs";
import { copyNodeDistribution } from "../runtime-assets.mjs";
import { writeDesktopUpdateMetadata } from "../update-metadata.mjs";
import { assertElfTree } from "./elf.mjs";

const launcher = fileURLToPath(new URL("./runtime-launcher.sh", import.meta.url));

/** Node and npm sit beside the manifest, where the runtime puts its own folder first on PATH. */
export function installRuntimeTools(distribution, target) {
  copyNodeDistribution(distribution, target, "node");
  for (const command of ["npm", "npx"])
    symlinkSync(`lib/node_modules/npm/bin/${command}-cli.js`, join(target, command));
  cpSync(launcher, join(target, "omnesis"));
  for (const name of ["node", "omnesis"]) chmodSync(join(target, name), 0o755);
}

export function smokeLinuxRuntime(runtime, version) {
  return smokePackagedRuntime(runtime, version, {
    omnesis: join(runtime, "omnesis"),
    node: join(runtime, "node"),
    npm: [join(runtime, "npm")],
    npmPackage: join(runtime, "lib/node_modules/npm/package.json"),
    gatewayPackage: join(runtime, "packages/gateway/package.json"),
    environment: (home) => ({ HOME: home, PATH: `${runtime}:/usr/bin:/bin`, LANG: "C.UTF-8" }),
  });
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
    {
      output,
      cache,
      build,
      tailscaleHelper,
      omitPackages: CUDA_PACKAGES,
      extraPackages: SCREEN_PACKAGES,
    },
    async ({ target, distribution, node, env, staged, tailscaleHelperPresent }) => {
      const gateway = join(target, "packages/gateway");
      execFileSync(node, [join(gateway, "duckdb-extensions.mjs"), "--package-dir", gateway], {
        cwd: target,
        env,
        stdio: "inherit",
      });
      installRuntimeTools(distribution, target);
      await writeDesktopUpdateMetadata(target, architecture, staged.productVersion);
      assertElfTree(target, architecture);
      await writeRuntimeManifest(target, {
        platform: "linux",
        architecture,
        tailscaleHelper: tailscaleHelperPresent ? "present" : "absent",
        ...staged,
      });
      await smokeLinuxRuntime(target, staged.productVersion);
      await readRuntimeManifest(target, "linux");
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
