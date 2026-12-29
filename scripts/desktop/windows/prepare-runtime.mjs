#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assembleRuntime, checkHelperPolicy } from "../../runtime/assemble-runtime.mjs";
import { parseArguments } from "../arguments.mjs";
import { CUDA_PACKAGES } from "../native-dependency-assets.mjs";
import { nodeDistribution } from "../node-runtime.mjs";
import {
  readRuntimeManifest,
  SCREEN_PACKAGES,
  smokePackagedRuntime,
  writeRuntimeManifest,
} from "../packaged-runtime.mjs";
import { copyNodeDistribution } from "../runtime-assets.mjs";
import { assertTreeArchitecture } from "../tree.mjs";
import { writeDesktopUpdateMetadata } from "../update-metadata.mjs";
import { buildNativeWorker } from "./build-worker.mjs";
import { compileCSharp } from "./csharp.mjs";
import { peArchitecture } from "./pe.mjs";

/**
 * Both packages carry this one. DuckDB publishes no `httpfs` extension for Windows on ARM, and
 * encrypted analytics cannot open without it; Windows runs the x64 runtime there.
 */
export const RUNTIME_ARCHITECTURE = "x64";
const icon = fileURLToPath(
  new URL("../../../desktop/src/Omnesis.Desktop.WinUI/Assets/Omnesis.ico", import.meta.url),
);

/** Node and npm sit beside the manifest, as in Node's own archive, with the programs of ours. */
async function installRuntimeTools(distribution, target, directoryOf) {
  copyNodeDistribution(distribution, target, "node.exe", "win32");
  for (const command of ["npm.cmd", "npx.cmd"])
    cpSync(join(distribution, command), join(target, command));
  compileCSharp({
    source: readFileSync(new URL("./launcher.cs", import.meta.url), "utf8"),
    output: join(target, "omnesis.exe"),
    main: "OmnesisLauncher",
    icon,
  });
  compileCSharp({
    source: readFileSync(new URL("./background.cs", import.meta.url), "utf8"),
    output: join(target, "omnesis-background.exe"),
    main: "OmnesisBackground",
    icon,
    console: false,
  });
  const platform = join(target, directoryOf("@omnesis/platform"), "dist");
  await buildNativeWorker(target, (name) => pathToFileURL(join(platform, `${name}.js`)).href);
}

export function smokeWindowsRuntime(runtime, version) {
  const system = process.env.SystemRoot;
  const { node, npm } = nodeDistribution(runtime, "win32");
  return smokePackagedRuntime(runtime, version, {
    omnesis: join(runtime, "omnesis.exe"),
    node,
    npm: [node, join(npm, "bin/npm-cli.js")],
    npmPackage: join(npm, "package.json"),
    gatewayPackage: join(runtime, "node_modules/@omnesis/gateway/package.json"),
    environment: (home) => {
      const local = join(home, "AppData", "Local");
      const roaming = join(home, "AppData", "Roaming");
      const temporary = join(local, "Temp");
      for (const folder of [roaming, temporary]) mkdirSync(folder, { recursive: true });
      return {
        SystemRoot: system,
        USERPROFILE: home,
        LOCALAPPDATA: local,
        APPDATA: roaming,
        TEMP: temporary,
        TMP: temporary,
        PATH: [runtime, join(system, "System32")].join(";"),
      };
    },
  });
}

/** Builds with the x64 Node, on a PC with either processor. */
export async function prepareWindowsRuntime({
  output,
  cache,
  build = true,
  tailscaleHelper = "required",
}) {
  checkHelperPolicy(tailscaleHelper);
  if (process.platform !== "win32" || process.arch !== RUNTIME_ARCHITECTURE)
    throw new Error("Prepare the Windows desktop runtime on Windows with the x64 Node");
  return assembleRuntime(
    {
      output,
      cache,
      build,
      tailscaleHelper,
      omitPackages: CUDA_PACKAGES,
      extraPackages: SCREEN_PACKAGES,
    },
    async ({ target, distribution, node, env, staged, tailscaleHelperPresent, directoryOf }) => {
      const gateway = join(target, directoryOf("@omnesis/gateway"));
      execFileSync(node, [join(gateway, "duckdb-extensions.mjs"), "--package-dir", gateway], {
        cwd: target,
        env,
        stdio: "inherit",
      });
      await installRuntimeTools(distribution, target, directoryOf);
      await writeDesktopUpdateMetadata(target, RUNTIME_ARCHITECTURE, staged.productVersion, {
        packages: dirname(gateway),
      });
      assertTreeArchitecture(target, RUNTIME_ARCHITECTURE, peArchitecture);
      await writeRuntimeManifest(target, {
        platform: "windows",
        architecture: RUNTIME_ARCHITECTURE,
        tailscaleHelper: tailscaleHelperPresent ? "present" : "absent",
        ...staged,
      });
      await smokeWindowsRuntime(target, staged.productVersion);
      await readRuntimeManifest(target, "windows");
    },
  );
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["out", "cache"],
    booleans: ["no-build", "tailscale-helper-best-effort"],
    required: ["out", "cache"],
  });
  await prepareWindowsRuntime({
    output: resolve(args.get("out")),
    cache: resolve(args.get("cache")),
    build: !args.has("no-build"),
    tailscaleHelper: args.has("tailscale-helper-best-effort") ? "best-effort" : "required",
  });
}
