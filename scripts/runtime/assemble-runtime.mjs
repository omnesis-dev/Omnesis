// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { listPublishablePackages } from "../release/stage-packages.mjs";
import { compileRuntimeClosure, localRuntimeClosure, stageRuntime } from "./stage-runtime.mjs";
import {
  acquireNodeArchive,
  extractNodeArchive,
  nodeDistribution,
} from "../desktop/node-runtime.mjs";
import {
  assertRuntimeDependencyLinks,
  createRuntimeDependencyPlan,
  copyProductionDependencies,
  inlineWorkspaces,
  workspaceDirectory,
} from "../desktop/runtime-assets.mjs";
import { createNativeDependencyFilter } from "../desktop/native-dependency-assets.mjs";
import { stageCodexNotices } from "../desktop/codex-notices.mjs";
import { GO_CACHE_DIR, HELPER_DIR, helperProgram } from "../tailnet-helper/outputs.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function checkHelperPolicy(tailscaleHelper) {
  if (tailscaleHelper !== "required" && tailscaleHelper !== "best-effort")
    throw new Error(
      `Tailscale helper policy must be "required" or "best-effort", not ${tailscaleHelper}`,
    );
}

/** The variables of this process with one PATH, whatever case Windows gave its name. */
function buildEnvironment(bin) {
  const env = { ...process.env };
  const path = Object.keys(env).find((name) => name.toUpperCase() === "PATH");
  const inherited = path === undefined ? "/usr/bin:/bin" : env[path];
  if (path !== undefined) delete env[path];
  // An npm that started this build is not the one of the distribution.
  delete env.npm_execpath;
  return {
    ...env,
    // node-gyp imports Python from the Node distribution we later bundle.
    PYTHONDONTWRITEBYTECODE: "1",
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "off",
    PATH: [bin, inherited].join(delimiter),
  };
}

