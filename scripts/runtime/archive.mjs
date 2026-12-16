// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  createReadStream,
  createWriteStream,
  lstatSync,
  readdirSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { link, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { assertRuntimeDependencyLinks } from "../desktop/runtime-assets.mjs";

// Use the CLI's pinned tar-stream, not a transitive dependency of build tooling.
const { pack } = createRequire(new URL("../../packages/cli/package.json", import.meta.url))(
  "tar-stream",
);

/** No host paths, timestamps, ownership, inherited write bits or hardlinks. */
async function addDirectory(writer, root, directory = root) {
  for (const child of readdirSync(directory).sort()) {
    const path = join(directory, child);
    const name = relative(root, path);
    const info = lstatSync(path);
    const header = { name, mtime: new Date(0), mode: info.mode & 0o111 ? 0o755 : 0o644 };
    if (info.isFile()) {
      await pipeline(createReadStream(path), writer.entry({ ...header, size: info.size }));
    } else if (info.isDirectory() || info.isSymbolicLink()) {
      const attrs = info.isDirectory()
        ? { type: "directory", mode: 0o755 }
        : { type: "symlink", linkname: readlinkSync(path) };
      await new Promise((done, fail) => {
        writer.entry({ ...header, ...attrs }, (err) => (err ? fail(err) : done())).end();
      });
      if (info.isDirectory()) await addDirectory(writer, root, path);
    } else throw new Error(`Unsupported runtime entry: ${name}`);
  }
}

/** Publish an archive only after the final compressed byte, without clobbering another run. */
export async function archiveRuntime(directory, destination) {
  const root = realpathSync(directory);
  const output = resolve(destination);
  await mkdir(dirname(output), { recursive: true });
  const parent = realpathSync(dirname(output));
  if (parent === root || parent.startsWith(root + sep))
    throw new Error("The archive must be outside the runtime");
  assertRuntimeDependencyLinks(root, { entries: [] });
  const scratch = await mkdtemp(join(parent, ".archive-"));
  const temporary = join(scratch, "runtime.tar.gz");
  try {
    const writer = pack();
    const stream = pipeline(writer, createGzip(), createWriteStream(temporary, { flags: "wx" }));
    try {
      await Promise.all([stream, addDirectory(writer, root).then(() => writer.finalize())]);
    } finally {
      writer.destroy();
      await stream.catch(() => {});
    }
    await link(temporary, output);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
