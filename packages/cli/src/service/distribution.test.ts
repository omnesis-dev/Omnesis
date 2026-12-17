// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { distributionService } from "./distribution.js";
import { defaultExecResolveDeps, resolveServiceExec } from "./exec-resolver.js";

let prefix: string;
beforeEach(() => {
  prefix = realpathSync(mkdtempSync(join(tmpdir(), "omnesis service % ")));
});
afterEach(() => rmSync(prefix, { recursive: true, force: true }));

function put(path: string, value = "") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value, { mode: 0o755 });
  return path;
}
function link(source: string, path: string) {
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(source, path);
  return path;
}
function runtime(root: string, receipt: object) {
  const entry = put(join(root, "packages/cli/dist/index.js"));
  const command = put(join(root, "bin/omnesis"));
  put(join(root, "bin/node"));
  put(join(root, "runtime.json"), JSON.stringify({ format: 1, productVersion: "1.2.3" }));
  put(join(root, "omnesis-distribution.json"), JSON.stringify({ format: 1, ...receipt }));
  return { entry, command };
}

describe.skipIf(process.platform === "win32")("package-owned service launchers", () => {
  test("the archive ignores a second copy on PATH and allows only aliases to this copy", async () => {
    const { entry, command } = runtime(join(prefix, "runtime"), { method: "archive" });
    const which = vi.fn(() => Promise.resolve("/other/bin/omnesis"));
    const deps = { ...defaultExecResolveDeps(), argv1: entry, env: {}, which };
    expect(await resolveServiceExec("gateway", undefined, deps)).toEqual([
      command,
      "gateway",
      "serve",
    ]);
    expect(which).not.toHaveBeenCalled();
    const alias = link(command, join(prefix, "omnesis"));
    expect(await resolveServiceExec("collector", alias, deps)).toEqual([alias, "collector", "run"]);
    await expect(resolveServiceExec("collector", put(join(prefix, "other")), deps)).rejects.toThrow(
      /verify the package launcher/,
    );
  });
  test("Brew upgrades follow opt and refuse a stale keg", () => {
    const keg = join(prefix, "Cellar/omnesis/1.2.3");
    const { entry, command } = runtime(join(keg, "libexec"), { method: "brew" });
    const opt = link(keg, join(prefix, "opt/omnesis"));
    expect(distributionService(entry, command)).toMatchObject({
      command: join(opt, "libexec/bin/omnesis"),
      nodeBinDir: join(opt, "libexec/bin"),
    });
    rmSync(opt);
    expect(() => distributionService(entry)).toThrow(/verify the package launcher/);
  });
  test("an extracted npm runtime resolves its global wrapper and original Node", () => {
    const launcher = put(join(prefix, "lib/node_modules/@omnesis/omnesis/bin/omnesis.cjs"));
    const node = put(join(prefix, "node/bin/node"));
    const { entry, command } = runtime(join(prefix, "cache"), {
      method: "npm-platform",
      launcher,
      node,
    });
    const stable = link(launcher, join(prefix, "bin/omnesis"));
    expect(distributionService(entry, command)).toMatchObject({
      command: stable,
      nodeBinDir: dirname(node),
    });
    rmSync(stable);
    link(put(join(prefix, "other")), stable);
    expect(() => distributionService(entry, command)).toThrow(/verify the package launcher/);
  });
  test("a project-local npm install cannot own persistent services", () => {
    const launcher = put(join(prefix, "project/node_modules/@omnesis/omnesis/bin/omnesis.cjs"));
    const { entry } = runtime(join(prefix, "cache"), {
      method: "npm-platform",
      launcher,
      node: process.execPath,
    });
    expect(() => distributionService(entry)).toThrow(/verify the package launcher/);
  });
  test("a copied Debian package cannot substitute a different system command", () => {
    const { entry } = runtime(prefix, { method: "apt" });
    expect(() => distributionService(entry)).toThrow(/verify the package launcher/);
  });
});
