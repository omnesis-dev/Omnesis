// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { hashFile } from "./native-inventory.mjs";

const byName = (one, other) => (one < other ? -1 : 1);

/** Every file and link below a folder, in the same order on every machine. */
export function listTree(root) {
  const real = realpathSync(root);
  const entries = [];
  const visit = (directory) => {
    for (const name of readdirSync(directory).sort(byName)) {
      const path = join(directory, name);
      const local = relative(root, path).split(sep).join("/");
      const info = lstatSync(path);
      if (info.isDirectory()) visit(path);
      else if (info.isSymbolicLink()) {
        const target = readlinkSync(path);
        const from = relative(real, realpathSync(path));
        if (isAbsolute(target) || from === ".." || from.startsWith(`..${sep}`))
          throw new Error(`A link leaves the package: ${local}`);
        entries.push({ path: local, link: target });
      } else if (info.isFile()) {
        entries.push({ path: local, executable: (info.mode & 0o111) !== 0, bytes: info.size });
      } else throw new Error(`Unsupported file in the package: ${local}`);
    }
  };
  visit(root);
  return entries;
}

/**
 * Refuses a tree holding a binary for another processor. `architectureOf` reads one file and
 * answers null for anything that is not a binary. Returns how many binaries the tree has.
 */
export function assertTreeArchitecture(root, architecture, architectureOf) {
  let binaries = 0;
  for (const { path, link } of listTree(root)) {
    if (link !== undefined) continue;
    const found = architectureOf(join(root, path));
    if (found === null) continue;
    if (found !== architecture)
      throw new Error(`${path} is built for ${found}, not for ${architecture}`);
    binaries += 1;
  }
  if (binaries === 0) throw new Error(`No ${architecture} binary found`);
  return binaries;
}

/** One digest for the names, contents, links and executable bits of a tree. */
export async function treeDigest(root, { except = [] } = {}) {
  const digest = createHash("sha256");
  for (const { path, link, executable } of listTree(root)) {
    if (except.includes(path)) continue;
    const content = link ?? (await hashFile(join(root, path)));
    digest.update(
      `${JSON.stringify([path, link === undefined ? "file" : "link", content, executable ?? false])}\n`,
    );
  }
  return digest.digest("hex");
}
