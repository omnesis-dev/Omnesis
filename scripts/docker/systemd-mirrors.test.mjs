// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const fixture = join(import.meta.dirname, "../docker-e2e/systemd");
const run = promisify(execFile);
const sha = (text) => createHash("sha256").update(text).digest("hex");

test("the systemd fixture keeps security metadata on Ubuntu's security archive", () => {
  const dockerfile = readFileSync(join(fixture, "Dockerfile"), "utf8");
  expect(dockerfile).toContain("mirror+file:/etc/apt/security-mirrors.txt");
  expect(readFileSync(join(fixture, "security-mirrors.txt"), "utf8").trim().split("\n")).toEqual([
    "http://security.ubuntu.com/ubuntu/\tpriority:1",
    "http://azure.archive.ubuntu.com/ubuntu/\tpriority:2 type:deb",
    "http://archive.ubuntu.com/ubuntu/\tpriority:3 type:deb",
  ]);
});

const hasApt =
  process.platform === "linux" &&
  existsSync("/usr/lib/apt/methods/mirror+file") &&
  ["apt-get", "gpg", "gpgconf"].every((cmd) => spawnSync(cmd, ["--version"]).status === 0);

test.skipIf(!hasApt)(
  "APT retries a missing package on another mirror and verifies its bytes",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "omnesis-security-"));
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      GNUPGHOME: dir,
      LC_ALL: "C",
      APT_CONFIG: join(dir, "apt.conf"),
    };
    const execute = (cmd, ...args) => run(cmd, args, { cwd: dir, env, timeout: 10000 });
    const write = (name, text) => writeFileSync(join(dir, name), text);
    const payload = "test package";
    const index = `Package: fixture
Version: 1
Architecture: all
Filename: fixture.deb
Size: ${payload.length}
SHA256: ${sha(payload)}
Description: Test fixture

`;
    const requests = [];
    let corrupt = false;
    let metadataAvailable = true;
    const server = createServer((req, res) => {
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      requests.push(path);
      if (metadataAvailable && path === "/security/InRelease")
        res.end(readFileSync(join(dir, "InRelease")));
      else if (path === "/security/Packages") res.end(index);
      else if (path === "/azure/fixture.deb")
        res.end(corrupt ? "x".repeat(payload.length) : payload);
      else res.writeHead(404).end();
    });
    try {
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const base = `http://127.0.0.1:${server.address().port}`;
      // Redirect every configured endpoint to loopback before APT sees the list.
      const mirrors = readFileSync(join(fixture, "security-mirrors.txt"), "utf8")
        .replace("http://security.ubuntu.com/ubuntu/", base + "/security/")
        .replace("http://azure.archive.ubuntu.com/ubuntu/", base + "/azure/")
        .replace("http://archive.ubuntu.com/ubuntu/", base + "/archive/");
      expect(
        mirrors
          .split("\n")
          .filter(Boolean)
          .every((line) => line.startsWith(base + "/")),
      ).toBe(true);
      for (const path of ["empty", "lists/partial", "cache/archives/partial"])
        mkdirSync(join(dir, path), { recursive: true });
      write("mirrors.txt", mirrors);
      write("status", "");
      write("sources.list", `deb [signed-by=${dir}/key.gpg] mirror+file:${dir}/mirrors.txt ./\n`);
      write(
        "apt.conf",
        `Dir::Etc::parts "${dir}/empty"; Dir::Etc::main "-";
Dir::Etc::sourceparts "-"; Dir::Etc::sourcelist "${dir}/sources.list";
Dir::State::lists "${dir}/lists"; Dir::State::status "${dir}/status";
Dir::Cache "${dir}/cache"; Acquire::Languages "none"; Acquire::Retries "0";`,
      );
      write(
        "Release",
        `Date: ${new Date().toUTCString()}\nSHA256:\n ${sha(index)} ${index.length} Packages\n`,
      );
      await execute(
        "gpg",
        "--batch",
        "--passphrase",
        "",
        "--quick-gen-key",
        "Test <fixture@example.org>",
        "ed25519",
        "sign",
        "1d",
      );
      await execute("gpg", "--output", "key.gpg", "--export");
      await execute("gpg", "--batch", "--output", "InRelease", "--clearsign", "Release");
      await execute("apt-get", "update", "--error-on=any");
      const download = () => execute("apt-get", "download", "fixture");
      await download();
      expect(requests).toEqual([
        "/security/InRelease",
        "/security/Packages",
        "/security/fixture.deb",
        "/azure/fixture.deb",
      ]);
      expect(readFileSync(join(dir, "fixture_1_all.deb"), "utf8")).toBe(payload);
      rmSync(join(dir, "fixture_1_all.deb"));
      corrupt = true;
      await expect(download()).rejects.toThrow(/hash sum mismatch/iu);

      metadataAvailable = false;
      requests.length = 0;
      await expect(execute("apt-get", "update", "--error-on=any")).rejects.toMatchObject({
        code: 100,
      });
      expect(requests).toContain("/security/InRelease");
      expect(requests.every((path) => path.startsWith("/security/"))).toBe(true);
    } finally {
      server.close();
      await execute("gpgconf", "--kill", "gpg-agent");
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);
