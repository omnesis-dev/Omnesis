// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { prepareRuntime } from "./prepare-runtime.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (path) => readFileSync(join(repo, path), "utf8");

test("a Tailscale helper policy other than required or best-effort is refused before anything is built", async () => {
  await expect(
    prepareRuntime({ output: "/nonexistent", tailscaleHelper: "optional" }),
  ).rejects.toThrow(/helper policy must be "required" or "best-effort", not optional/);
});

test("release builds require the Tailscale helper and only the unsigned package build tolerates its absence", () => {
  // The release build calls prepareRuntime with the default policy, which requires the helper.
  expect(read("scripts/desktop/release-build.mjs")).not.toContain("best-effort");
  expect(read(".github/workflows/macos-desktop.yml")).not.toContain("tailscale-helper-best-effort");
  expect(read(".github/workflows/release.yml")).not.toContain("tailscale-helper-best-effort");
  expect(read("scripts/desktop/native-package.mjs")).toContain('"--tailscale-helper-best-effort"');
});
