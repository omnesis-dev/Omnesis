// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as platformBootstrap from "../lib/bootstrap-platform.mjs";
import { HEADER_INSTALL_ATTEMPTS } from "./node-headers.mjs";
import {
  BUILD_HEARTBEAT_MS,
  BUILD_TREE_LEAD_MS,
  describeBuildStep,
  formatProcessTree,
  prepareWindowsNodeBuild,
  runWindowsBuildNode,
  windowsProcessTree,
} from "./windows-native-build.mjs";

const GYP = "C:\\tools\\node_modules\\node-gyp\\bin\\node-gyp.js";
const LIMIT_MS = 180_000;

/**
 * A stand-in for the owned Windows job whose child writes one line of stderr
 * and then hangs: the job ends only when its limit expires, as a stalled
 * node-gyp did.
 */
function hangingJob({ pid = 4242 } = {}) {
  const calls = [];
  const runWindowsJob = (command, args, options, onSpawn) => {
    calls.push({ command, args, options });
    onSpawn?.(pid);
    setTimeout(
      () => options.onStderr(Buffer.from("gyp http 200 https://example.org/h.tgz\n")),
      1_000,
    );
    return new Promise((resolve) =>
      setTimeout(
        () =>
          resolve({
            exitCode: null,
            signal: null,
            stdout: new Uint8Array(),
            stderr: "gyp http 200 https://example.org/h.tgz\n",
            failure: "timeout",
          }),
        options.timeoutMs,
      ),
    );
  };
  vi.spyOn(platformBootstrap, "bootstrapWindowsPlatform").mockResolvedValue({ runWindowsJob });
  return calls;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("a step that hangs to its limit reports its progress, silence and process tree", async () => {
  hangingJob();
  const lines = [];
  const processTree = vi.fn(async () => "node.exe pid 4243 cpu 1.5s mem 80 MiB node node-gyp.js");
  const outcome = runWindowsBuildNode(
    [GYP, "install", "24.0.0"],
    { timeoutMs: LIMIT_MS },
    { processTree, report: (line) => lines.push(line) },
  ).catch((error) => error);

  await vi.advanceTimersByTimeAsync(LIMIT_MS);
  const error = await outcome;

  const heartbeats = lines.filter((line) => line.includes("running for"));
  expect(heartbeats).toHaveLength(LIMIT_MS / BUILD_HEARTBEAT_MS - 1);
  expect(heartbeats[0]).toBe(
    "[windows-native-build] node-gyp install: running for 30s, last stderr 29s ago",
  );
  expect(processTree).toHaveBeenCalledTimes(1);
  expect(processTree).toHaveBeenCalledWith(4242);
  expect(lines).toContain(
    `[windows-native-build] node-gyp install: processes ${BUILD_TREE_LEAD_MS / 1000}s before the limit:`,
  );

  expect(error).toBeInstanceOf(Error);
  expect(error.message).toContain("Windows native build subprocess timeout (node-gyp install)");
  expect(error.message).toContain("stopped at its 180s limit after 180s");
  expect(error.message).toContain("its last stderr output was 179s before that");
  expect(error.message).toContain("node.exe pid 4243 cpu 1.5s");
  expect(error.cause.failure).toBe("timeout");
  expect(vi.getTimerCount()).toBe(0);
});

test("a process listing that fails is reported instead of hiding the timeout", async () => {
  hangingJob();
  const outcome = runWindowsBuildNode(
    [GYP, "rebuild"],
    { timeoutMs: LIMIT_MS },
    {
      processTree: async () => {
        throw new Error("fixture listing refused");
      },
      report: () => {},
    },
  ).catch((error) => error);
  await vi.advanceTimersByTimeAsync(LIMIT_MS);
  const error = await outcome;
  expect(error.message).toContain("subprocess timeout (node-gyp rebuild)");
  expect(error.message).toContain("could not list processes: fixture listing refused");
});

test("a limit shorter than the lead time records no tree and says so", async () => {
  hangingJob();
  const processTree = vi.fn();
  const outcome = runWindowsBuildNode(
    [GYP, "install"],
    { timeoutMs: BUILD_TREE_LEAD_MS },
    { processTree, report: () => {} },
  ).catch((error) => error);
  await vi.advanceTimersByTimeAsync(BUILD_TREE_LEAD_MS);
  const error = await outcome;
  expect(processTree).not.toHaveBeenCalled();
  expect(error.message).toContain("No process tree was recorded before the limit.");
});

test("a step that finishes stops reporting and returns its exit code", async () => {
  const runWindowsJob = vi.fn(async () => ({
    exitCode: 0,
    signal: null,
    stdout: new Uint8Array(),
  }));
  vi.spyOn(platformBootstrap, "bootstrapWindowsPlatform").mockResolvedValue({ runWindowsJob });
  const lines = [];
  const processTree = vi.fn();
  await expect(
    runWindowsBuildNode(
      [GYP, "rebuild"],
      { timeoutMs: LIMIT_MS },
      { processTree, report: (line) => lines.push(line) },
    ),
  ).resolves.toBe(0);
  expect(runWindowsJob.mock.calls[0][2]).toMatchObject({ completion: "root", stdout: "inherit" });
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(LIMIT_MS);
  expect(lines).toEqual([]);
  expect(processTree).not.toHaveBeenCalled();
});

test("streams the child's stderr as it arrives", async () => {
  hangingJob();
  const outcome = runWindowsBuildNode(
    [GYP, "install"],
    { timeoutMs: LIMIT_MS },
    { processTree: async () => "", report: () => {} },
  ).catch(() => {});
  await vi.advanceTimersByTimeAsync(1_000);
  expect(process.stderr.write).toHaveBeenCalledWith(
    Buffer.from("gyp http 200 https://example.org/h.tgz\n"),
  );
  await vi.advanceTimersByTimeAsync(LIMIT_MS);
  await outcome;
});

test("names node-gyp commands and probe scripts", () => {
  expect(describeBuildStep([GYP, "install", "24.0.0", "--ensure"])).toBe("node-gyp install");
  expect(describeBuildStep(["/repo/node_modules/node-gyp/bin/node-gyp.js", "rebuild"])).toBe(
    "node-gyp rebuild",
  );
  expect(
    describeBuildStep(["C:\\repo\\scripts\\ci\\probe-windows-usearch.mjs", "C:\\dep\\usearch.js"]),
  ).toBe("probe-windows-usearch");
  expect(describeBuildStep([])).toBe("node");
});

test("lists only the step's descendants, indented by depth", () => {
  const tree = formatProcessTree(
    [
      { ProcessId: 10, ParentProcessId: 1, Name: "helper.exe", KernelModeTime: 0, UserModeTime: 0 },
      {
        ProcessId: 11,
        ParentProcessId: 10,
        Name: "node.exe",
        CommandLine: "node   node-gyp.js\r\n rebuild",
        KernelModeTime: 5_000_000,
        UserModeTime: 15_000_000,
        WorkingSetSize: 64 * 1024 ** 2,
      },
      { ProcessId: 12, ParentProcessId: 11, Name: "MSBuild.exe", UserModeTime: 300_000_000 },
      { ProcessId: 13, ParentProcessId: 1, Name: "unrelated.exe" },
    ],
    10,
  );
  expect(tree.split("\n")).toEqual([
    "node.exe pid 11 cpu 2.0s mem 64 MiB node node-gyp.js rebuild",
    "  MSBuild.exe pid 12 cpu 30.0s mem 0 MiB",
  ]);
  expect(formatProcessTree([], 99)).toBe("(no processes under pid 99)");
});

/**
 * Header preparation against a real scratch directory. Each scripted install
 * outcome is `"partial"` (exits non-zero midway through extraction, as when the
 * headers download ends early), `"incomplete"` (exits 0 but leaves a partial
 * tree) or `"complete"`.
 */
function headerFixture(outcomes, overrides = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "omnesis-header-fixture-"));
  const devdir = join(scratch, "headers");
  const headers = join(devdir, "24.0.0");
  const calls = [];
  const lines = [];
  const options = {
    scratch,
    cwd: scratch,
    env: {},
    arch: "x64",
    version: "24.0.0",
    nodePath: "/fixture/node",
    npmEntry: async () => "/fixture/npm-cli.js",
    gypEntry: () => "/fixture/node-gyp.js",
    retryDelayMs: 0,
    report: (line) => lines.push(line),
    headersComplete: async (root) => existsSync(join(root, "include/node/node_version.h")),
    run: async (args) => {
      calls.push({ args, startedWithLeftovers: existsSync(devdir) });
      const outcome = outcomes[calls.length - 1];
      mkdirSync(join(headers, "include/node/openssl"), { recursive: true });
      writeFileSync(join(headers, "include/node/openssl/pkcs12.h"), "partial");
      if (outcome === "partial") return 6;
      if (outcome === "complete") {
        writeFileSync(join(headers, "include/node/node_version.h"), "complete");
        mkdirSync(join(headers, "x64"), { recursive: true });
        writeFileSync(join(headers, "x64/node.lib"), "invented import library");
      }
      return 0;
    },
    ...overrides,
  };
  return { scratch, devdir, headers, calls, lines, options };
}

