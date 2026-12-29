// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { parse } from "yaml";

const workflow = (name) =>
  parse(readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), "utf8"));
const { permissions, jobs } = workflow("windows-desktop.yml");
const { steps, strategy } = jobs.installer;
const position = (part) => steps.findIndex((step) => step.run?.includes(part));

test("each processor builds and checks its own installer, with nothing to sign or publish it", () => {
  expect(strategy.matrix.include).toEqual([
    { arch: "arm64", os: "windows-11-arm" },
    { arch: "x64", os: "windows-2025" },
  ]);
  expect(permissions).toEqual({ contents: "read" });
  expect(JSON.stringify(jobs)).not.toContain("secrets.");
  for (const { uses } of steps)
    if (uses && !uses.startsWith("./")) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
  expect(steps.find(({ uses }) => uses?.startsWith("actions/setup-node@")).with.architecture).toBe(
    "x64",
  );
});

test("an installer is installed, updated and removed away from production", () => {
  const order = [
    "production-network.sh isolate",
    "npm-ci.mjs",
    "prepare-runtime.mjs",
    "publish-shell.mjs",
    "windows/package.mjs",
    "verify-installer.mjs",
    "production-network.sh verify",
  ].map(position);
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  expect(steps.some(({ uses }) => uses?.startsWith("actions/upload-artifact@"))).toBe(false);
});

test("the application is tested and driven through its journeys", () => {
  const { steps, strategy } = jobs.application;
  expect(strategy.matrix.part).toEqual(["start", "library", "pictures"]);
  const order = [
    "production-network.sh isolate",
    "dotnet test tests/Omnesis.Desktop.Shared.Tests",
    "-p:OmnesisAutomation=true",
    "dev-instance.sh start",
    "--starts fresh --starts gallery",
    "--starts library",
    "--starts pictures",
    "production-network.sh verify",
  ].map((part) => steps.findIndex((step) => step.run?.includes(part)));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  for (const { uses } of steps)
    if (uses && !uses.startsWith("./")) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
  // A failed run uploads the library's logs, and only its logs folder.
  const keep = steps.findIndex(({ name }) => name === "Keep the library's logs");
  const upload = steps.findIndex(({ uses }) => uses?.startsWith("actions/upload-artifact@"));
  expect(keep).toBeGreaterThan(-1);
  expect(steps[keep].if).toBe("${{ failure() }}");
  expect(steps[keep].run).toContain("/{library,pictures/gateway}/logs;");
  expect(steps[keep].run).toContain("/journeys/library-logs");
  expect(keep).toBeLessThan(upload);
  // Elsewhere the pinned .NET version does not apply.
  for (const step of steps)
    if (step.run?.includes("dotnet ")) expect(step["working-directory"]).toBe("desktop");
});

test("the application is driven in the roles that need no second application", () => {
  const { steps } = jobs.roles;
  const order = [
    "production-network.sh isolate",
    "playwright install chromium",
    "-p:OmnesisAutomation=true",
    "journeys/local-windows.ts",
    "production-network.sh verify",
  ].map((part) => steps.findIndex((step) => step.run?.includes(part)));
  expect(order).not.toContain(-1);
  expect(order).toEqual([...order].sort((one, other) => one - other));
  expect(steps[order[3]].env).toEqual({ OMNESIS_JOURNEYS_ROLES: "1" });
  for (const { uses } of steps)
    if (uses && !uses.startsWith("./")) expect(uses).toMatch(/@[a-f0-9]{40}$/u);
});

test("the runner's resolver asks the journeys for the names they serve", () => {
  const read = (path) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
  const [, port] = /dnsPort: (\d{4,})/u.exec(read("scripts/desktop/roles-computer.mts"));
  expect(read("scripts/ci/production-network.windows.ps1")).toContain(
    `$local = @{ 'relay.example.test'=${port} }`,
  );
});

test("the full validation run waits for the installers, and no release builds them", () => {
  const validation = workflow("full-validation.yml").jobs;
  expect(validation["windows-desktop"].uses).toBe("./.github/workflows/windows-desktop.yml");
  expect(validation.verdict.needs).toContain("windows-desktop");
  expect(validation.verdict.steps[0].run).toContain('"windows-desktop": "windows_desktop"');
  expect(JSON.stringify(workflow("release.yml"))).not.toContain("windows-desktop");
});
