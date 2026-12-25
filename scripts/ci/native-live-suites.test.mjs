// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { globSync, readFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");

// A live suite skips itself without the lane's gateway, so one the lane does
// not name would pass everywhere and test nothing.
test("the Android live lane runs every live suite", () => {
  const listed = [...read("scripts/run-android-e2e.sh").matchAll(/^run_suite (\S+) (\S+)$/gm)].map(
    ([, module, name]) =>
      `android/${module.slice(1)}/src/test/kotlin/${name.replaceAll(".", "/")}.kt`,
  );
  const suites = globSync("android/*/src/test/kotlin/**/*LiveE2ETest.kt", { cwd: root }).map(
    (path) => path.split(sep).join("/"),
  );
  expect(listed.sort()).toEqual(suites.sort());
});

test("the iOS live lane runs every live suite, and the simulator-free lane none", () => {
  const [, block] = /^LIVE_SUITES=\(\n([\s\S]*?)^\)/m.exec(read("scripts/run-ios-e2e.sh"));
  const listed = block.trim().split(/\s+/);
  const files = globSync("ios/Tests/OmnesisTests/GatewayLiveE2E*.swift", { cwd: root }).map(
    (path) => basename(path),
  );
  const suites = files.filter((file) => file.endsWith("Tests.swift"));
  expect(listed.map((name) => `${name}.swift`).sort()).toEqual(suites.sort());
  const excluded = read("ios/Package.swift").match(/GatewayLiveE2E\w*\.swift/g);
  expect(excluded.sort()).toEqual(files.sort());
});

test("the iOS live lane runs every suite of the app's screens", () => {
  const [, listed] = /^LIVE_UI_SUITE=(\S+)$/m.exec(read("scripts/run-ios-e2e.sh"));
  const suites = globSync("ios/UITests/OmnesisLiveUITests/*UITests.swift", { cwd: root });
  expect(suites.map((path) => path.split(sep).join("/"))).toEqual([`ios/${listed}`]);
});
