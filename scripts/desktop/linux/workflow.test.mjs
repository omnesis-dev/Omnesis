// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parse } from "yaml";
import { desktopActions, missingLibraries } from "./verify-installed.mjs";

const workflow = (name) =>
  parse(readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), "utf8"));
const { on, permissions, jobs } = workflow("linux-desktop.yml");
const { steps, strategy } = jobs.package;
const position = (part) => steps.findIndex((step) => step.run?.includes(part));

test("each processor builds its own package with nothing to publish it", () => {
  expect(strategy.matrix.include).toEqual([
    { arch: "arm64", os: "ubuntu-24.04-arm" },
    { arch: "x64", os: "ubuntu-24.04" },
  ]);
  expect(permissions).toEqual({ contents: "read" });
  expect(JSON.stringify(jobs)).not.toContain("secrets.");
  for (const { uses } of steps) if (uses) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
});

test("a package is installed and started away from production before anyone receives it", () => {
  const order = [
    "production-network.sh isolate",
    "prepare-runtime.mjs",
    "publish-shell.mjs",
    "linux/package.mjs",
    "lintian --fail-on error,warning",
    'verify-package.sh "$RUNNER_TEMP"',
    "verify-package.sh /package",
    "desktop-artifacts.mjs describe",
    "production-network.sh verify",
  ].map(position);
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  const upload = steps.findIndex(({ uses }) => uses?.startsWith("actions/upload-artifact@"));
  expect(upload).toBeGreaterThan(position("verify-package.sh /package"));
  expect(steps[upload].if).toBe("${{ inputs.keep_packages }}");
  expect(steps[upload].with.name).toBe("desktop-release-linux-${{ matrix.arch }}");
  expect(on.workflow_call.inputs.keep_packages.default).toBe(false);
});

test("the application is tested and driven through its journeys", () => {
  const { steps } = jobs.application;
  const order = [
    "production-network.sh isolate",
    "dotnet test desktop/tests/Omnesis.Desktop.Gtk.Tests",
    "-p:OmnesisAutomation=true",
    "dev-instance.sh start",
    "journeys/local.sh",
    "production-network.sh verify",
  ].map((part) => steps.findIndex((step) => step.run?.includes(part)));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  for (const { uses } of steps) if (uses) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
});

test("the full validation run waits for the package", () => {
  const validation = workflow("full-validation.yml").jobs;
  expect(validation["linux-desktop"].uses).toBe("./.github/workflows/linux-desktop.yml");
  expect(validation.verdict.needs).toContain("linux-desktop");
  expect(validation.verdict.steps[0].run).toContain('"linux-desktop": "linux_desktop"');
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
