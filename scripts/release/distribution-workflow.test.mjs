// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { parse } from "yaml";

const raw = readFileSync(
  new URL("../../.github/workflows/distribution.yml", import.meta.url),
  "utf8",
);
const workflow = parse(raw);
const { runtime } = workflow.jobs;
const steps = runtime.steps;
const stepFor = (text) => steps.findIndex((step) => step.run?.includes(text));

test("the same read-only builder checks pull requests and exact release commits", () => {
  expect(workflow.on.workflow_call.inputs.target_sha).toMatchObject({
    type: "string",
    required: true,
  });
  expect(workflow.on.pull_request.paths).toEqual(
    expect.arrayContaining([
      "scripts/runtime/**",
      "scripts/distribution/**",
      "scripts/install.sh",
      "package*.json",
      "patches/**",
    ]),
  );
  expect(workflow.on.pull_request_target).toBeUndefined();
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(raw).not.toMatch(/secrets\.|--publish/u);
  // Only the bounded checkout attempt may fail without failing the build:
  // the step after it checks out again (#2368).
  expect(steps.filter((step) => "continue-on-error" in step).map((step) => step.id)).toEqual([
    "checkout",
  ]);
  expect(runtime.env.TARGET_SHA).toBe("${{ inputs.target_sha || github.sha }}");
  expect(steps[0].with).toEqual({ ref: "${{ env.TARGET_SHA }}", "persist-credentials": false });
  expect(steps[stepFor("git rev-parse HEAD")].run).toContain('"$TARGET_SHA"');
  for (const step of steps) {
    if (step.uses && !step.uses.startsWith("./"))
      expect(step.uses).toMatch(/^actions\/[\w-]+@[a-f0-9]{40}$/u);
    if (step.run) {
      const result = spawnSync("bash", ["-n"], { input: step.run, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
    }
  }
});

test("each host builds the actual native runtime with the shared Node pin", () => {
  expect(runtime.strategy["fail-fast"]).toBe(false);
  expect(runtime["runs-on"]).toBe("${{ matrix.runner }}");
  const hosts = runtime.strategy.matrix.include;
  expect(hosts.map(({ platform, arch }) => platform + "-" + arch).sort()).toEqual([
    "darwin-arm64",
    "darwin-x64",
    "linux-arm64",
    "linux-x64",
  ]);
  for (const host of hosts) {
    expect(host.runner.startsWith("macos-")).toBe(host.platform === "darwin");
    expect(host.runner.endsWith("-intel") || host.runner.endsWith("-arm")).toBe(
      host.platform === "darwin" ? host.arch === "x64" : host.arch === "arm64",
    );
  }
  expect(stepFor("node-runtime.json")).toBeGreaterThan(-1);
  expect(
    steps.find((step) => step.uses?.startsWith("actions/setup-node@")).with["node-version"],
  ).toBe("${{ steps.runtime.outputs.node }}");
  expect(stepFor("process.arch")).toBeGreaterThan(-1);
  expect(stepFor("process.arch")).toBeLessThan(stepFor("prepare-headless.mjs"));
  expect(stepFor("apt-utils gnupg libatomic1")).toBeGreaterThan(-1);
  const compiler = steps[stepFor("apt-utils gnupg libatomic1")];
  expect(compiler.if).toBe("matrix.platform == 'linux'");
  expect(compiler.run).toContain("g++-12");
  expect(compiler.run).toContain("CC=gcc-12");
  expect(compiler.run).toContain("CXX=g++-12");
  const abi = stepFor("check-linux-abi.py");
  expect(steps[abi].if).toBe("matrix.platform == 'linux'");
  const distros = stepFor("linux-distros.sh");
  expect(distros).toBeGreaterThan(abi);
  expect(steps[distros].if).toBe("matrix.platform == 'linux'");
  expect(abi).toBeGreaterThan(stepFor("tar xzf"));
  expect(abi).toBeLessThan(stepFor("verify-packages.mjs"));
  expect(stepFor("apt-utils gnupg libatomic1")).toBeLessThan(stepFor("prepare-headless.mjs"));
  expect(steps[stepFor("prepare-headless.mjs")].run).toContain("Omnesis-$version-$TARGET.tar.gz");
});

test("exercise installed packages and services before transferring only release archives", () => {
  const upload = steps.findIndex((step) => step.uses?.startsWith("actions/upload-artifact@"));
  const build = stepFor("prepare-headless.mjs");
  const topology = stepFor("installed-smoke.mjs");
  expect(topology).toBeGreaterThan(build);
  expect(steps[topology].run).toContain("tar xzf");
  expect(steps[topology].run).toContain('--cli "$RUNNER_TEMP/installed/bin/omnesis"');
  for (const command of [
    "verify-packages.mjs",
    "brew install",
    "linux-services.sh",
    "test-account-container.mjs",
    "method-matrix.sh",
  ]) {
    const index = stepFor(command);
    expect(index).toBeGreaterThan(topology);
    expect(index).toBeLessThan(upload);
  }
  expect(steps[stepFor("verify-packages.mjs")].run).toContain("--runtime-cli");
  const brew = stepFor("brew install");
  const switches = stepFor("method-matrix.sh");
  const linuxbrew = stepFor("https://github.com/Homebrew/brew.git");
  expect(steps[linuxbrew].if).toBe("matrix.platform == 'linux'");
  expect(linuxbrew).toBeLessThan(brew);
  expect(steps[brew].if).toBeUndefined();
  expect(switches).toBeGreaterThan(brew);
  expect(switches).toBeGreaterThan(stepFor("linux-services.sh"));
  expect(steps[switches].if).toBeUndefined();
  expect(steps[stepFor("linux-services.sh")].if).toBe("matrix.platform == 'linux'");
  expect(steps[stepFor("test-account-container.mjs")].run).toContain(
    '--headless-peer "$RUNNER_TEMP/installed"',
  );
  expect(steps[upload]).toMatchObject({
    if: "inputs.target_sha != ''",
    with: {
      name: "runtime-${{ matrix.platform }}-${{ matrix.arch }}",
      path: "${{ runner.temp }}/archives/Omnesis-*.tar.gz",
      "if-no-files-found": "error",
    },
  });
});

test("the Mac bridge faces a live package only after native runtime qualification", () => {
  const desktop = parse(
    readFileSync(new URL("../../.github/workflows/macos-desktop.yml", import.meta.url), "utf8"),
  );
  const step = desktop.jobs["native-desktop"].steps.find((step) =>
    step.run?.includes("node scripts/runtime/installed-smoke.mjs"),
  );
  expect(step.run).toContain("node scripts/runtime/prepare-headless.mjs --no-build");
  expect(step.run).toContain('--desktop-runtime "$RUNNER_TEMP/desktop-runtime"');
  expect(step.run.indexOf("node scripts/desktop/smoke-runtime.mjs")).toBeGreaterThan(-1);
  expect(step.run.indexOf("node scripts/runtime/installed-smoke.mjs")).toBeGreaterThan(
    step.run.indexOf("node scripts/desktop/smoke-runtime.mjs"),
  );
});
