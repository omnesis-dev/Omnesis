// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The installer suites share one release remote per list of versions within a
 * test file, and a test that tags a release of its own gets a private copy of
 * it first. These pin that sharing the remote never shares what a test tags.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import {
  createFixture,
  destroyFixture,
  fixtureRemote,
  fixturePath,
  tagRelease,
} from "./installer-harness.mjs";

const SHIM = "#!/bin/sh\nexit 0\n";

function tags() {
  return execFileSync("git", ["tag", "--list"], {
    cwd: fixtureRemote(),
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  })
    .trim()
    .split("\n");
}

afterEach(destroyFixture);

describe("installer harness fixtures", () => {
  test("a fixture carries exactly the release tags it asked for", () => {
    createFixture({ name: "harness-tags", versions: ["0.9.0", "0.10.0"], cliShim: SHIM });
    expect(tags()).toEqual(["v0.10.0", "v0.9.0"]);
    expect(existsSync(fixturePath("fake-bin", "npm"))).toBe(true);
  });

  test("fixtures share the remote and copy nothing of it", () => {
    createFixture({ name: "harness-tags", versions: ["0.9.0", "0.10.0"], cliShim: SHIM });
    const shared = fixtureRemote();
    expect(shared.startsWith(fixturePath())).toBe(false);
    expect(existsSync(fixturePath(".git"))).toBe(false);
    destroyFixture();
    expect(existsSync(shared)).toBe(true);

    createFixture({ name: "harness-tags", versions: ["0.9.0", "0.10.0"], cliShim: SHIM });
    expect(fixtureRemote()).toBe(shared);
  });

  test("a release one test tags is absent from the shared remote and the next test", () => {
    createFixture({ name: "harness-tags", versions: ["0.9.0", "0.10.0"], cliShim: SHIM });
    const shared = fixtureRemote();
    tagRelease("0.11.0");
    expect(fixtureRemote()).toBe(fixturePath("remote"));
    expect(tags()).toEqual(["v0.10.0", "v0.11.0", "v0.9.0"]);
    tagRelease("0.12.0");
    expect(fixtureRemote()).toBe(fixturePath("remote"));
    expect(tags()).toContain("v0.12.0");
    destroyFixture();

    createFixture({ name: "harness-tags", versions: ["0.9.0", "0.10.0"], cliShim: SHIM });
    expect(fixtureRemote()).toBe(shared);
    expect(tags()).toEqual(["v0.10.0", "v0.9.0"]);
  });

  test("a different list of versions gets its own remote", () => {
    createFixture({ name: "harness-tags", versions: ["0.10.0"], cliShim: SHIM });
    expect(tags()).toEqual(["v0.10.0"]);
  });
});
