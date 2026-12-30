// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { desktopActions, missingLibraries } from "./verify-installed.mjs";

const workflow = (name) =>
  parse(readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), "utf8"));
const { permissions, jobs } = workflow("linux-desktop.yml");
const { steps, strategy } = jobs.package;
const position = (part) => steps.findIndex((step) => step.run?.includes(part));

test("each processor builds its own package with nothing to publish it", () => {
  expect(strategy.matrix.include).toEqual([
    { arch: "arm64", os: "ubuntu-24.04-arm" },
    { arch: "x64", os: "ubuntu-24.04" },
  ]);
  expect(permissions).toEqual({ contents: "read" });
  expect(JSON.stringify(jobs)).not.toContain("secrets.");
  for (const { uses } of steps)
    if (uses && !uses.startsWith("./")) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
});

test("a package is installed and started away from production", () => {
  const order = [
    "production-network.sh isolate",
    "prepare-runtime.mjs",
    "publish-shell.mjs",
    "linux/package.mjs",
    "lintian --fail-on error,warning",
    'verify-package.sh "$RUNNER_TEMP"',
    "verify-package.sh /package",
    "production-network.sh verify",
  ].map(position);
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  expect(steps.some(({ uses }) => uses?.startsWith("actions/upload-artifact@"))).toBe(false);
});

test("the application is tested and driven through its journeys", () => {
  const { steps } = jobs.application;
  const order = [
    "production-network.sh isolate",
    "dotnet test tests/Omnesis.Desktop.Gtk.Tests",
    "-p:OmnesisAutomation=true",
    "dev-instance.sh start",
    "journeys/local.sh",
    "production-network.sh verify",
  ].map((part) => steps.findIndex((step) => step.run?.includes(part)));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  for (const { uses } of steps)
    if (uses && !uses.startsWith("./")) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
  // Elsewhere the pinned .NET version does not apply.
  for (const step of steps)
    if (step.run?.includes("dotnet ")) expect(step["working-directory"]).toBe("desktop");
});

test("the application is driven in every role on a network of its own", () => {
  const { steps } = jobs.roles;
  const order = [
    "production-network.sh isolate",
    "apt-install.sh",
    "playwright install chromium",
    "-p:OmnesisAutomation=true",
    "own-network.sh scripts/desktop/linux/session.sh",
    "production-network.sh verify",
  ].map((part) => steps.findIndex((step) => step.run?.includes(part)));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  expect(steps[order[4]].run).toContain("--starts account");
  for (const { uses } of steps)
    if (uses && !uses.startsWith("./")) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
});

// A slow mirror must fail the package step by name, not leave the job to be
// cancelled at its limit during the journeys (#2492). The job's limit covers
// the package deadline, the journeys' watch with time to record a hang, and
// the measured rest: setup, build and upload (4 minutes), the browser
// download (2) and the post steps (1).
test("the roles job's limit covers its packages' deadline and its journeys' watch", () => {
  const { steps } = jobs.roles;
  const packages = steps.find((step) => step.run?.includes("apt-install.sh"));
  const journeys = steps.find((step) => step.run?.includes("hang-watch.sh"));
  const deadline = Number(packages.env.APT_DEADLINE_SECONDS) / 60;
  const watch = Number(journeys.run.match(/hang-watch\.sh (\d+)/u)[1]) / 60;
  expect(deadline).toBeGreaterThan(0);
  expect(packages["timeout-minutes"]).toBeGreaterThanOrEqual(deadline + 2);
  expect(journeys["timeout-minutes"]).toBeGreaterThanOrEqual(watch + 5);
  expect(4 + deadline + 2 + journeys["timeout-minutes"] + 1).toBeLessThanOrEqual(
    jobs.roles["timeout-minutes"],
  );
  // The kept packages are restored before the install and saved after it.
  const cache = packages.env.APT_ARCHIVE_CACHE;
  const restore = steps.findIndex(({ uses }) => uses?.startsWith("actions/cache/restore@"));
  const save = steps.findIndex(({ uses }) => uses?.startsWith("actions/cache/save@"));
  expect(steps[restore].with.path).toBe(cache);
  expect(steps[save].with.path).toBe(cache);
  expect(restore).toBeLessThan(steps.indexOf(packages));
  expect(save).toBeGreaterThan(steps.indexOf(packages));
});

test("the full validation run waits for the package, and no release builds it", () => {
  const validation = workflow("full-validation.yml").jobs;
  expect(validation["linux-desktop"].uses).toBe("./.github/workflows/linux-desktop.yml");
  expect(validation.verdict.needs).toContain("linux-desktop");
  expect(validation.verdict.steps[0].run).toContain('"linux-desktop": "linux_desktop"');
  expect(JSON.stringify(workflow("release.yml"))).not.toContain("linux-desktop");
});

test("the verifier reads the actions of a desktop entry", () => {
  expect(desktopActions("Type=Application\nActions=find;tell;\nName=x\n")).toEqual([
    "find",
    "tell",
  ]);
});

test.runIf(process.platform === "linux")(
  "the verifier accepts a program that finds its libraries",
  () => {
    expect(missingLibraries(new URL(".", import.meta.url).pathname, process.arch)).toEqual([]);
  },
);