test.each(["partial", "incomplete"])(
  "a header install that was %s is retried from an empty directory",
  async (failure) => {
    vi.useRealTimers();
    const f = headerFixture([failure, "complete"]);
    try {
      const prepared = await prepareWindowsNodeBuild(f.options);
      expect(prepared.headers).toBe(f.headers);
      expect(f.calls).toHaveLength(2);
      expect(f.calls.map((call) => call.startedWithLeftovers)).toEqual([false, false]);
      expect(f.calls[0].args.slice(0, 2)).toEqual(["/fixture/node-gyp.js", "install"]);
      expect(f.calls[0].args).toContain("--loglevel=verbose");
      expect(f.calls[0].args).toContain("--ensure");
      expect(f.lines).toEqual([
        `[windows-native-build] node-gyp install attempt 1 of ${HEADER_INSTALL_ATTEMPTS} ${
          failure === "partial" ? "exited with code 6" : "left incomplete headers"
        }`,
      ]);
      expect(existsSync(join(f.headers, "Release/node.lib"))).toBe(true);
      expect(existsSync(join(f.headers, "Debug/node.lib"))).toBe(true);
    } finally {
      rmSync(f.scratch, { recursive: true, force: true });
    }
  },
);

test("header preparation fails after its last attempt and leaves no partial headers", async () => {
  vi.useRealTimers();
  const f = headerFixture(["partial", "incomplete", "partial", "complete"]);
  try {
    await expect(prepareWindowsNodeBuild(f.options)).rejects.toThrow(
      `Could not prepare complete headers for the running Node version and architecture after ${HEADER_INSTALL_ATTEMPTS} attempts`,
    );
    expect(f.calls).toHaveLength(HEADER_INSTALL_ATTEMPTS);
    expect(f.calls.every((call) => !call.startedWithLeftovers)).toBe(true);
    expect(f.lines).toHaveLength(HEADER_INSTALL_ATTEMPTS);
    expect(f.lines.at(-1)).toBe(
      `[windows-native-build] node-gyp install attempt ${HEADER_INSTALL_ATTEMPTS} of ${HEADER_INSTALL_ATTEMPTS} exited with code 6`,
    );
    expect(existsSync(f.devdir)).toBe(false);
  } finally {
    rmSync(f.scratch, { recursive: true, force: true });
  }
});

