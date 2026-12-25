// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { inspectReleaseFile } from "../release/desktop-artifacts.mjs";
import { compareStableVersions } from "../release/highest-version.mjs";
import { receipt } from "./archives.mjs";

export const DEBIAN_MAINTAINER = "Omnesis <contact@omnesis.dev>";

// No maintainer scripts. dpkg installs code; user-owned setup manages state.
export function buildDebs({ archives, output, version, revision }) {
  if (!/^[1-9][0-9]*$/u.test(revision)) throw new Error("Use a positive integer Debian revision");
  for (const archive of archives) {
    const architecture = archive.architecture === "x64" ? "amd64" : "arm64";
    const root = mkdtempSync(join(output, "deb-"));
    const runtime = join(root, "usr/lib/omnesis");
    const control = join(root, "DEBIAN");
    const doc = join(root, "usr/share/doc/omnesis");
    const bin = join(root, "usr/bin");
    for (const dir of [runtime, control, doc, bin]) mkdirSync(dir, { recursive: true });
    execFileSync(
      "tar",
      ["--extract", "--gzip", "--no-same-owner", "--file", archive.path, "--directory", runtime],
      { env: { PATH: process.env.PATH } },
    );
    writeFileSync(join(runtime, receipt), '{"format":1,"method":"apt"}\n');
    symlinkSync("../lib/omnesis/bin/omnesis", join(bin, "omnesis"));
    copyFileSync(new URL("../../LICENSE", import.meta.url), join(doc, "copyright"));
    writeFileSync(
      join(control, "control"),
      `Package: omnesis
Version: ${version}-${revision}
Section: utils
Priority: optional
Architecture: ${architecture}
Maintainer: ${DEBIAN_MAINTAINER}
Homepage: https://omnesis.dev
Depends: ca-certificates, curl, libc6 (>= 2.35), libgcc-s1, libstdc++6 (>= 12), libatomic1
Description: Private library gateway, collector and command-line interface
 Run omnesis setup as your own user to host a library or join one.
`,
    );
    // The build account can have a private umask. dpkg installs as root,
    // but every user must be able to traverse the tree and run the CLI.
    execFileSync("chmod", ["-R", "u=rwX,go=rX", root]);
    execFileSync("dpkg-deb", [
      "--build",
      "--root-owner-group",
      "-Zgzip",
      "-z2",
      root,
      join(output, `omnesis_${version}-${revision}_${architecture}.deb`),
    ]);
    rmSync(root, { recursive: true });
  }
}

/**
 * Build a complete replacement snapshot. Include previous .debs in the input
 * to retain them. Only this step has any reason to access a signing key.
 */
export function buildRepository({ input, output, baseUrl, fingerprint, version, signing }) {
  if (!/^[0-9A-Fa-f]{40}$/u.test(fingerprint))
    throw new Error("Use a full --signing-key fingerprint");
  const pool = "pool/main/o/omnesis";
  mkdirSync(join(output, pool), { recursive: true });
  const architectures = new Set();
  const current = new Map();
  for (const file of readdirSync(input)
    .sort()
    .filter((file) => file.endsWith(".deb"))) {
    const parts = /^omnesis_([0-9]+\.[0-9]+\.[0-9]+)-([1-9][0-9]*)_(amd64|arm64)\.deb$/u.exec(file);
    if (!parts) throw new Error("Unexpected Debian package in repository input");
    const [, product, revision, arch] = parts;
    const path = join(input, file);
    inspectReleaseFile(path);
    const metadata = execFileSync(
      "dpkg-deb",
      ["--show", "--showformat", "${Package}_${Version}_${Architecture}.deb", path],
      { encoding: "utf8" },
    );
    if (metadata !== file) throw new Error("Debian metadata differs from filename");
    architectures.add(arch);
    if (compareStableVersions(product, version) > 0)
      throw new Error("A newer release already exists in the APT input");
    if (product === version && BigInt(revision) > (current.get(arch) ?? 0n))
      current.set(arch, BigInt(revision));
    copyFileSync(path, join(output, pool, file));
  }
  if (!baseUrl.startsWith("file:") && (!current.has("amd64") || !current.has("arm64"))) {
    throw new Error("An HTTPS repository requires both amd64 and arm64 packages for this release");
  }
  if (current.size !== architectures.size || new Set(current.values()).size !== 1) {
    throw new Error("Repository needs a matching current revision for each architecture");
  }
  const suite = "dists/stable";
  for (const arch of architectures) {
    const dir = join(output, suite, "main", "binary-" + arch);
    mkdirSync(dir, { recursive: true });
    const packages = execFileSync("apt-ftparchive", ["--arch", arch, "packages", pool], {
      cwd: output,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!packages.length) throw new Error("Empty Packages index");
    writeFileSync(join(dir, "Packages"), packages);
    writeFileSync(join(dir, "Packages.gz"), gzipSync(packages));
  }
  const release = execFileSync("apt-ftparchive", ["release", suite], {
    cwd: output,
    encoding: "utf8",
  });
  // A client may still hold the preceding InRelease while the canonical
  // Packages paths change. Retain each digest URL across promotions. Create
  // these after scanning so apt-ftparchive never lists the aliases themselves.
  for (const arch of architectures) {
    const dir = join(output, suite, "main", "binary-" + arch);
    for (const name of ["Packages", "Packages.gz"]) {
      const bytes = readFileSync(join(dir, name));
      for (const algorithm of ["SHA256", "SHA512"]) {
        const hashDir = join(dir, "by-hash", algorithm);
        mkdirSync(hashDir, { recursive: true });
        writeFileSync(join(hashDir, createHash(algorithm).update(bytes).digest("hex")), bytes);
      }
    }
  }
  const releaseFile = join(output, suite, "Release");
  writeFileSync(
    releaseFile,
    `Origin: Omnesis
Label: Omnesis
Suite: stable
Codename: stable
Architectures: ${[...architectures].join(" ")}
Components: main
Acquire-By-Hash: yes
X-Omnesis-Version: ${version}
${release}`,
  );
  const gpg = (args) => {
    const opts = signing
      ? ["--homedir", signing.home, "--pinentry-mode", "loopback", "--passphrase-fd", "0"]
      : [];
    return execFileSync("gpg", ["--batch", "--no-tty", ...opts, ...args], {
      cwd: output,
      input: signing?.passphrase,
      stdio: signing ? "pipe" : undefined,
    });
  };
  const key = gpg(["--export", fingerprint]);
  if (!key.length) throw new Error("No public key matched the requested fingerprint");
  const keyFile = "omnesis-archive-keyring.gpg";
  writeFileSync(join(output, keyFile), key);
  gpg([
    "--local-user",
    fingerprint,
    "--output",
    join(suite, "InRelease"),
    "--clearsign",
    releaseFile,
  ]);
  gpg([
    "--local-user",
    fingerprint,
    "--output",
    join(suite, "Release.gpg"),
    "--armor",
    "--detach-sign",
    releaseFile,
  ]);
  const verify = (...files) =>
    execFileSync("gpgv", ["--keyring", join(output, keyFile), ...files], { stdio: "pipe" });
  verify(join(output, suite, "InRelease"));
  verify(join(output, suite, "Release.gpg"), releaseFile);
  writeFileSync(
    join(output, "omnesis.sources"),
    `Types: deb
URIs: ${baseUrl}
Suites: stable
Components: main
Architectures: ${[...architectures].join(" ")}
Signed-By: /etc/apt/keyrings/${keyFile}
`,
  );
}
