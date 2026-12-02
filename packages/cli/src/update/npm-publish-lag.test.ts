// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import {
  isNpmPublishLag,
  NPM_PUBLISH_LAG_WAITS_SECONDS,
  runThroughNpmPublishLag,
} from "./npm-publish-lag.js";
import type { CommandSpec } from "./detect.js";

/** npm's own lines, as its debug log records them. */
const TARBALL_404 =
  "25 error code E404\n" +
  "26 error 404 Not Found - GET http://localhost:4873/fake-dep/-/fake-dep-7.66.0.tgz - file doesn't exist on uplink\n";
const ETARGET =
  "20 error code ETARGET\n21 error notarget No matching version found for fake-dep@^7.66.0.\n";
const MISSING_PACKAGE =
  "25 error code E404\n26 error 404 Not Found - GET https://registry.example.org/fake-missing - Not found\n";
const NETWORK = "30 error code ECONNRESET\n31 error network aborted\n";
const AUTH =
  "25 error code E401\n26 error 401 Unauthorized - GET https://registry.example.org/fake-dep\n";

const INSTALL: CommandSpec = {
  command: "npm",
  args: ["install", "-g", "omnesis@1.2.3"],
  retriesNpmPublishLag: true,
};

interface Outcome {
  code: number;
  signal?: NodeJS.Signals | null;
  stdout: string;
}

/**
 * A runner that writes each scripted failure into the npm logs directory the
 * spec names, as npm does, and records every spec it ran.
 */
function scriptedNpm(logs: Array<string | null>, codes?: number[]) {
  const specs: CommandSpec[] = [];
  const run = async (spec: CommandSpec): Promise<Outcome> => {
    specs.push(spec);
    const log = logs[specs.length - 1];
    if (log === undefined) throw new Error("unexpected run");
    const dir = spec.env?.npm_config_logs_dir;
    if (dir) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "2026-01-01T00_00_00_000Z-debug-0.log"), log ?? "ok\n");
    }
    return { code: log === null ? 0 : (codes?.[specs.length - 1] ?? 1), stdout: "" };
  };
  return { run, specs };
}

function quietOptions() {
  const waits: number[] = [];
  const notices: string[] = [];
  return {
    waits,
    notices,
    options: {
      sleep: async (ms: number) => {
        waits.push(ms);
      },
      notice: (message: string) => notices.push(message),
    },
  };
}

