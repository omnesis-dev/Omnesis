// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sourceRecoveryLauncher } from "./source-launcher.js";

const scratch: string[] = [];
afterEach(() => {
  for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Execute the production predicate, substituting only reported runtime metadata. */
function fixture(version: string, kegVersion?: string) {
  const root = mkdtempSync(join(tmpdir(), "omnesis-launcher-node-"));
  scratch.push(root);
  const bin = join(root, "bin"),
    prefix = join(root, "brew"),
    source = join(root, "source");
  const launched = join(root, "launched"),
    config = join(root, "config");
  mkdirSync(bin);
  mkdirSync(join(source, "node_modules/tsx/dist"), { recursive: true });
  writeFileSync(join(source, "node_modules/tsx/dist/loader.mjs"), "");
  const node = (path: string, reported: string) =>
    writeFileSync(
      path,
      `#!${process.execPath}
const fs=require('node:fs'),vm=require('node:vm');
if(process.argv[2]==='-e') vm.runInNewContext(process.argv[3],{process:{...process, versions:{...process.versions,node:${JSON.stringify(reported)}},argv:[process.execPath,...process.argv.slice(4)]},require});
else { fs.writeFileSync(${JSON.stringify(launched)},${JSON.stringify(reported)}); }
`,
      { mode: 0o755 },
    );
  node(join(bin, "node"), version);
  if (kegVersion) {
    mkdirSync(join(prefix, "opt/node@24/bin"), { recursive: true });
    node(join(prefix, "opt/node@24/bin/node"), kegVersion);
  }
  const launcher = join(root, "omnesis");
  // Keep the production predicate and branching, but isolate absolute Homebrew
  // discovery so a configured test host cannot supply a second real Node.
  const production = sourceRecoveryLauncher(source, config);
  const isolated = production.replace(
    " /opt/homebrew /usr/local /home/linuxbrew/.linuxbrew; do",
    ' "$HOMEBREW_PREFIX/unavailable"; do',
  );
  expect(isolated).not.toBe(production);
  writeFileSync(launcher, isolated);
  const result = spawnSync("/bin/sh", [launcher, "status"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:/usr/bin:/bin`,
      HOMEBREW_PREFIX: prefix,
      OMNESIS_RUNTIME_MODE: "test",
      OMNESIS_CONFIG_DIR: config,
    },
  });
  return { ...result, launched: existsSync(launched), configExists: existsSync(config) };
}

describe.skipIf(process.platform === "win32")("source launcher Node selection", () => {
  it.each(["24.21.0", "24.22.0", "25.0.0", "26.12.0", "24.22.1-rc.1"])(
    "refuses unsupported Node %s before the CLI or update state",
    (version) => {
      const result = fixture(version);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain("requires Node");
      expect(result.launched).toBe(false);
      expect(result.configExists).toBe(false);
    },
  );
  it.each(["24.22.1", "24.23.0", "26.12.1", "27.0.0"])(
    "launches with supported Node %s",
    (version) => {
      const result = fixture(version);
      expect(result.status, result.stderr).toBe(0);
      expect(result.launched).toBe(true);
    },
  );
  it("selects a qualified Homebrew keg when PATH Node is too old", () => {
    const result = fixture("24.22.0", "24.22.1");
    expect(result.status, result.stderr).toBe(0);
    expect(result.launched).toBe(true);
  });
  it("refuses an unsupported Homebrew keg too", () => {
    const result = fixture("25.0.0", "24.22.0");
    expect(result.status, result.stderr).toBe(1);
    expect(result.launched).toBe(false);
  });
});
