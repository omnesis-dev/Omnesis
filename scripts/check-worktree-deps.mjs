#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Compares installed packages with the versions a package-lock.json pins, and
// reports every package that is missing or at another version.
//
// A secondary worktree takes its third-party dependencies from an install made
// elsewhere (see scripts/setup-worktree.sh). When that install predates the
// branch's lockfile, tests and typechecks fail for reasons unrelated to the
// change under test: a missing module, a native binding at the wrong version, a
// formatter that disagrees with CI. This check names the drift in under a
// second, before any of that is run.
//
//   check-worktree-deps.mjs [--lock <dir>] [--installed <dir>] [--quiet]
//   check-worktree-deps.mjs --key [--lock <dir>]
//   check-worktree-deps.mjs --nested [--lock <dir>]
//
// --lock names the checkout whose package-lock.json is the reference and
// --installed the checkout whose node_modules is examined; both default to the
// current directory. --key prints the identifier of the exact install the
// lockfile describes on this host. --nested prints every node_modules directory
// below the root one that the lockfile fills.
//
// Exit status: 0 when the install matches the lockfile, 1 when it does not,
// 2 when the lockfile cannot be read.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { arch, platform } from "node:process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** A lockfile entry is installable here unless it names another OS or CPU. */
function targetsThisHost(entry) {
  const matches = (allowed, actual) => {
    if (!Array.isArray(allowed) || allowed.length === 0) return true;
    const denied = allowed.filter((value) => value.startsWith("!")).map((value) => value.slice(1));
    const wanted = allowed.filter((value) => !value.startsWith("!"));
    if (denied.includes(actual)) return false;
    return wanted.length === 0 || wanted.includes(actual);
  };
  return matches(entry.os, platform) && matches(entry.cpu, arch);
}

/**
 * Lists the lockfile's packages whose installed copy is absent or at another
 * version. Workspace links and packages for another platform are skipped; an
 * optional package that is absent is skipped too, because npm leaves it out
 * when its build fails.
 */
export function findDependencyDrift(lockRoot, installedRoot = lockRoot) {
  const lock = JSON.parse(readFileSync(join(lockRoot, "package-lock.json"), "utf8"));
  const drift = [];
  for (const [location, entry] of Object.entries(lock.packages ?? {})) {
    if (location === "" || entry.link === true || !location.includes("node_modules/")) continue;
    if (!targetsThisHost(entry)) continue;
    const manifest = join(installedRoot, location, "package.json");
    if (!existsSync(manifest)) {
      if (entry.optional !== true && entry.devOptional !== true && entry.peer !== true) {
        drift.push({ location, wanted: entry.version, installed: null });
      }
      continue;
    }
    let installed;
    try {
      installed = JSON.parse(readFileSync(manifest, "utf8")).version;
    } catch {
      installed = "unreadable";
    }
    if (entry.version !== undefined && installed !== entry.version) {
      drift.push({ location, wanted: entry.version, installed });
    }
  }
  return drift;
}

/**
 * Identifies the install a lockfile describes on this host: the lockfile, the
 * patches applied after it, and the platform and Node ABI native packages are
 * built for.
 */
export function dependencyKey(lockRoot) {
  const hash = createHash("sha256");
  hash.update(readFileSync(join(lockRoot, "package-lock.json")));
  const patches = join(lockRoot, "patches");
  if (existsSync(patches)) {
    for (const name of readdirSync(patches).sort()) {
      hash.update(`\0${name}\0`);
      hash.update(readFileSync(join(patches, name)));
    }
  }
  hash.update(`\0${platform}-${arch}-abi${process.versions.modules}`);
  return hash.digest("hex").slice(0, 16);
}

/** Every `<workspace>/node_modules` directory the lockfile installs into. */
export function nestedInstallDirs(lockRoot) {
  const lock = JSON.parse(readFileSync(join(lockRoot, "package-lock.json"), "utf8"));
  const dirs = new Set();
  for (const location of Object.keys(lock.packages ?? {})) {
    const at = location.indexOf("/node_modules/");
    if (at > 0 && !location.startsWith("node_modules/"))
      dirs.add(`${location.slice(0, at)}/node_modules`);
  }
  return [...dirs].sort();
}

function option(name) {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

function main() {
  const lockRoot = resolve(option("--lock") ?? ".");
  const installedRoot = resolve(option("--installed") ?? lockRoot);
  const quiet = process.argv.includes("--quiet");
  let drift;
  try {
    if (process.argv.includes("--key")) {
      console.log(dependencyKey(lockRoot));
      return;
    }
    if (process.argv.includes("--nested")) {
      for (const dir of nestedInstallDirs(lockRoot)) console.log(dir);
      return;
    }
    drift = findDependencyDrift(lockRoot, installedRoot);
  } catch (error) {
    if (!quiet) console.error(`Cannot compare dependencies: ${error.message}`);
    process.exit(2);
  }
  if (drift.length === 0) {
    if (!quiet) console.log("  ✓ installed dependencies match package-lock.json");
    return;
  }
  if (quiet) process.exit(1);
  const shown = drift.slice(0, 25);
  console.error(
    `  ✗ ${drift.length} installed package(s) differ from package-lock.json in ${lockRoot}:`,
  );
  for (const { location, wanted, installed } of shown) {
    console.error(
      `      ${location}: lockfile ${wanted}, ${installed === null ? "not installed" : `installed ${installed}`}`,
    );
  }
  if (drift.length > shown.length) console.error(`      … and ${drift.length - shown.length} more`);
  console.error(
    "    Local typechecks, lint and tests can fail or pass for the wrong reason until this is fixed.",
  );
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
