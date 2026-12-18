// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { STABLE_TAG } from "../release/highest-version.mjs";
import { buildRepository } from "./debian.mjs";

// Run in a dedicated step on the already authenticated pair of release files.
// Remove credentials from child environments before parsing any packages.
const {
  RELEASE_TAG: tag,
  APT_BASE_URL: baseUrl,
  APT_FINGERPRINT: fingerprint,
  APT_SIGNING_PRIVATE_KEY: key,
  APT_SIGNING_PASSPHRASE: passphrase,
} = process.env;
delete process.env.APT_SIGNING_PRIVATE_KEY;
delete process.env.APT_SIGNING_PASSPHRASE;

function sign(input, output) {
  const home = mkdtempSync(join(tmpdir(), "apt-key-"));
  try {
    const gpg = (args, data) =>
      execFileSync("gpg", ["--homedir", home, "--batch", "--no-tty", ...args], {
        input: data,
        encoding: "utf8",
        stdio: "pipe",
      });
    gpg(["--import"], key);
    const primary = gpg(["--with-colons", "--list-secret-keys"])
      .split("\n")
      .filter((line) => line.startsWith("sec:") || line.startsWith("fpr:"));
    if (
      primary.filter((line) => line.startsWith("sec:")).length !== 1 ||
      primary[1]?.split(":")[9] !== fingerprint.toUpperCase()
    )
      throw new Error("Unexpected APT signing identity");
    buildRepository({
      input,
      output,
      version: tag.slice(1),
      fingerprint,
      baseUrl: new URL(baseUrl).href.replace(/\/$/u, ""),
      signing: { home, passphrase },
    });
  } catch {
    // Subprocess errors may include stderr and private key metadata.
    throw new Error(
      "Unable to build and verify the APT snapshot. Check the signing identity and package pair.",
    );
  } finally {
    try {
      execFileSync("gpgconf", ["--homedir", home, "--kill", "gpg-agent"], { stdio: "pipe" });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

if (process.argv.length !== 4 || !STABLE_TAG.test(tag))
  throw new Error("Provide input and output directories and a stable RELEASE_TAG");
if (!/^https:\/\/[A-Za-z0-9./:_~-]+$/u.test(baseUrl) || !URL.canParse(baseUrl))
  throw new Error("Provide an HTTPS APT_BASE_URL");
if (!/^[a-fA-F0-9]{40}$/u.test(fingerprint) || !key || !passphrase || /[\r\n]/u.test(passphrase))
  throw new Error("Provide a full APT_FINGERPRINT, private key and single-line passphrase");

const input = realpathSync(process.argv[2]);
const packages = readdirSync(input).sort();
if (
  packages.length !== 2 ||
  !["amd64", "arm64"].every(
    (arch, index) => packages[index] === `omnesis_${tag.slice(1)}-1_${arch}.deb`,
  )
)
  throw new Error("Expected just the two release packages for the requested tag");

const target = resolve(process.argv[3]);
mkdirSync(target, { recursive: true });
const output = realpathSync(target);
if (readdirSync(output).length) throw new Error("Choose an empty output directory");
const stage = mkdtempSync(join(dirname(output), ".apt-snapshot-"));
try {
  sign(input, stage);
  chmodSync(stage, 0o755);
  renameSync(stage, output);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
