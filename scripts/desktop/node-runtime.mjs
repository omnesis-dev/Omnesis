// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { hashFile } from "./native-inventory.mjs";

export const NODE_RUNTIME = JSON.parse(
  await readFile(new URL("./node-runtime.json", import.meta.url), "utf8"),
);

export function nodeArchiveSpec(architecture, platform = "darwin") {
  if (
    !["darwin", "linux", "win32"].includes(platform) ||
    !Object.hasOwn(NODE_RUNTIME[platform], architecture)
  )
    throw new Error(`Unsupported runtime target: ${platform}-${architecture}`);
  const sha256 = NODE_RUNTIME[platform][architecture];
  const [system, type] = platform === "win32" ? ["win", "zip"] : [platform, "tar.gz"];
  const filename = `node-v${NODE_RUNTIME.version}-${system}-${architecture}.${type}`;
  return {
    filename,
    sha256,
    url: `https://nodejs.org/download/release/v${NODE_RUNTIME.version}/${filename}`,
  };
}

// Intel builders can lose connectivity through several short attempts. Match
// the connection backoff for desktop analytics sources. Only repeat a GET
// that failed to connect, never a redirect, HTTP response or checksum failure.
const CONNECT_RETRY_DELAYS_MS = [5_000, 20_000, 60_000];

async function fetchNodeArchive(url, fetchArchive, wait) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchArchive(url, { redirect: "error" });
    } catch (error) {
      if (
        error?.cause?.code !== "UND_ERR_CONNECT_TIMEOUT" ||
        attempt >= CONNECT_RETRY_DELAYS_MS.length
      )
        throw error;
      await wait(CONNECT_RETRY_DELAYS_MS[attempt]);
    }
  }
}

/** Download only the official pinned archive; cached files are verified again. */
export async function acquireNodeArchive(
  architecture,
  cache,
  fetchArchive = fetch,
  platform = "darwin",
  wait = delay,
) {
  const spec = nodeArchiveSpec(architecture, platform);
  await mkdir(cache, { recursive: true });
  const path = join(cache, spec.filename);
  try {
    if ((await hashFile(path)) === spec.sha256) return path;
    throw new Error(`Cached Node archive checksum mismatch: ${path}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temporary = `${path}.download-${randomUUID()}`;
  try {
    const response = await fetchNodeArchive(spec.url, fetchArchive, wait);
    if (!response.ok) throw new Error(`Node archive download failed: ${response.status}`);
    await writeFile(temporary, Buffer.from(await response.arrayBuffer()), { flag: "wx" });
    if ((await hashFile(temporary)) !== spec.sha256)
      throw new Error("Node archive checksum mismatch");
    await rename(temporary, path);
    return path;
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Where an unpacked archive holds its parts. */
export function nodeDistribution(root, platform = "darwin") {
  return platform === "win32"
    ? { bin: root, node: join(root, "node.exe"), npm: join(root, "node_modules/npm") }
    : {
        bin: join(root, "bin"),
        node: join(root, "bin/node"),
        npm: join(root, "lib/node_modules/npm"),
      };
}

/** The tar of Windows itself also reads zip archives; another one can come first on PATH. */
function unpacker(platform) {
  if (platform !== "win32") return { program: "tar", flags: "-xzf" };
  const root = process.env.SystemRoot;
  if (!root) throw new Error("The Windows directory is unknown");
  return { program: join(root, "System32", "tar.exe"), flags: "-xf" };
}

/** Extraction follows checksum validation; untrusted archives are never expanded. */
export async function extractNodeArchive(
  archive,
  architecture,
  output,
  run = execFileSync,
  platform = "darwin",
) {
  const spec = nodeArchiveSpec(architecture, platform);
  if ((await hashFile(archive)) !== spec.sha256) throw new Error("Node archive checksum mismatch");
  const { program, flags } = unpacker(platform);
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  try {
    run(program, [flags, archive, "--strip-components=1", "-C", output], { stdio: "inherit" });
    return output;
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}
