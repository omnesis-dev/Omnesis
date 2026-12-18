// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createReadStream, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { createRequire } from "node:module";
import { inspectReleaseFile } from "../release/desktop-artifacts.mjs";

export const receipt = "omnesis-distribution.json";

// Validate the archive itself, independent of its filename. Release inputs
// must also have been authenticated by the release job before packaging.
async function validateArchive({ path, platform, architecture }, version) {
  const entries = new Map();
  const meta = new Map();
  // Signing an APT snapshot only needs the receipt name. Keep the signing
  // job independent of npm and any third-party package loading.
  const tar = createRequire(new URL("../../packages/cli/package.json", import.meta.url))(
    "tar-stream",
  );
  const parser = tar.extract();
  const read = pipeline(createReadStream(path), createGunzip(), parser);
  const scan = async () => {
    for await (const entry of parser) {
      const { name, type, linkname, size, mode } = entry.header;
      const key = type === "directory" ? name.replace(/\/$/u, "") : name;
      const unsafe = (p) =>
        !p || /[\\\p{Cc}]/u.test(p) || p.startsWith("/") || p === ".." || p.startsWith("../");
      if (
        unsafe(key) ||
        key.endsWith("/") ||
        posix.normalize(key) !== key ||
        key === "." ||
        entries.has(key) ||
        !["file", "directory", "symlink"].includes(type) ||
        (type === "symlink" &&
          (!linkname ||
            posix.isAbsolute(linkname) ||
            // Interior ".." could traverse through a previous symlink, so only
            // allow parent segments at the beginning of a relative target.
            posix.normalize(linkname) !== linkname ||
            /[\\\p{Cc}]/u.test(linkname) ||
            unsafe(posix.join(posix.dirname(key), linkname)))) ||
        mode & 0o7000 ||
        (type !== "symlink" && mode & 0o022)
      ) {
        throw new Error("Unsafe runtime archive entry");
      }
      entries.set(key, { type, mode });
      if (key === "runtime.json" || key === receipt) {
        if (type !== "file" || size > 1024 * 1024) throw new Error("Invalid runtime metadata");
        const chunks = [];
        for await (const chunk of entry) chunks.push(chunk);
        meta.set(key, JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } else entry.resume();
    }
  };
  await Promise.all([read, scan()]);
  for (const name of entries.keys()) {
    for (let parent = posix.dirname(name); parent !== "."; parent = posix.dirname(parent)) {
      if (entries.has(parent) && entries.get(parent).type !== "directory")
        throw new Error("Archive entry under a non-directory");
    }
  }
  const manifest = meta.get("runtime.json");
  const owner = meta.get(receipt);
  if (
    manifest?.format !== 1 ||
    manifest.productVersion !== version ||
    manifest.platform !== platform ||
    manifest.architecture !== architecture ||
    owner?.format !== 1 ||
    owner.method !== "archive" ||
    !["bin/omnesis", "bin/node"].every(
      (name) => entries.get(name)?.type === "file" && (entries.get(name).mode & 0o111) === 0o111,
    )
  ) {
    throw new Error("Runtime identity, ownership or launcher does not match the release");
  }
}

export async function releaseArchives(input, version, platforms) {
  const names = new Set(readdirSync(input));
  const archives = [];
  for (const platform of platforms) {
    for (const architecture of ["arm64", "x64"]) {
      const name = `Omnesis-${version}-${platform}-${architecture}.tar.gz`;
      if (!names.has(name)) continue;
      const path = join(input, name);
      const archive = { platform, architecture, name, path, ...inspectReleaseFile(path) };
      await validateArchive(archive, version);
      archives.push(archive);
    }
  }
  if (!archives.length) throw new Error(`No matching Omnesis ${version} runtime archives`);
  return archives;
}
