#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { desktopArtifactName } from "../../release/desktop-artifacts.mjs";
import { parseArguments } from "../arguments.mjs";
import { hashFile } from "../native-inventory.mjs";
import {
  RUNTIME_MANIFEST,
  readRuntimeManifest,
  writeRuntimeManifest,
} from "../packaged-runtime.mjs";
import { assertTreeArchitecture } from "../tree.mjs";
import { acquireInnoSetup } from "./inno-setup.mjs";
import { peArchitecture } from "./pe.mjs";
import { RUNTIME_ARCHITECTURE } from "./prepare-runtime.mjs";
import { SHELL_PROGRAM, assertShellArchitecture } from "./publish-shell.mjs";

const repository = fileURLToPath(new URL("../../../", import.meta.url));
const script = join(repository, "desktop/packaging/windows/omnesis.iss");
const icon = join(repository, "desktop/src/Omnesis.Desktop.WinUI/Assets/Omnesis.ico");
const UPDATE_METADATA = "desktop-update.json";

/** `fast` is for trying an installer: it is larger and quick to make. */
const COMPRESSION = { release: "lzma2/max", fast: "zip/1" };

/**
 * One runtime serves both processors. The updater looks for the installer of the architecture its
 * metadata names, so that is the application's, and the manifest is written again to match.
 */
export async function stampRuntime(runtime, manifest, architecture) {
  const path = join(runtime, UPDATE_METADATA);
  const metadata = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, `${JSON.stringify({ ...metadata, architecture }, null, 2)}\n`);
  rmSync(join(runtime, RUNTIME_MANIFEST));
  return writeRuntimeManifest(runtime, { ...manifest, package: architecture });
}

/** Turns a prepared runtime and a published application into one installer. */
export async function buildDesktopInstaller({
  runtime,
  shell,
  output,
  cache,
  architecture,
  compression = "release",
  acquire = acquireInnoSetup,
  run = execFileSync,
}) {
  if (!Object.hasOwn(COMPRESSION, compression)) throw new Error("Unsupported compression");
  const manifest = await readRuntimeManifest(runtime, "windows");
  const version = manifest.productVersion;
  const name = desktopArtifactName(version, architecture, "windows");
  const destination = join(output, name);
  if (existsSync(destination)) throw new Error("The installer output must not already exist");
  if (!existsSync(join(shell, SHELL_PROGRAM)))
    throw new Error("The application program is missing");
  assertShellArchitecture(shell, architecture);
  assertTreeArchitecture(runtime, RUNTIME_ARCHITECTURE, peArchitecture);
  const compiler = await acquire(cache);
  mkdirSync(output, { recursive: true });
  const scratch = mkdtempSync(join(output, ".package-"));
  try {
    const root = join(scratch, "root");
    cpSync(shell, root, { recursive: true });
    // The application starts `runtime\omnesis.exe` beside itself.
    cpSync(runtime, join(root, "runtime"), { recursive: true });
    await stampRuntime(join(root, "runtime"), manifest, architecture);
    const definitions = {
      Version: version,
      Architecture: architecture,
      Source: root,
      Icon: icon,
      OutputName: name.slice(0, -".exe".length),
      Compression: COMPRESSION[compression],
    };
    run(
      compiler,
      [
        "/Qp",
        `/O${scratch}`,
        ...Object.entries(definitions).map(([key, value]) => `/D${key}=${value}`),
        script,
      ],
      { stdio: "inherit" },
    );
    renameSync(join(scratch, name), destination);
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  return { path: destination, name, version, architecture, sha256: await hashFile(destination) };
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["runtime", "shell", "out", "cache", "arch"],
    booleans: ["fast"],
    required: ["runtime", "shell", "out", "cache", "arch"],
  });
  const built = await buildDesktopInstaller({
    runtime: resolve(args.get("runtime")),
    shell: resolve(args.get("shell")),
    output: resolve(args.get("out")),
    cache: resolve(args.get("cache")),
    architecture: args.get("arch"),
    compression: args.has("fast") ? "fast" : "release",
  });
  process.stdout.write(`${built.sha256}  ${built.path}\n`);
}
