// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  compareStableReleaseVersions,
  NPM_PLATFORM_ENTRY,
  type InstallMethod,
} from "@omnesis/core/release-check";
import { CliError, EXIT_USER_ERROR } from "../utils.js";
import { distributionService } from "../service/distribution.js";
import { SERVICE_BASE_PATH } from "../service/units.js";
import { stableNodeBinDir } from "../service/node-bin-dir.js";
import { captureOwnedSourceLauncher, captureRegularFile } from "./package-migration-files.js";
import { assertCompletedSourceState } from "./package-migration-plan.js";

export type Method = "source" | "npm" | "brew" | "apt";
export function refuseSwitch(message: string): never {
  throw new CliError(message, EXIT_USER_ERROR);
}
export function methodName(method: string): Method {
  if (method === "npm-platform") return "npm";
  if (method === "source" || method === "apt" || method === "brew" || method === "npm")
    return method;
  refuseSwitch(
    "Choose source, npm, brew or apt for a local headless installation. For Desktop, use the app to join an existing library.",
  );
}

export function checkVersion(current: string, target: string) {
  const order = compareStableReleaseVersions(current, target);
  if (order === null) refuseSwitch("Switch methods only between stable releases.");
  if (order > 0) refuseSwitch(`Refusing to downgrade Omnesis from ${current} to ${target}.`);
}

export const sourceBin = () => join(homedir(), ".local/bin/omnesis");

export function sourceRoot(content: string) {
  const root = /^SOURCE_ROOT='(.+)'$/mu.exec(content)?.[1]?.replaceAll(`'"'"'`, "'");
  if (!root || !isAbsolute(root)) refuseSwitch("Use an installer-managed source launcher.");
  return root;
}

export function sourceProof(bin: string, config: string, version: string, installedRoot?: string) {
  const root = installedRoot ?? resolve(bin, "../../..");
  const checked = realpathSync(root);
  if (!installedRoot && bin !== sourceBin() && bin !== join(checked, ".git/omnesis-bin/omnesis"))
    refuseSwitch("Use the launcher printed by --prepare-source.");
  const launcher = captureOwnedSourceLauncher(bin, checked, config, homedir());
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: checked,
      encoding: "utf8",
      timeout: 30000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  if (
    git("config", "--local", "--no-includes", "--get-all", "omnesis.install") !== "managed" ||
    git("status", "--porcelain")
  )
    refuseSwitch("Use a clean installer-managed checkout.");
  const commit = git("rev-parse", "HEAD");
  if (
    !/^([0-9a-f]{40})$/u.test(commit) ||
    git("rev-parse", "refs/tags/v" + version + "^{commit}") !== commit
  )
    refuseSwitch("Switch from a tagged source release only.");
  if (installedRoot) assertCompletedSourceState(config, checked, commit);
  return { rootDir: checked, commit, launcher };
}

// The user's PATH may contain shared workspaces. Never auto-execute a
// package (or its Node interpreter) another unprivileged account can replace.
function trustedPath(path: string) {
  for (let part = path; ; part = dirname(part)) {
    const stat = statSync(part);
    if (
      (stat.uid !== 0 && stat.uid !== process.getuid?.()) ||
      ((stat.mode & 0o022) !== 0 &&
        !(stat.isDirectory() && (stat.mode & 0o1000) !== 0 && stat.uid === 0))
    )
      refuseSwitch("Use a private, trusted package prefix or specify a verified launcher.");
    if (part === dirname(part)) break;
  }
}

function candidate(method: Method, specified?: string) {
  if (specified !== undefined) {
    if (!isAbsolute(specified) || /[\r\n:]/u.test(specified))
      refuseSwitch("Use an absolute --target-bin path.");
    return resolve(specified);
  }
  if (method === "source") return sourceBin();
  if (method === "apt") return "/usr/bin/omnesis";
  const hits = new Set<string>();
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!isAbsolute(dir)) continue;
    const path = join(dir, "omnesis");
    if (!existsSync(path)) continue;
    const target = realpathSync(path);
    if (
      method === "npm"
        ? target.endsWith("/lib/" + NPM_PLATFORM_ENTRY)
        : target.includes("/Cellar/omnesis/")
    )
      hits.add(path);
  }
  if (hits.size !== 1)
    refuseSwitch("Install the target package first and specify its absolute --target-bin path.");
  return [...hits][0]!;
}