test("a header install that throws is not retried", async () => {
  vi.useRealTimers();
  const failure = new Error("Windows native build subprocess timeout (node-gyp install)");
  const f = headerFixture([]);
  const run = vi.fn(async () => {
    throw failure;
  });
  try {
    await expect(prepareWindowsNodeBuild({ ...f.options, run })).rejects.toBe(failure);
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    rmSync(f.scratch, { recursive: true, force: true });
  }
});

test("an abort during the pause between attempts stops header preparation", async () => {
  vi.useRealTimers();
  const controller = new AbortController();
  const f = headerFixture(["partial", "complete"]);
  const run = f.options.run;
  const calls = [];
  try {
    await expect(
      prepareWindowsNodeBuild({
        ...f.options,
        signal: controller.signal,
        retryDelayMs: 60_000,
        run: async (args, options) => {
          calls.push(args);
          const code = await run(args, options);
          setImmediate(() => controller.abort());
          return code;
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(1);
  } finally {
    rmSync(f.scratch, { recursive: true, force: true });
  }
});

test("process listing refuses without an absolute Windows system directory", async () => {
  await expect(windowsProcessTree(1, {})).rejects.toThrow("Windows system directory");
  await expect(windowsProcessTree(1, { SystemRoot: "Windows" })).rejects.toThrow(
    "Windows system directory",
  );
});

test.runIf(process.platform === "win32")(
  "lists a live child of this process on Windows",
  async () => {
    vi.useRealTimers();
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    try {
      const tree = await windowsProcessTree(process.pid);
      expect(tree).toMatch(
        new RegExp(`^node\\.exe pid ${child.pid} cpu [\\d.]+s mem \\d+ MiB`, "mu"),
      );
    } finally {
      child.kill();
    }
  },
  30_000,
);
