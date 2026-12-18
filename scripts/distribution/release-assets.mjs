// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspectReleaseFile, readDesktopReleasePolicy } from "../release/desktop-artifacts.mjs";

// Closed list shared by staging, draft uploads and recovery. No globs over a
// runner's output at upload time. The tap uses the already verified DMGs.
function assets(directory, { version, sha }) {
  const policy = readDesktopReleasePolicy(directory);
  if (!policy || version !== policy.version || sha !== policy.sha)
    throw new Error("Distribution requires this run's release binding");
  const path = join(directory, "distribution");
  const names = [
    ...["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"].map(
      (target) => `Omnesis-${version}-${target}.tar.gz`,
    ),
    ...["amd64", "arm64"].map((arch) => `omnesis_${version}-1_${arch}.deb`),
    `omnesis-omnesis-${version}.tgz`,
    `Omnesis-${version}-homebrew.tar.gz`,
  ].sort();
  if (JSON.stringify(names) !== JSON.stringify(readdirSync(path).sort()))
    throw new Error("Incomplete or unexpected distribution files");
  return names.map((name) => {
    const file = join(path, name);
    return { name, path: file, ...inspectReleaseFile(file) };
  });
}
function manifest({ version, sha }, files) {
  return (
    JSON.stringify({
      format: 1,
      version,
      sha,
      files: files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
    }) + "\n"
  );
}
export function writeDistributionManifest(directory, binding) {
  const files = assets(directory, binding);
  writeFileSync(join(directory, "distribution.json"), manifest(binding, files), { flag: "wx" });
}
export function releaseAssets(directory, binding) {
  const file = join(directory, "distribution.json");
  inspectReleaseFile(file, 8192);
  const files = assets(directory, binding);
  if (readFileSync(file, "utf8") !== manifest(binding, files))
    throw new Error("Distribution assets differ from the release manifest");
  return files;
}
if (import.meta.main)
  writeDistributionManifest(process.argv[2], {
    version: process.env.RELEASE_TAG?.slice(1),
    sha: process.env.RELEASE_SHA,
  });
