// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const website = (name) => readFileSync(new URL("../../website/" + name, import.meta.url), "utf8");
const guide = website("docs/install.html");

test("offer the official Homebrew formula and keep the Mac app private during QA", () => {
  const command = "brew install --formula omnesis-dev/tap/omnesis";
  expect(guide).toContain(command);
  expect(website("index.html")).toContain(command);
  const docs = readdirSync(new URL("../../website/docs/", import.meta.url))
    .filter((name) => name.endsWith(".html"))
    .map((name) => "docs/" + name);
  for (const file of ["index.html", "install-prompt.md", ...docs]) {
    expect(website(file), file).not.toMatch(
      /--cask|Omnesis for Mac|Omnesis desktop app|Mac app\b|Omnesis\.app\b(?!\/)|\.dmg\b|#desktop-(restore|update)|#mac-nearby/u,
    );
  }
});

const hasGpg = process.platform === "linux" && spawnSync("gpg", ["--version"]).status === 0;
test.skipIf(!hasGpg)("the copied APT setup checks a single primary key before using sudo", () => {
  const script = guide.match(/<pre id="apt-setup">([\s\S]*?)<\/pre>/u)[1].replaceAll("&amp;", "&");
  const expected = script.match(/^ {2}expected=([A-F0-9]{40})$/mu)[1];
  const root = mkdtempSync(join(tmpdir(), "apt-guide-"));
  const env = {
    HOME: root,
    GNUPGHOME: root,
    TMPDIR: root,
    PATH: root + ":/usr/bin:/bin",
    LC_ALL: "C",
  };
  const gpg = (...args) => execFileSync("gpg", ["--batch", ...args], { env, stdio: "pipe" });
  const fake = (name, command) =>
    writeFileSync(join(root, name), "#!/bin/sh\nset -eu\n" + command, { mode: 0o700 });
  try {
    // No network or system changes. Inspect the exact files handed to sudo.
    fake(
      "curl",
      'test "$2" = "https://packages.example.org/apt/omnesis-archive-keyring.gpg"\ncp "$HOME/download" "$4"',
    );
    fake(
      "sudo",
      `echo "$*" >> "$HOME/calls"
case "$*" in
  "install -d -m 0755 /etc/apt/keyrings") ;;
  "install -m 0644 "*"/etc/apt/keyrings/omnesis-archive-keyring.gpg") cp "$4" "$HOME/installed.gpg" ;;
  "install -m 0644 "*"/etc/apt/sources.list.d/omnesis.sources") cp "$4" "$HOME/installed.sources" ;;
  "apt-get update --error-on=any") ;;
  *) exit 1 ;;
esac`,
    );
    const run = (pin) =>
      spawnSync("/bin/sh", [], {
        input: script
          .replace("packages.omnesis.dev", "packages.example.org")
          .replace(expected, pin),
        env,
        encoding: "utf8",
        timeout: 10000,
      });
    const generate = (name) =>
      gpg("--passphrase", "", "--quick-gen-key", name, "ed25519", "sign", "1d");
    generate("Fixture <fixture@example.org>");
    const fingerprint = gpg("--with-colons", "--list-keys")
      .toString()
      .match(/^fpr:+([A-F0-9]{40}):/mu)[1];
    const key = gpg("--export", fingerprint);
    const download = join(root, "download");
    writeFileSync(download, key);
    expect(run(expected).stderr).toContain("Unexpected Omnesis signing key");
    generate("Other <other@example.org>");
    writeFileSync(download, gpg("--export"));
    expect(run(fingerprint).stderr).toContain("Unexpected Omnesis signing key");
    expect(existsSync(join(root, "calls"))).toBe(false);

    writeFileSync(download, key);
    const result = run(fingerprint);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, "installed.gpg"))).toEqual(key);
    expect(readFileSync(join(root, "installed.sources"), "utf8")).toBe(
      "Types: deb\nURIs: https://packages.example.org/apt\nSuites: stable\nComponents: main\n" +
        "Architectures: amd64 arm64\nSigned-By: /etc/apt/keyrings/omnesis-archive-keyring.gpg\n",
    );
    expect(readFileSync(join(root, "calls"), "utf8")).toMatch(/apt-get update --error-on=any\n$/u);
  } finally {
    spawnSync("gpgconf", ["--kill", "gpg-agent"], { env });
    rmSync(root, { recursive: true, force: true });
  }
});
