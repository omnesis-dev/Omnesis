// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectReleaseFile } from "../release/desktop-artifacts.mjs";
import { compareStableVersions, STABLE_TAG } from "../release/highest-version.mjs";

const etag = /^"[A-Za-z0-9._-]+"$/u;
const emptyHash = createHash("sha256").digest("hex");

export class R2Store {
  #credentials;
  #endpoint;
  constructor(endpoint, id, secret) {
    if (
      !/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com\/omnesis-packages\/apt$/u.test(
        endpoint,
      ) &&
      !/^http:\/\/(?:127\.0\.0\.1|localhost):[0-9]+(?:\/[A-Za-z0-9_-]+)*$/u.test(endpoint)
    )
      throw new Error("Invalid R2 endpoint");
    if (![id, secret].every((v) => typeof v === "string" && /^[a-zA-Z0-9_+/=-]+$/u.test(v)))
      throw new Error("Missing or invalid R2 credentials");
    this.#endpoint = endpoint;
    this.#credentials = `user = "${id}:${secret}"\n`;
  }

  async #request(key, file, upload, condition) {
    if (!key.split("/").every((part) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(part)))
      throw new Error("Invalid APT object name");
    const args = [
      "--disable",
      "--silent",
      "--config",
      "-",
      "--aws-sigv4",
      "aws:amz:auto:s3",
      "--connect-timeout",
      "15",
      "--max-time",
      "600",
      "--write-out",
      "%{http_code}\\n%header{etag}",
      "--header",
      `X-Amz-Content-Sha256: ${upload ? inspectReleaseFile(file).sha256 : emptyHash}`,
      "--output",
      upload ? "/dev/null" : file,
    ];
    if (upload) {
      args.push("--upload-file", file, "--header", "Cache-Control: no-cache");
      if (condition === "*") args.push("--header", "If-None-Match: *");
      else if (etag.test(condition)) args.push("--header", "If-Match: " + condition);
      else if (condition !== null) throw new Error("Invalid APT write condition");
    }
    args.push(this.#endpoint + "/" + key);
    // Avoid credentials in command arguments, inherited environments and logs.
    const result = await new Promise((resolve, reject) => {
      const fail = () => reject(new Error("R2 request failed for " + key));
      const child = execFile("curl", args, { env: { PATH: process.env.PATH } }, (err, stdout) =>
        err ? fail() : resolve(stdout),
      );
      child.stdin.on("error", fail);
      child.stdin.end(this.#credentials);
    });
    const [code, revision] = result.split("\n");
    if (!upload && code === "404") return null;
    if (upload && ["200", "201", "204"].includes(code)) return;
    if (!upload && code === "200" && etag.test(revision)) return revision;
    throw new Error(`Unexpected R2 response ${code} for ${key}`);
  }

  get(key, destination) {
    return this.#request(key, destination, false);
  }

  put(key, file, condition) {
    return this.#request(key, file, true, condition);
  }
}

const suite = "dists/stable";
const pointer = suite + "/InRelease";
const keyring = "omnesis-archive-keyring.gpg";

function verify(key, ...files) {
  const output = files.length === 1 ? ["--output", "-"] : [];
  return execFileSync("gpgv", ["--keyring", key, ...output, ...files], {
    encoding: "utf8",
    stdio: "pipe",
    env: { PATH: process.env.PATH },
  });
}

function versionOf(release) {
  const versions = release.split("\n").filter((line) => line.startsWith("X-Omnesis-Version: "));
  const tag = "v" + versions[0]?.slice("X-Omnesis-Version: ".length);
  if (versions.length !== 1 || !STABLE_TAG.test(tag))
    throw new Error("Unknown APT release version");
  return tag;
}

// Publish a closed set derived from signed metadata, never a recursive directory
// upload. Check all bytes before reserving even one immutable object name.
function publication(root, tag) {
  const immutable = new Map();
  const mutable = new Map();
  const add = (files, name) => {
    const digest = inspectReleaseFile(join(root, name)).sha256;
    files.set(name, digest);
    return digest;
  };
  add(immutable, keyring);
  add(mutable, "omnesis.sources");
  // Verify both signature forms locally. Serving a detached pair before the
  // first InRelease would let APT fall back to it on a failed initial push.
  add(mutable, pointer);
  const key = join(root, keyring);
  const release = verify(key, join(root, pointer));
  const detached = join(root, suite, "Release");
  verify(key, detached + ".gpg", detached);
  if (versionOf(release) !== tag || release.trimEnd() !== readFileSync(detached, "utf8").trimEnd())
    throw new Error("Signed APT metadata does not match release");
  for (const arch of ["amd64", "arm64"]) {
    const directory = "main/binary-" + arch;
    const deb = `pool/main/o/omnesis/omnesis_${tag.slice(1)}-1_${arch}.deb`;
    const digest = add(immutable, deb);
    for (const index of ["Packages", "Packages.gz"]) {
      const relative = directory + "/" + index;
      const name = suite + "/" + relative;
      const hash = add(mutable, name);
      const bytes = readFileSync(join(root, name));
      if (
        !release
          .split("\n")
          .some(
            (line) => line.trim().split(/\s+/u).join(" ") === `${hash} ${bytes.length} ${relative}`,
          )
      )
        throw new Error("Unsigned APT index " + name);
      if (index === "Packages") {
        const lines = bytes.toString().split("\n");
        if (!lines.includes("Filename: " + deb) || !lines.includes("SHA256: " + digest))
          throw new Error("Package differs from signed index");
      }
      for (const algorithm of ["SHA256", "SHA512"]) {
        const address = createHash(algorithm).update(bytes).digest("hex");
        const alias = [suite, directory, "by-hash", algorithm, address].join("/");
        if (add(immutable, alias) !== hash) throw new Error("Mismatched by-hash APT index");
      }
    }
  }
  return { immutable, mutable };
}

export async function promote(root, tag, store) {
  if (!STABLE_TAG.test(tag)) throw new Error("A stable release tag is required");
  root = realpathSync(root);
  const { immutable, mutable } = publication(root, tag);
  const work = mkdtempSync(join(tmpdir(), "apt-promote-"));
  try {
    const scratch = join(work, "object");
    const previous = await store.get(pointer, scratch);
    if (previous !== null) {
      const current = versionOf(verify(join(root, keyring), scratch));
      if (compareStableVersions(current, tag) > 0)
        throw new Error("Refusing to downgrade an existing APT release");
    }
    const matches = async (name, digest) =>
      (await store.get(name, scratch)) !== null && inspectReleaseFile(scratch).sha256 === digest;
    const write = async (name, digest, condition) => {
      await store.put(name, join(root, name), condition);
      if (!(await matches(name, digest))) throw new Error("Failed APT readback for " + name);
    };
    for (const [name, digest] of immutable) {
      if ((await store.get(name, scratch)) === null) await write(name, digest, "*");
      else if (inspectReleaseFile(scratch).sha256 !== digest)
        throw new Error("Immutable APT object already differs: " + name);
    }
    // Keep every prior by-hash URL and pool file. APT clients pinned to a
    // previous InRelease can finish even if a promotion fails halfway through.
    for (const [name, digest] of mutable) {
      if (name !== pointer) await write(name, digest, null);
    }
    await write(pointer, mutable.get(pointer), previous ?? "*");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const {
    R2_ACCOUNT_ID: account,
    R2_ACCESS_KEY_ID: id,
    R2_SECRET_ACCESS_KEY: secret,
    RELEASE_TAG: tag,
  } = process.env;
  if (process.argv.length !== 3 || !/^[a-f0-9]{32}$/u.test(account))
    throw new Error("Provide the snapshot directory and R2 account ID");
  const endpoint = `https://${account}.r2.cloudflarestorage.com/omnesis-packages/apt`;
  await promote(process.argv[2], tag, new R2Store(endpoint, id, secret));
}