function releaseManifest(path: string, name: string) {
  const manifest: unknown = JSON.parse(captureRegularFile(path).content);
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !("name" in manifest) ||
    manifest.name !== name ||
    !("version" in manifest) ||
    typeof manifest.version !== "string"
  )
    refuseSwitch("Cannot verify the target release manifest.");
  return manifest.version;
}

export function launcherVersion(
  command: string,
  config: string,
  nodeBinDir: string,
  timeout = 120_000,
) {
  try {
    return execFileSync(command, ["--version"], {
      cwd: homedir(),
      encoding: "utf8",
      timeout,
      env: {
        ...process.env,
        PATH: nodeBinDir + ":" + SERVICE_BASE_PATH,
        OMNESIS_CONFIG_DIR: config,
      },
      stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  } catch (error) {
    // The CLI reads a bare ETIMEDOUT as a gateway that does not answer.
    if ((error as NodeJS.ErrnoException).code === "ETIMEDOUT")
      refuseSwitch(
        `${command} --version did not finish within ${timeout / 1000} seconds. Check that it runs, then retry.`,
      );
    throw error;
  }
}

export function inspectTarget(
  method: Method,
  config: string,
  current: string,
  install: InstallMethod,
  specified?: string,
) {
  const bin = candidate(method, specified);
  if (!existsSync(bin))
    refuseSwitch("Prepare the target first, then pass its launcher with --target-bin.");
  const real = realpathSync(bin);
  if (!specified && method === "brew") {
    trustedPath(bin);
    trustedPath(real);
  }
  const path = (process.env.PATH ?? "")
    .split(":")
    .filter(
      (dir) => isAbsolute(dir) && !("rootDir" in install && dir === join(install.rootDir, "bin")),
    )
    .join(":");
  let command: string;
  let nodeBinDir: string;
  let source;
  let declared: string | undefined;
  if (method === "source" || method === "npm") {
    if (method === "npm") {
      if (
        !real.endsWith("/lib/" + NPM_PLATFORM_ENTRY) ||
        bin !== join(real.slice(0, -("lib/" + NPM_PLATFORM_ENTRY).length), "bin/omnesis")
      )
        refuseSwitch("Use a global @omnesis/omnesis launcher.");
      if (!specified) {
        trustedPath(bin);
        trustedPath(real);
        trustedPath(resolve(real, "../../package.json"));
      }
      declared = releaseManifest(resolve(real, "../../package.json"), "@omnesis/omnesis");
      checkVersion(current, declared);
      command = bin;
    } else {
      const root = sourceRoot(captureRegularFile(bin).content);
      declared = releaseManifest(join(root, "packages/cli/package.json"), "omnesis");
      checkVersion(current, declared);
      source = sourceProof(bin, config, declared, bin === sourceBin() ? root : undefined);
      if (source.rootDir !== root) refuseSwitch("Source launcher root mismatch.");
      command = sourceBin();
    }
    const node = path
      .split(":")
      .filter(isAbsolute)
      .map((dir) => join(dir, "node"))
      .find(existsSync);
    if (!node) refuseSwitch("Install a supported Node runtime for source or npm first.");
    const resolved = realpathSync(node);
    if (!specified) {
      trustedPath(node);
      trustedPath(resolved);
    }
    nodeBinDir = stableNodeBinDir(resolved);
  } else {
    const entry = resolve(real, "../../packages/cli/dist/index.js");
    const binding = distributionService(entry, bin);
    if (!binding || binding.method !== method)
      refuseSwitch("The target is not a verified launcher of the requested package.");
    ({ command, nodeBinDir } = binding);
  }
  const version = launcherVersion(
    bin,
    source && bin !== sourceBin()
      ? join(source.rootDir, ".git", "omnesis-bin", "preview-profile")
      : config,
    nodeBinDir,
  );
  checkVersion(current, version);
  if (declared && declared !== version)
    refuseSwitch("Target manifest and executable report different versions.");
  const name = method === "npm" ? "npm-platform" : method;
  return {
    method: name,
    command,
    nodeBinDir,
    version,
    source,
    real,
  } as const;
}
