// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { isStableReleaseVersion } from "./release-check.js";

const MAX_METADATA_BYTES = 64 * 1024;
const brewReceipt = z.object({
  source: z.object({
    tap: z.string().regex(/^[a-z0-9][a-z0-9_.-]*\/[a-z0-9][a-z0-9_.-]*$/iu),
    path: z.string().optional(),
  }),
});

// Use the local APT policy, including pins. Do not refresh lists or write caches.
function aptCandidate(signal?: AbortSignal): Promise<string | null> {
  return new Promise((accept) => {
    execFile(
      "/usr/bin/apt-cache",
      ["-o", "Dir::Cache::pkgcache=", "-o", "Dir::Cache::srcpkgcache=", "policy", "omnesis"],
      {
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
        cwd: "/",
        encoding: "utf8",
        maxBuffer: MAX_METADATA_BYTES,
        timeout: 10_000,
        signal,
      },
      (error, stdout) => {
        if (error) return accept(null);
        const candidates = stdout.split("\n").filter((line) => /^\s+Candidate:/u.test(line));
        const match = candidates[0]?.match(/^\s+Candidate: (([\d.]+)-[1-9]\d*)$/u);
        accept(
          candidates.length === 1 && match && isStableReleaseVersion(match[2]) ? match[1] : null,
        );
      },
    );
  });
}

async function metadata(path: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_METADATA_BYTES) throw new Error("Invalid brew metadata");
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== stat.size) throw new Error("Incomplete brew metadata");
    return bytes.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

// Match only the formula produced by scripts/distribution/brew.mjs. An operator
// can promote a Mac-only release, so a version line alone is insufficient.
function formulaVersion(text: string): string | null {
  if (!text.startsWith("class Omnesis < Formula\n")) return null;
  const versions = text.split("\n").filter((line) => /^\s*version\b/u.test(line));
  const version = versions[0]?.match(/^ {2}version "([\d.]+)"$/u)?.[1];
  if (versions.length !== 1 || !isStableReleaseVersion(version)) return null;
  const os = process.platform === "darwin" ? "macos" : process.platform;
  const cpu = process.arch === "arm64" ? "arm" : "intel";
  const block = text.split(`\n  on_${os} do\n`)[1]?.split("\n  end")[0];
  const url = block?.split(`    on_${cpu} do\n`)[1]?.split("\n")[0];
  const filename = `Omnesis-${version}-${process.platform}-${process.arch}.tar.gz`;
  return url?.startsWith('      url "') && url.endsWith(`/${filename}"`) ? version : null;
}

async function brewCandidate(root: string, signal?: AbortSignal): Promise<string | null> {
  const keg = dirname(root);
  const prefix = resolve(keg, "../../..");
  if (!isAbsolute(root) || root !== join(prefix, "Cellar", "omnesis", basename(keg), "libexec"))
    return null;
  const { source } = brewReceipt.parse(
    JSON.parse(await metadata(join(keg, "INSTALL_RECEIPT.json"), signal)),
  );
  const [owner, tap] = source.tap.toLowerCase().split("/");
  // Apple silicon normally keeps Library directly in the prefix. Intel and
  // Linux normally use the Homebrew subdirectory. Never follow arbitrary paths
  // from the receipt, or evaluate the Ruby formula in the gateway.
  for (const repository of [prefix, join(prefix, "Homebrew")]) {
    const path = join(
      repository,
      "Library",
      "Taps",
      owner,
      `homebrew-${tap}`,
      "Formula",
      "omnesis.rb",
    );
    if (source.path && source.path !== path) continue;
    try {
      return formulaVersion(await metadata(path, signal));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return null;
}

/** Exact installable version in the last locally refreshed package metadata, including Debian revision. */
export async function managerCandidate(
  install: { method: "brew" | "apt"; rootDir: string },
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    signal?.throwIfAborted();
    const candidate =
      install.method === "brew"
        ? await brewCandidate(install.rootDir, signal)
        : install.rootDir === "/usr/lib/omnesis"
          ? await aptCandidate(signal)
          : null;
    return signal?.aborted ? null : candidate;
  } catch {
    return null;
  }
}
