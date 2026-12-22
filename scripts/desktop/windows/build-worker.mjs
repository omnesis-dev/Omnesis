#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArguments } from "../arguments.mjs";
import { compileCSharp } from "./csharp.mjs";

/**
 * Compiles the native worker beside the Node binary that will use it, from the source text of the
 * platform package of that same runtime. A process then starts it at once, instead of compiling
 * its own through PowerShell.
 */
export async function buildNativeWorker(output, platformModules, run) {
  const { PACKAGED_WORKER, PACKAGED_WORKER_MANIFEST } = await import(
    platformModules("windows-packaged-worker")
  );
  const {
    WINDOWS_WORKER_SOURCE,
    WINDOWS_WORKER_CONFIG,
    WINDOWS_WORKER_MANIFEST,
    WINDOWS_WORKER_SOURCE_HASH,
  } = await import(platformModules("native/windows-worker-source"));
  const executable = join(output, PACKAGED_WORKER);
  compileCSharp({
    source: WINDOWS_WORKER_SOURCE,
    output: executable,
    main: "OmnesisPlatform.WindowsWorker",
    manifest: WINDOWS_WORKER_MANIFEST,
    references: ["System.dll", "System.Core.dll", "System.Web.Extensions.dll"],
    run,
  });
  writeFileSync(`${executable}.config`, WINDOWS_WORKER_CONFIG, { flag: "wx" });
  const binaryHash = createHash("sha256").update(readFileSync(executable)).digest("hex");
  writeFileSync(
    join(output, PACKAGED_WORKER_MANIFEST),
    `${JSON.stringify({ format: 1, sourceHash: WINDOWS_WORKER_SOURCE_HASH, binaryHash }, null, 2)}\n`,
    { flag: "wx" },
  );
  return executable;
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), { values: ["out"], required: ["out"] });
  await buildNativeWorker(
    resolve(args.get("out")),
    (name) => new URL(`../../../packages/platform/src/${name}.ts`, import.meta.url).href,
  );
}
