// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { selectCohort, compareTags, versionParts, buildCohort } from "../upgrade-compat/cohort.mjs";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("covers first and newest patch of every released minor since 0.7", () => {
  expect(
    selectCohort(
      ["v0.6.9", "v0.7.0", "v0.7.1", "v0.7.8", "v0.8.0", "v0.8.1", "v0.9.0-rc.1"],
      "v0.9.0",
    ),
  ).toEqual(["v0.7.0", "v0.7.8", "v0.8.0", "v0.8.1"]);
});

test("grows after a new minor and orders numeric versions rather than tag creation", () => {
  expect(
    selectCohort(["v0.10.0", "v0.9.0", "v0.8.1", "v0.7.0", "v0.10.2", "v0.10.1"], "v0.11.0"),
  ).toEqual(["v0.7.0", "v0.8.1", "v0.9.0", "v0.10.0", "v0.10.2"]);
  expect(compareTags("v0.10.0", "v0.9.9")).toBe(1);
});

test("a maintenance branch tests upgrades from older releases, excluding newer releases", () => {
  expect(selectCohort(["v0.7.0", "v0.8.0", "v0.8.1", "v0.9.0"], "v0.8.2")).toEqual([
    "v0.7.0",
    "v0.8.0",
    "v0.8.1",
  ]);
});

test("a missing historical coverage floor is a failure, never an empty green matrix", () => {
  expect(() => selectCohort([], "v0.9.0")).toThrow(/v0.7.0/u);
  expect(() => selectCohort(["v0.8.1"], "v0.9.0")).toThrow(/v0.7.0/u);
});

test.each(["v0.07.0", "v0.7.0-rc.1", "v0.7.0\n", "v999999999999999999.0.0", "main"])(
  "does not select malformed or prerelease ref %s",
  (tag) => expect(versionParts(tag)).toBeNull(),
);

test("duplicate tags do not create duplicate historical jobs", () => {
  expect(selectCohort(["v0.7.0", "v0.7.0", "v0.8.1", "v0.8.1"], "v0.9.0")).toEqual([
    "v0.7.0",
    "v0.8.1",
  ]);
});

test("a post-release run excludes its own tag but retains actual historical versions", () => {
  const root = mkdtempSync(join(tmpdir(), "omnesis-cohort-"));
  try {
    mkdirSync(join(root, "packages/cli"), { recursive: true });
    writeFileSync(join(root, "packages/cli/package.json"), JSON.stringify({ version: "0.9.0" }));
    const current = "a".repeat(40);
    const git = (_root, args) => {
      if (args[0] === "status") return "";
      if (args[0] === "tag") return "v0.7.0\nv0.8.1\nv0.9.0";
      return args[1] === "HEAD" || args[1] === "v0.9.0^{commit}" ? current : "b".repeat(40);
    };
    expect(buildCohort(root, git, { ref: "main" }).baselines.map(({ tag }) => tag)).toEqual([
      "v0.7.0",
      "v0.8.1",
    ]);
    writeFileSync(join(root, "packages/cli/package.json"), JSON.stringify({ version: "0.8.1" }));
    expect(() => buildCohort(root, git, { ref: "main" })).toThrow(/behind a published release/u);
    expect(buildCohort(root, git, { ref: "release/0.8" }).baselines.map(({ tag }) => tag)).toEqual([
      "v0.7.0",
      "v0.8.1",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
