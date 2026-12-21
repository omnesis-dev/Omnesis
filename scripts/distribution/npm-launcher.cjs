#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// No postinstall or native compilation. Verify a release archive against the
// installed npm package before unpacking, including when seeded offline.
/* eslint-disable @typescript-eslint/no-require-imports -- standalone npm bin in CommonJS */
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const {
  createReadStream,
  createWriteStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} = require("node:fs");
const { get } = require("node:https");
const { homedir } = require("node:os");
const { isAbsolute, join } = require("node:path");
const { pipeline } = require("node:stream/promises");

/* eslint-enable @typescript-eslint/no-require-imports */
function cacheDirectory(root, fallback) {
  if (!lstatSync(root, { throwIfNoEntry: false }))
    mkdirSync(root, { recursive: true, mode: 0o700 });
  const info = lstatSync(root);
  if (info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o002)) {
    if (!(info.mode & 0o020)) return root;
    if (fallback) return cacheDirectory(fallback);
  }
  throw new Error(
    `Cannot use ${root} for the npm runtime cache. Check that it is a real directory owned by you and writable only by you.`,
  );
}

function privateCache() {
  const home = homedir();
  // With umask 002, even a user's own .local or share can be group-writable.
  // Never trust that path for executable code or change shared permissions.
  // Keep the private copy usable offline if the parent permissions change.
  const fallback = join(home, ".omnesis-npm");
  if (lstatSync(fallback, { throwIfNoEntry: false })) return cacheDirectory(fallback);
  let root = home;
  for (const part of [".local", "share", "omnesis", "npm"]) {
    const sharedParent = part === ".local" || part === "share";
    root = cacheDirectory(join(root, part), sharedParent ? fallback : undefined);
    if (root === fallback) break;
  }
  return root;
}

// GitHub serves release assets via one signed CDN redirect. Never forward
// credentials, expose the signed URL in diagnostics, or accept an arbitrary host.
async function fetchRelease(url, signal, request = get) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await new Promise((resolve, reject) => {
      request(url, { signal, agent: false, rejectUnauthorized: true }, resolve).on("error", reject);
    });
    if (response.statusCode === 200) return response;
    response.destroy();
    if (attempt || ![301, 302, 303, 307, 308].includes(response.statusCode)) break;
    const target = new URL(response.headers.location);
    if (
      target.origin !== "https://release-assets.githubusercontent.com" ||
      target.username ||
      target.password
    )
      break;
    url = target;
  }
  throw new Error("Release archive unavailable");
}

async function stageArchive(target, url, expected) {
  const signal = AbortSignal.timeout(15 * 60 * 1000);
  const seed = process.env.OMNESIS_RUNTIME_ARCHIVE;
  let source;
  if (seed !== undefined) {
    if (!isAbsolute(seed) || !lstatSync(seed).isFile())
      throw new Error("OMNESIS_RUNTIME_ARCHIVE must name an absolute, regular file.");
    source = createReadStream(seed);
  } else {
    if (process.env.OMNESIS_RUNTIME_MODE === "test" || process.env.npm_config_offline === "true") {
      throw new Error("Set OMNESIS_RUNTIME_ARCHIVE to seed this release offline.");
    }
    process.stderr.write("Downloading the Omnesis runtime for this computer…\n");
    source = await fetchRelease(url, signal).catch(() => {
      throw new Error(
        "Could not download the Omnesis release. Retry or set OMNESIS_RUNTIME_ARCHIVE to a local copy.",
      );
    });
  }
  let length = 0;
  const hash = createHash("sha256");
  await pipeline(
    source,
    async function* (stream) {
      for await (const chunk of stream) {
        length += chunk.length;
        if (length > expected.bytes) throw new Error("Omnesis archive exceeds its expected size.");
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(target, { flags: "wx", mode: 0o600 }),
    { signal },
  );
  if (length !== expected.bytes || hash.digest("hex") !== expected.sha256)
    throw new Error("Omnesis archive checksum mismatch.");
}

async function start() {
  if (typeof process.execve !== "function")
    throw new Error("Upgrade Node to a supported release before starting Omnesis.");
  const { version, archives } = JSON.parse(
    readFileSync(join(__dirname, "../package.json"), "utf8"),
  );
  const key = `${process.platform}-${process.arch}`;
  const expected = archives[key];
  if (
    !expected ||
    (process.platform === "linux" && !process.report.getReport().header.glibcVersionRuntime)
  ) {
    throw new Error("This Omnesis release requires a supported macOS or glibc Linux platform.");
  }
  const receipt = JSON.stringify({
    format: 1,
    method: "npm-platform",
    launcher: __filename,
    node: process.execPath,
  });
  const id = createHash("sha256").update(receipt).update(expected.sha256).digest("hex");
  const base = privateCache();
  const runtime = join(base, id);
  const marker = "omnesis-distribution.json";
  if (!lstatSync(runtime, { throwIfNoEntry: false })) {
    const scratch = mkdtempSync(join(base, ".unpack-"));
    try {
      const archive = join(scratch, "runtime.tar.gz"),
        staging = join(scratch, "runtime");
      mkdirSync(staging, { mode: 0o700 });
      const url = new URL(
        `https://github.com/omnesis-dev/Omnesis/releases/download/v${version}/Omnesis-${version}-${key}.tar.gz`,
      );
      await stageArchive(archive, url, expected);
      execFileSync("/usr/bin/tar", ["-xzf", archive, "-C", staging], {
        env: { PATH: "/usr/bin:/bin" },
      });
      writeFileSync(join(staging, marker), receipt);
      try {
        renameSync(staging, runtime);
      } catch (error) {
        // Another invocation can publish the same immutable copy first.
        if (!["ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
      }
    } finally {
      rmSync(scratch, { force: true, recursive: true });
    }
  }
  const info = lstatSync(runtime);
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid() ||
    info.mode & 0o022 ||
    readFileSync(join(runtime, marker), "utf8") !== receipt
  ) {
    throw new Error(`Unexpected Omnesis npm runtime ownership. Check ${base}.`);
  }
  const launcher = join(runtime, "bin/omnesis");
  delete process.env.OMNESIS_RUNTIME_ARCHIVE;
  process.execve(launcher, [launcher, ...process.argv.slice(2)], process.env);
}

module.exports = { fetchRelease };
if (require.main === module)
  start().catch((error) => {
    process.stderr.write(`omnesis: ${error.message}\n`);
    process.exitCode = 1;
  });