/** A folder that can't be removed says so, and never replaces the outcome of the build. */
export function removeScratch(scratch, remove = rmSync, warn = console.warn) {
  try {
    remove(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (error) {
    warn(`Could not remove the build folder ${scratch}: ${error.message}`);
  }
}

/**
 * Stage the same locked CLI, collector and gateway on a native build host.
 * Keep the isolated npm tree alive through finalization so Desktop can use it
 * for analytics restore probes, without bundling workspace sources or tooling.
 * `omitPackages` names optional native packages this runtime goes without, and `extraPackages`
 * unpublished workspace packages it has beside the published ones.
 */
export async function assembleRuntime(
  {
    output,
    cache,
    build = true,
    tailscaleHelper = "required",
    omitPackages = [],
    extraPackages = [],
  },
  finalize,
) {
  checkHelperPolicy(tailscaleHelper);
  const { arch: architecture, platform } = process;
  const windows = platform === "win32";
  const target = resolve(output);
  if (existsSync(target)) throw new Error("Runtime output must not already exist");
  mkdirSync(dirname(target), { recursive: true });
  const scratch = mkdtempSync(`${target}.preparing-`);
  let ownsTarget = false;
  let retain = false;
  try {
    const archive = await acquireNodeArchive(architecture, cache ?? scratch, fetch, platform);
    const distribution = await extractNodeArchive(
      archive,
      architecture,
      join(scratch, "node-distribution"),
      execFileSync,
      platform,
    );
    const { bin, node } = nodeDistribution(distribution, platform);
    const input = join(scratch, "input");
    mkdirSync(input);
    for (const item of ["package.json", "package-lock.json", "packages", "patches", "scripts"]) {
      cpSync(join(repo, item), join(input, item), {
        recursive: true,
        filter: (path) =>
          !path
            .split(/[\\/]/)
            .some((part) => ["node_modules", ".git", "dist", ".build"].includes(part)),
      });
    }
    const manifest = JSON.parse(readFileSync(join(input, "package.json"), "utf8"));
    delete manifest.scripts.prepare;
    delete manifest.scripts.postinstall;
    writeFileSync(join(input, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const env = buildEnvironment(bin);
    execFileSync(
      windows ? node : "sh",
      [
        windows ? "scripts/ci/npm-ci.mjs" : "scripts/ci/npm-ci.sh",
        "--omit=dev",
        "--omit=peer",
        "--workspace",
        "@omnesis/gateway",
        "--workspace",
        "@omnesis/collector",
        "--workspace",
        "omnesis",
        ...extraPackages.flatMap((name) => ["--workspace", name]),
        "--include-workspace-root=false",
      ],
      { cwd: input, env, stdio: "inherit" },
    );
    // The source checkout's pinned development tool applies production patches,
    // including removal of provider libraries' sensitive console dumps.
    execFileSync(node, [join(repo, "node_modules/patch-package/index.js"), "--error-on-fail"], {
      cwd: input,
      env,
      stdio: "inherit",
    });
    // Neither published binding has the patches applied above.
    if (windows)
      for (const name of ["sqlite", "usearch"])
        execFileSync(node, [join(repo, `scripts/ci/build-windows-${name}.mjs`)], {
          cwd: input,
          env,
          stdio: "inherit",
        });
    // Intel Mac hosts may have to rebuild usearch. Use the scratch npm
    // installation so generated build files cannot leak into a release.
    if (platform === "darwin" && architecture === "x64") {
      execFileSync(
        node,
        ["scripts/native-vector-compat.mjs", "--package-dir", "packages/gateway"],
        {
          cwd: input,
          env: {
            ...env,
            npm_execpath: join(distribution, "lib/node_modules/npm/bin/npm-cli.js"),
            npm_config_nodedir: distribution,
          },
          stdio: "inherit",
        },
      );
    }
    const entries = localRuntimeClosure(
      ["omnesis", ...extraPackages],
      listPublishablePackages({ also: extraPackages }),
    );
    const lock = JSON.parse(readFileSync(join(input, "package-lock.json"), "utf8"));
    const dependencyPlan = createRuntimeDependencyPlan(input, entries, lock, {
      inline: windows,
    });
    const directoryOf = (name) => workspaceDirectory(dependencyPlan, name);
    const nativeFilter = createNativeDependencyFilter(input, lock, architecture, platform, {
      omit: omitPackages,
    });
    if (build) compileRuntimeClosure(entries);
    const staged = stageRuntime(target, entries);
    ownsTarget = true;
    copyProductionDependencies(
      join(input, "node_modules"),
      join(target, "node_modules"),
      dependencyPlan,
      nativeFilter,
    );
    for (const entry of entries) {
      const source = join(input, entry.dir, "node_modules");
      if (existsSync(source))
        copyProductionDependencies(
          source,
          join(target, entry.dir, "node_modules"),
          dependencyPlan,
          nativeFilter,
        );
    }
    if (windows) {
      inlineWorkspaces(target, dependencyPlan);
      staged.packages = staged.packages.map(({ name }) => ({ name, path: directoryOf(name) }));
    }
    assertRuntimeDependencyLinks(target, dependencyPlan);
    // The gateway's own Tailscale device. The helper sits where the gateway looks for it in a
    // source tree, and stays idle until the owner turns the device on in the web portal. Its
    // Go toolchain and module cache persist in the build cache between builds. A release build
    // requires it; a development or QA build without it says so and continues, and its library
    // then offers no Tailscale device, as a gateway without the helper never does.
    if (cache) {
      const goCache = join(resolve(cache), "tailnet-helper-go");
      mkdirSync(goCache, { recursive: true });
      mkdirSync(dirname(join(input, GO_CACHE_DIR)), { recursive: true });
      symlinkSync(goCache, join(input, GO_CACHE_DIR), windows ? "junction" : "dir");
    }
    const helper = join(
      dirname(join(target, directoryOf("@omnesis/gateway"))),
      relative(dirname(HELPER_DIR), helperProgram(windows)),
    );
    execFileSync(
      node,
      [
        join(input, "scripts/tailnet-helper/build.mjs"),
        "--os",
        windows ? "windows" : platform,
        "--arch",
        architecture === "x64" ? "amd64" : "arm64",
        "--out",
        helper,
        ...(tailscaleHelper === "best-effort" ? ["--best-effort"] : []),
      ],
      { cwd: input, env, stdio: "inherit" },
    );
    const tailscaleHelperPresent = existsSync(helper);
    if (tailscaleHelper === "required" && !tailscaleHelperPresent)
      throw new Error("The Tailscale helper build finished without writing the helper program");
    stageCodexNotices({
      target,
      architecture,
      platform,
      dependencyRoots: [
        join(target, "node_modules"),
        ...entries.map((entry) => join(target, directoryOf(entry.pkg.name), "node_modules")),
      ],
    });
    for (const notice of ["LICENSE", "THIRD_PARTY_NOTICES.md", "TRADEMARKS.md"])
      cpSync(join(repo, notice), join(target, notice));
    await finalize({
      target,
      distribution,
      input,
      node,
      staged,
      tailscaleHelperPresent,
      directoryOf,
      env,
      scratch,
    });
    return target;
  } catch (error) {
    // target is exclusively created by stageRuntime during this invocation.
    retain = error?.cleanupFailure !== undefined;
    if (ownsTarget && !retain) rmSync(target, { recursive: true, force: true });
    throw error;
  } finally {
    // Windows can keep a program or library that ran from here in use for a while.
    if (!retain) removeScratch(scratch);
  }
}
