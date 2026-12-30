// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { afterEach, describe, expect, test } from "vitest";
import {
  createFixture,
  destroyFixture,
  fixtureRemote,
  fixturePath,
  holdRemovals,
  settleRemovals,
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

  test("legacy updater fixtures reuse all tags across teardown without a private copy", () => {
    const options = { name: "harness-tags", versions: ["0.5.5", "0.9.0", "0.10.0"], cliShim: SHIM };
    createFixture(options);
    const shared = fixtureRemote();
    expect(existsSync(fixturePath("remote"))).toBe(false);
    destroyFixture();

    createFixture(options);
    expect(fixtureRemote()).toBe(shared);
    expect(tags()).toEqual(["v0.10.0", "v0.5.5", "v0.9.0"]);
  });

  test("a different list of versions gets its own remote", () => {
    createFixture({ name: "harness-tags", versions: ["0.10.0"], cliShim: SHIM });
    expect(tags()).toEqual(["v0.10.0"]);
  });

  test("teardown leaves the delete to the background, and settling waits for it", async () => {
    createFixture({ name: "harness-teardown", versions: ["0.10.0"], cliShim: SHIM });
    const dir = fixturePath();
    // A delete that blocks, as on a starved runner, holds up neither the
    // hook nor the next test's fixture.
    const release = holdRemovals();
    try {
      destroyFixture();
      expect(existsSync(dir)).toBe(true);
      createFixture({ name: "harness-teardown", versions: ["0.10.0"], cliShim: SHIM });
      expect(fixturePath()).not.toBe(dir);
    } finally {
      release();
    }
    await settleRemovals();
    expect(existsSync(dir)).toBe(false);
  });
});
