// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { basename, isAbsolute, join, resolve, sep } from "node:path";
import type { DetectFs, InstallMethod } from "./release-check.js";

export const NPM_PLATFORM_ENTRY = join("node_modules", "@omnesis", "omnesis", "bin", "omnesis.cjs");

/** A receipt only restricts what may run. It never grants permission to execute a manager. */
export type Distribution =
  | { method: "brew" | "apt" | "archive"; rootDir: string }
  | { method: "npm-platform"; rootDir: string; launcher: string; node: string }
  | { method: "invalid-distribution" };

export function isDistribution(install: InstallMethod): install is Distribution {
  return (
    install.method === "brew" ||
    install.method === "apt" ||
    install.method === "archive" ||
    install.method === "npm-platform" ||
    install.method === "invalid-distribution"
  );
}

/** Safe to relay to a peer. Include neither paths nor executable text from disk. */
export function distributionUpdateHint(install: Distribution): string {
  const hints = {
    apt: "Update the omnesis Debian package through APT",
    brew: "Upgrade the omnesis formula through Homebrew",
    "npm-platform": "Update @omnesis/omnesis through npm in the original installation prefix",
    archive: "Replace the standalone Omnesis archive with a verified release",
    "invalid-distribution":
      "The Omnesis distribution receipt is incomplete or invalid. Repair the installation",
  };
  return `${hints[install.method]} on this host, then restart its Omnesis services.`;
}

function readObject(fs: DetectFs, path: string): Record<string, unknown> {
  if (fs.realpath(path) !== path) throw new Error("Unexpected distribution metadata link");
  const value: unknown = JSON.parse(fs.readFile(path));
  if (typeof value !== "object" || !value || Array.isArray(value)) {
    throw new Error("Expected distribution metadata");
  }
  return value as Record<string, unknown>;
}

/** Only trust evidence beside the known compiled entry, never in an arbitrary ancestor. */
export function distributionAtEntry(entry: string, fs: DetectFs): Distribution | null {
  const rootDir = resolve(entry, "../../../..");
  if (
    !["cli", "gateway", "collector"].some(
      (pkg) => join(rootDir, "packages", pkg, "dist", "index.js") === entry,
    )
  )
    return null;
  const receipt = join(rootDir, "omnesis-distribution.json");
  const manifest = join(rootDir, "runtime.json");
  const bundled =
    fs.exists(join(rootDir, "bin", "node")) && fs.exists(join(rootDir, "bin", "omnesis"));
  if (!bundled && !fs.exists(receipt) && !fs.exists(manifest)) return null;

  const invalid = { method: "invalid-distribution" } as const;
  try {
    const { format, method, launcher, node } = readObject(fs, receipt);
    const runtime = readObject(fs, manifest);
    if (
      format !== 1 ||
      runtime.format !== 1 ||
      typeof runtime.productVersion !== "string" ||
      !runtime.productVersion ||
      !bundled
    )
      return invalid;
    if (method === "brew" || method === "apt" || method === "archive") return { method, rootDir };
    if (
      method === "npm-platform" &&
      typeof launcher === "string" &&
      isAbsolute(launcher) &&
      launcher.endsWith(sep + NPM_PLATFORM_ENTRY) &&
      typeof node === "string" &&
      isAbsolute(node) &&
      basename(node) === "node"
    ) {
      return { method, rootDir, launcher, node };
    }
    return invalid;
  } catch {
    // An unreadable receipt must never fall through to a parent checkout or npm prefix.
    return invalid;
  }
}
