#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArguments } from "../desktop/arguments.mjs";
import { copyNodeDistribution } from "../desktop/runtime-assets.mjs";
import { NODE_RUNTIME } from "../desktop/node-runtime.mjs";
import { patchedFiles } from "../lib/patched-files.mjs";
import {
  assertNativeRuntimeSupported,
  assertNodeRuntimeSupported,
} from "../native-runtime-preflight.mjs";
import { archiveRuntime } from "./archive.mjs";
import { assembleRuntime } from "./assemble-runtime.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));

export function installHeadlessTools(distribution, target) {
  copyNodeDistribution(distribution, target, "bin/node");
  for (const command of ["npm", "npx"])
    symlinkSync(`../lib/node_modules/npm/bin/${command}-cli.js`, join(target, "bin", command));
  cpSync(join(repo, "scripts/runtime/headless-launcher.sh"), join(target, "bin/omnesis"));
  for (const path of ["bin/node", "bin/omnesis"]) chmodSync(join(target, path), 0o755);
  writeFileSync(join(target, "omnesis-distribution.json"), '{"format":1,"method":"archive"}\n', {
    flag: "wx",
  });
}

/** Reuse this build's pinned input without adding host binaries to the npm package. */
export function installHeadlessExtensions({ target, input, node, env }) {
  const gateway = join(target, "packages/gateway");
  execFileSync(
    node,
    [
      join(gateway, "duckdb-extensions.mjs"),
      "--package-dir",
      gateway,
      "--reuse-from",
      join(input, "packages/gateway"),
    ],
    { cwd: target, env, stdio: "inherit" },
  );
}

function qualifyHeadless(target, scratch, version) {
  for (const { path, sha256, patch } of patchedFiles(repo)) {
    if (
      createHash("sha256")
        .update(readFileSync(join(target, path)))
        .digest("hex") !== sha256
    )
      throw new Error(`Staged ${path} differs from the workspace with ${patch} applied`);
  }
  const home = join(scratch, "smoke");
  mkdirSync(home, { mode: 0o700 });
  const env = {
    HOME: home,
    PATH: join(target, "bin") + ":/usr/bin:/bin",
    OMNESIS_TEST_INSTANCE: "1",
    OMNESIS_CONFIG_DIR: join(home, "config"),
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "off",
    OMNESIS_GATEWAY_URL: "https://127.0.0.1:1",
  };
  const run = (command, args) =>
    execFileSync(join(target, "bin", command), args, {
      cwd: home,
      env,
      timeout: 60_000,
      encoding: "utf8",
    }).trim();
  const node = run("node", [
    "-p",
    "process.versions.node + '/' + process.platform + '/' + process.arch",
  ]);
  if (node !== [NODE_RUNTIME.version, process.platform, process.arch].join("/"))
    throw new Error("The bundled Node runtime does not match the build target");
  const npm = JSON.parse(readFileSync(join(target, "lib/node_modules/npm/package.json"), "utf8"));
  if (run("npm", ["--version"]) !== npm.version)
    throw new Error("Bundled npm reported the wrong version");
  if (run("omnesis", ["--version"]) !== version)
    throw new Error("Runtime CLI reported the wrong product version");
}

/** Build on the target host. The host Node starts the build; only the pinned Node ships. */
export async function prepareHeadless({ archive, ...options }) {
  assertNodeRuntimeSupported();
  assertNativeRuntimeSupported();
  if (process.platform === "linux" && !process.report.getReport().header.glibcVersionRuntime)
    throw new Error("The Linux runtime requires a glibc build host");
  if (archive && existsSync(archive)) throw new Error("Archive output must not already exist");
  return assembleRuntime(
    options,
    async ({ target, distribution, input, node, env, scratch, staged, tailscaleHelperPresent }) => {
      installHeadlessExtensions({ target, input, node, env });
      installHeadlessTools(distribution, target);
      const metadata = {
        format: 1,
        platform: process.platform,
        architecture: process.arch,
        nodeVersion: NODE_RUNTIME.version,
        tailscaleHelper: tailscaleHelperPresent ? "present" : "absent",
        ...staged,
      };
      writeFileSync(join(target, "runtime.json"), JSON.stringify(metadata, null, 2) + "\n", {
        flag: "wx",
      });
      qualifyHeadless(target, scratch, staged.productVersion);
      if (archive) await archiveRuntime(target, resolve(archive));
    },
  );
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["out", "archive", "cache"],
    booleans: ["no-build", "tailscale-helper-best-effort"],
    required: ["out"],
  });
  await prepareHeadless({
    output: args.get("out"),
    archive: args.get("archive"),
    cache: args.get("cache"),
    build: !args.has("no-build"),
    tailscaleHelper: args.has("tailscale-helper-best-effort") ? "best-effort" : "required",
  });
}
