// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
  const suites = globSync("android/*/src/test/kotlin/**/*LiveE2ETest.kt", { cwd: root });
  expect(listed.sort()).toEqual(suites.sort());
});
