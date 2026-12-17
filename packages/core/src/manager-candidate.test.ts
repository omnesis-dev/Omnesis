// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { managerCandidate } from "./subpath/release-check.js";

const exec = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: exec,
}));

const apt = { method: "apt", rootDir: "/usr/lib/omnesis" } as const;
const directories: string[] = [];
afterEach(() => {
  exec.mockReset();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function policy(candidate: string) {
  exec.mockImplementationOnce((_path, _args, _options, done) => {
    done(
      null,
      `omnesis:\n  Installed: 1.0.0-1\n  Candidate: ${candidate}\n  Version table:\n     9.9.9-1 50\n`,
    );
  });
}

test("uses the pinned APT candidate including its revision and never refreshes the cache", async () => {
  const signal = new AbortController().signal;
  policy("1.3.2-12");
  expect(await managerCandidate(apt, signal)).toBe("1.3.2-12");
  expect(exec).toHaveBeenCalledExactlyOnceWith(
    "/usr/bin/apt-cache",
    ["-o", "Dir::Cache::pkgcache=", "-o", "Dir::Cache::srcpkgcache=", "policy", "omnesis"],
    expect.objectContaining({ signal, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } }),
    expect.any(Function),
  );
});

test.each([
  "(none)",
  "1.3.0",
  "1.3.0-0",
  "1.3.0-02",
  "1.3.0-rc.1-1",
  "01.3.0-1",
  "1.3.0-1\n  Candidate: 2.0.0-2",
])("rejects unavailable or ambiguous APT candidate %s", async (version) => {
  policy(version);
  expect(await managerCandidate(apt)).toBeNull();
});

test("never runs APT for a misplaced receipt or a cancelled request", async () => {
  expect(await managerCandidate({ ...apt, rootDir: "/other" })).toBeNull();
  expect(await managerCandidate(apt, AbortSignal.abort())).toBeNull();
  expect(exec).not.toHaveBeenCalled();
  exec.mockImplementationOnce((_path, _args, _options, done) => done(new Error("unavailable")));
  expect(await managerCandidate(apt)).toBeNull();
});

function tap(repository: string) {
  const prefix = mkdtempSync(join(tmpdir(), "omnesis-tap-"));
  directories.push(prefix);
  const keg = join(prefix, "Cellar", "omnesis", "1.0.0");
  const receipt = join(keg, "INSTALL_RECEIPT.json");
  const formula = join(
    prefix,
    repository,
    "Library/Taps/example/homebrew-tools/Formula/omnesis.rb",
  );
  mkdirSync(keg, { recursive: true });
  mkdirSync(dirname(formula), { recursive: true });
  const source = { tap: "example/tools", path: formula };
  writeFileSync(receipt, JSON.stringify({ source }));
  return {
    install: { method: "brew" as const, rootDir: join(keg, "libexec") },
    formula,
    receipt,
    source,
  };
}

const os = process.platform === "darwin" ? "macos" : process.platform;
const cpu = process.arch === "arm64" ? "arm" : "intel";
const recipe = `class Omnesis < Formula
  version "1.5.0"
  on_${os} do
    on_${cpu} do
      url "https://packages.example.org/Omnesis-1.5.0-${process.platform}-${process.arch}.tar.gz"
      sha256 "${"1".repeat(64)}"
    end
  end
end
`;

const brewTest = test.skipIf(process.platform === "win32");
brewTest.each(["", "Homebrew"])(
  "reads the active tap in prefix/%s without executing Homebrew",
  async (repository) => {
    const { install, formula } = tap(repository);
    expect(await managerCandidate(install)).toBeNull();
    writeFileSync(formula, recipe);
    expect(await managerCandidate(install)).toBe("1.5.0");
    writeFileSync(formula, recipe.replaceAll("1.5.0", "1.6.2"));
    expect(await managerCandidate(install)).toBe("1.6.2");
    expect(exec).not.toHaveBeenCalled();
  },
);

brewTest(
  "rejects a cask, wrong target, stale URL, unstable or ambiguous release, and oversized metadata",
  async () => {
    const { install, formula } = tap("");
    for (const text of [
      recipe.replace("class Omnesis < Formula", 'cask "omnesis" do'),
      recipe.replace(`on_${os}`, "on_other"),
      recipe.replace(`on_${cpu}`, "on_other"),
      recipe.replace("Omnesis-1.5.0", "Omnesis-1.0.0"),
      recipe.replaceAll("1.5.0", "1.5.0-beta.1"),
      recipe + '  version "1.5.1"\n',
      recipe + " ".repeat(65536),
    ]) {
      writeFileSync(formula, text);
      expect(await managerCandidate(install)).toBeNull();
    }
  },
);

brewTest(
  "does not trust arbitrary formula paths, traversal, malformed receipts or a linked file",
  async () => {
    const { install, formula, receipt, source } = tap("Homebrew");
    const other = join(dirname(formula), "other.rb");
    writeFileSync(other, recipe);
    symlinkSync(other, formula);
    expect(await managerCandidate(install)).toBeNull();
    for (const value of [
      JSON.stringify({ source: { ...source, path: other } }),
      JSON.stringify({ source: { tap: "../tools", path: other } }),
      "{",
    ]) {
      writeFileSync(receipt, value);
      expect(await managerCandidate(install)).toBeNull();
    }
  },
);