describe("isNpmPublishLag", () => {
  test.each([
    ["a tarball 404", TARBALL_404, true],
    ["a dependency version not listed yet", ETARGET, true],
    ["a package the registry does not have", MISSING_PACKAGE, false],
    ["a network failure npm already retried", NETWORK, false],
    ["a refused credential", AUTH, false],
  ])("%s", (_name, log, expected) => {
    expect(isNpmPublishLag(log)).toBe(expected);
  });

  test("agrees with the installer's shell copy", () => {
    const installer = readFileSync(
      fileURLToPath(new URL("../../../../scripts/install.sh", import.meta.url)),
      "utf8",
    );
    const start = installer.indexOf("npm_publish_lag() {");
    expect(start).toBeGreaterThan(0);
    const fn = installer.slice(start, installer.indexOf("\n}\n", start) + 3);
    const dir = mkdtempSync(join(tmpdir(), "omnesis-publish-lag-shell-"));
    try {
      for (const log of [TARBALL_404, ETARGET, MISSING_PACKAGE, NETWORK, AUTH]) {
        writeFileSync(join(dir, "debug-0.log"), log);
        const shell = spawnSync("sh", ["-c", `${fn}\nnpm_publish_lag "$1"`, "sh", dir]);
        expect(shell.status === 0, log).toBe(isNpmPublishLag(log));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("waits the same pauses as the installer's shell copy", () => {
    const installer = readFileSync(
      fileURLToPath(new URL("../../../../scripts/install.sh", import.meta.url)),
      "utf8",
    );
    const start = installer.indexOf("NPM_PUBLISH_LAG_WAITS=");
    expect(start).toBeGreaterThan(0);
    const fn = installer.indexOf("npm_publish_lag_wait() {", start);
    const definitions = installer.slice(start, installer.indexOf("\n}\n", fn) + 3);
    const shell = spawnSync("sh", [
      "-c",
      `${definitions}\necho "$NPM_PUBLISH_LAG_ATTEMPTS"\n` +
        `i=1; while w=$(npm_publish_lag_wait "$i"); [ -n "$w" ]; do echo "$w"; i=$((i + 1)); done`,
    ]);
    expect(shell.status, shell.stderr.toString()).toBe(0);
    const [attempts, ...waits] = shell.stdout.toString().trim().split("\n").map(Number);
    expect(waits).toEqual([...NPM_PUBLISH_LAG_WAITS_SECONDS]);
    expect(attempts).toBe(NPM_PUBLISH_LAG_WAITS_SECONDS.length + 1);
  });
});

describe("runThroughNpmPublishLag", () => {
  const kept: string[] = [];
  afterEach(() => {
    for (const dir of kept.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  /** The logs root of a run, from the first attempt's directory. */
  const logsRoot = (spec: CommandSpec) => join(spec.env!.npm_config_logs_dir!, "..");

  test("runs again after a tarball 404 and returns the success", async () => {
    const npm = scriptedNpm([TARBALL_404, null]);
    const { waits, notices, options } = quietOptions();
    const outcome = await runThroughNpmPublishLag(INSTALL, npm.run, options);
    expect(outcome.code).toBe(0);
    expect(npm.specs).toHaveLength(2);
    expect(waits).toEqual([30_000]);
    expect(notices[0]).toContain("attempt 1 of 5");
    // Each attempt logs into its own private directory, removed on success.
    expect(npm.specs[0]!.env!.npm_config_logs_dir).not.toBe(npm.specs[1]!.env!.npm_config_logs_dir);
    expect(npm.specs[0]!.args).toEqual(INSTALL.args);
    expect(existsSync(logsRoot(npm.specs[0]!))).toBe(false);
  });

  test("keeps the spec's own environment beside the logs directory", async () => {
    const npm = scriptedNpm([null]);
    await runThroughNpmPublishLag(
      { ...INSTALL, env: { npm_config_fund: "false" } },
      npm.run,
      quietOptions().options,
    );
    expect(npm.specs[0]!.env).toMatchObject({ npm_config_fund: "false" });
  });

  test("stops after five attempts with the last failure, keeping npm's logs", async () => {
    const npm = scriptedNpm(
      [TARBALL_404, ETARGET, TARBALL_404, TARBALL_404, TARBALL_404],
      [1, 1, 1, 1, 7],
    );
    const { waits, notices, options } = quietOptions();
    const outcome = await runThroughNpmPublishLag(INSTALL, npm.run, options);
    kept.push(logsRoot(npm.specs[0]!));
    expect(outcome.code).toBe(7);
    expect(npm.specs).toHaveLength(5);
    expect(waits).toEqual([30_000, 60_000, 120_000, 120_000]);
    expect(notices.at(-1)).toContain("after 5 attempts");
    expect(existsSync(npm.specs[4]!.env!.npm_config_logs_dir!)).toBe(true);
  });

  test("the last attempt comes after a 404 cached by npm's CDN has expired", () => {
    // npm's CDN answers a tarball 404 with `cache-control: public, max-age=300`.
    const total = NPM_PUBLISH_LAG_WAITS_SECONDS.reduce((sum, seconds) => sum + seconds, 0);
    expect(total).toBeGreaterThan(300);
  });

  test.each([
    ["a missing package", MISSING_PACKAGE],
    ["a network failure", NETWORK],
    ["a refused credential", AUTH],
  ])("returns %s at once", async (_name, log) => {
    const npm = scriptedNpm([log]);
    const { waits, notices, options } = quietOptions();
    const outcome = await runThroughNpmPublishLag(INSTALL, npm.run, options);
    kept.push(logsRoot(npm.specs[0]!));
    expect(outcome.code).toBe(1);
    expect(npm.specs).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("a killed install is not run again", async () => {
    const specs: CommandSpec[] = [];
    const outcome = await runThroughNpmPublishLag(
      INSTALL,
      async (spec) => {
        specs.push(spec);
        const dir = spec.env!.npm_config_logs_dir!;
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "debug-0.log"), TARBALL_404);
        return { code: 1, signal: "SIGTERM" as const, stdout: "" };
      },
      quietOptions().options,
    );
    kept.push(logsRoot(specs[0]!));
    expect(outcome.signal).toBe("SIGTERM");
    expect(specs).toHaveLength(1);
  });

  test("an update interrupted during the pause returns the failure", async () => {
    const npm = scriptedNpm([TARBALL_404, null]);
    const controller = new AbortController();
    const outcome = await runThroughNpmPublishLag(INSTALL, npm.run, {
      signal: controller.signal,
      sleep: async () => controller.abort(),
      notice: () => {},
    });
    kept.push(logsRoot(npm.specs[0]!));
    expect(outcome.code).toBe(1);
    expect(npm.specs).toHaveLength(1);
  });

  test("a command not marked for it runs once, untouched", async () => {
    const specs: CommandSpec[] = [];
    const spec: CommandSpec = { command: "npm", args: ["ci"] };
    await runThroughNpmPublishLag(
      spec,
      async (ran) => {
        specs.push(ran);
        return { code: 1, stdout: "" };
      },
      quietOptions().options,
    );
    expect(specs).toEqual([spec]);
  });
});
