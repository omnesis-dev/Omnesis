// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  parseLsRemoteTags,
  compareStableVersions,
  highestStableTag,
  isHighestInLine,
  isHighestStable,
  npmDistTag,
  parseStableVersion,
  releaseLineDistTag,
  releasePointers,
} from "./highest-version.mjs";

const script = join(dirname(fileURLToPath(import.meta.url)), "highest-version.mjs");

describe("stable version order", () => {
  test("parses only strict X.Y.Z, with or without the v", () => {
    expect(parseStableVersion("v0.8.1")).toEqual([0n, 8n, 1n]);
    expect(parseStableVersion("10.20.30")).toEqual([10n, 20n, 30n]);
    for (const value of ["v1.0.0-beta.1", "v01.0.0", "1.2", "latest", "", undefined]) {
      expect(parseStableVersion(value)).toBeNull();
    }
  });

  test("compares components as numbers, double digits included", () => {
    expect(compareStableVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareStableVersions("v0.8.10", "v0.8.9")).toBeGreaterThan(0);
    expect(compareStableVersions("1.0.0", "0.99.99")).toBeGreaterThan(0);
    expect(compareStableVersions("v0.8.3", "0.8.3")).toBe(0);
    expect(compareStableVersions("0.8.3", "0.9.0")).toBeLessThan(0);
    expect(() => compareStableVersions("1.0.0-beta.1", "1.0.0")).toThrow(/Not a stable/u);
  });

  test("the highest stable tag ignores prereleases and other tags, whatever their order", () => {
    expect(highestStableTag(["v0.9.0", "v0.8.3", "v1.0.0-beta.1", "release-1"])).toBe("v0.9.0");
    expect(highestStableTag(["v0.9.9", "v0.10.0", "v0.10.0-rc.1"])).toBe("v0.10.0");
    expect(highestStableTag(["v2.0.0-beta.1", "nightly"])).toBeNull();
    expect(highestStableTag([])).toBeNull();
  });
});

describe("release pointers", () => {
  const tags = ["v0.8.0", "v0.8.1", "v0.8.2", "v0.9.0", "v1.0.0-beta.1"];

  test("the highest release takes latest, its own tag present or not", () => {
    expect(isHighestStable("0.9.1", tags)).toBe(true);
    expect(isHighestStable("0.9.0", tags)).toBe(true);
    expect(npmDistTag("0.9.1", [...tags, "v0.9.1"])).toBe("latest");
    expect(releasePointers("0.9.1", tags)).toEqual({
      npmDistTag: "latest",
      latest: true,
      lineTag: true,
    });
  });

  test("a patch to an older line keeps latest where it is but moves its line", () => {
    expect(isHighestStable("0.8.3", tags)).toBe(false);
    expect(releasePointers("0.8.3", [...tags, "v0.8.3"])).toEqual({
      npmDistTag: "release-0.8",
      latest: false,
      lineTag: true,
    });
  });

  test("an older patch released after a newer one in its line moves nothing", () => {
    expect(isHighestInLine("0.8.2", [...tags, "v0.8.3"])).toBe(false);
    expect(releasePointers("0.8.2", [...tags, "v0.8.3"])).toEqual({
      npmDistTag: "release-0.8",
      latest: false,
      lineTag: false,
    });
  });

  test("a prerelease tag above it never takes latest from a stable release", () => {
    expect(npmDistTag("0.9.0", ["v0.9.0", "v1.0.0-beta.1"])).toBe("latest");
  });

  test("double-digit lines compare numerically", () => {
    expect(npmDistTag("0.9.5", ["v0.10.0"])).toBe("release-0.9");
    expect(npmDistTag("0.10.1", ["v0.9.9", "v0.10.0"])).toBe("latest");
    expect(isHighestInLine("0.10.1", ["v0.1.5", "v0.10.0"])).toBe(true);
  });

  test("with no release yet, the first one is the highest", () => {
    expect(releasePointers("0.1.0", [])).toEqual({
      npmDistTag: "latest",
      latest: true,
      lineTag: true,
    });
  });

  test("names the line dist-tag and refuses a version that is not stable", () => {
    expect(releaseLineDistTag("v0.8.3")).toBe("release-0.8");
    expect(() => npmDistTag("0.9.0-beta.1", tags)).toThrow(/Not a stable/u);
  });
});

describe("pointers command", () => {
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "release test",
    GIT_AUTHOR_EMAIL: "maya@example.com",
    GIT_COMMITTER_NAME: "release test",
    GIT_COMMITTER_EMAIL: "maya@example.com",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };

  test("judges a tag against the repository's own tags", () => {
    const repo = mkdtempSync(join(tmpdir(), "omnesis-highest-version-"));
    try {
      const git = (...args) => execFileSync("git", args, { cwd: repo, env: gitEnv });
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "first");
      for (const tag of ["v0.8.1", "v0.9.0", "v0.8.2"]) git("tag", tag);
      const output = execFileSync(process.execPath, [script, "pointers", "v0.8.2"], {
        cwd: repo,
        encoding: "utf8",
        env: gitEnv,
      });
      expect(output).toBe("npm_dist_tag=release-0.8\nlatest=false\nline_tag=true\n");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("refuses anything but a stable tag", () => {
    expect(() =>
      execFileSync(process.execPath, [script, "pointers", "v1.0.0-beta.1"], { stdio: "pipe" }),
    ).toThrow();
  });
});

test("reads tag names from git ls-remote output", () => {
  expect(
    parseLsRemoteTags(
      "aaaa\trefs/tags/v0.8.1\nbbbb\trefs/tags/v0.9.0\n\ncccc\trefs/tags/v1.0.0-rc.1\n",
    ),
  ).toEqual(["v0.8.1", "v0.9.0", "v1.0.0-rc.1"]);
  expect(parseLsRemoteTags("")).toEqual([]);
});
