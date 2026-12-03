// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test.each(["cli", "gateway"])(
  "%s refuses unsupported runtime before creating configuration",
  async (kind) => {
    const root = mkdtempSync(join(tmpdir(), "omnesis-startup-node-"));
    roots.push(root);
    const home = join(root, "home"),
      config = join(root, "config");
    mkdirSync(home);
    const preload = join(root, "old-version.mjs");
    // A subprocess metadata seam exercises the actual entry ordering on every CI
    // platform; qualification on an actual older interpreter is audited separately.
    writeFileSync(preload, 'Object.defineProperty(process.versions,"node",{value:"24.21.0"});\n');
    const child = spawn(
      process.execPath,
      [
        "--import",
        pathToFileURL(preload).href,
        "--import",
        pathToFileURL(resolve("node_modules/tsx/dist/loader.mjs")).href,
        resolve(`packages/${kind}/src/index.ts`),
        "--version",
      ],
      {
        cwd: process.cwd(),
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH ?? "",
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          HOME: home,
          USERPROFILE: home,
          OMNESIS_CONFIG_DIR: config,
          OMNESIS_RUNTIME_MODE: "test",
          OMNESIS_TELEMETRY: "off",
          OMNESIS_GATEWAY_URL: "https://127.0.0.1:17699",
          OMNESIS_TOKEN: "synthetic-startup-token",
          OMNESIS_GATEWAY_PORT: "0",
        },
      },
    );
    let stderr = "";
    child.stderr.on("data", (data) => (stderr += data));
    child.stdout.resume();
    const kill = () => {
      if (!child.pid) return;
      if (process.platform === "win32") {
        if (child.exitCode === null && child.signalCode === null)
          spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
    };
    const timer = setTimeout(kill, 10000);
    try {
      const code = await new Promise((res, rej) => {
        child.once("error", rej);
        child.once("close", res);
      });
      expect(code, stderr).toBe(1);
      expect(stderr).toContain("requires Node >=24.22.1 <25 || >=26.12.1");
      expect(existsSync(config)).toBe(false);
    } finally {
      clearTimeout(timer);
      kill();
    }
  },
  15000,
);
