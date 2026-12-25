// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test, vi } from "vitest";
import { MANAGED_CODEX_QUALIFIED_VERSION } from "./codex-managed-policy-version.js";
import { managedCodexPoolAuthFiles } from "./codex-managed-auth.js";
import * as nativeResolver from "./codex-managed-native-command.js";

const execute = promisify(execFile);
// These fixtures execute the managed native target, not the portable npm launcher.
const nativeFixtureSupported =
  ["darwin", "linux", "win32"].includes(process.platform) &&
  (process.arch === "arm64" || process.arch === "x64");
test.skipIf(!nativeFixtureSupported)(
  "the pinned npm launcher resolves to its architecture-specific native executable",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-sdk-native-"));
    try {
      const require = createRequire(import.meta.url);
      const command = join(
        dirname(require.resolve("@openai/codex/package.json")),
        "bin",
        "codex.js",
      );
      const info = await nativeResolver.resolveManagedCodexNativeCommand({
        source: "managed",
        command,
        packageName: "@openai/codex",
        packageVersion: MANAGED_CODEX_QUALIFIED_VERSION,
      });
      expect(info.command).not.toBe(command);
      expect(basename(info.command)).toBe(process.platform === "win32" ? "codex.exe" : "codex");
      expect(basename(dirname(info.command))).toBe("bin");
      expect((await nativeResolver.resolveManagedCodexNativeCommand(info)).command).toBe(
        info.command,
      );
      const result = await execute(info.command, ["--version"], {
        env: {
          PATH: process.env.PATH,
          HOME: root,
          CODEX_HOME: root,
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        },
        timeout: 10000,
      });
      expect(result.stdout.trim()).toBe(`codex-cli ${MANAGED_CODEX_QUALIFIED_VERSION}`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("an arbitrary interpreter cannot replace the managed native executable", async () => {
  await expect(
    nativeResolver.resolveManagedCodexNativeCommand({
      source: "override",
      command: process.execPath,
    }),
  ).rejects.toThrow(/pinned native Codex executable/u);
});

test.skipIf(nativeFixtureSupported)(
  "managed native execution refuses an unsupported host target",
  async () => {
    const require = createRequire(import.meta.url);
    const command = join(dirname(require.resolve("@openai/codex/package.json")), "bin", "codex.js");
    await expect(
      nativeResolver.resolveManagedCodexNativeCommand({
        source: "managed",
        command,
        packageName: "@openai/codex",
        packageVersion: MANAGED_CODEX_QUALIFIED_VERSION,
      }),
    ).rejects.toThrow(/pinned native Codex executable/u);
  },
);

test.skipIf(!nativeFixtureSupported || process.platform === "win32")(
  "credential inspection tolerates Codex command shims but still finds credentials and rejects other aliases",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-shims-"));
    try {
      const command = join(
        dirname(createRequire(import.meta.url).resolve("@openai/codex/package.json")),
        "bin",
        "codex.js",
      );
      const native = await nativeResolver.resolveManagedCodexNativeCommand({
        source: "managed",
        command,
        packageName: "@openai/codex",
        packageVersion: MANAGED_CODEX_QUALIFIED_VERSION,
      });
      const dir = join(
        root,
        "state",
        "tmp",
        process.platform === "linux" ? "arg0-linux" : "arg0-macos",
        "codex-arg0ABC123",
      );
      await mkdir(dir, { recursive: true });
      const shim = join(dir, "apply_patch");
      await symlink(native.command, shim);
      await symlink(native.command, join(dir, "applypatch"));
      await symlink(native.command, join(dir, "codex-linux-sandbox"));
      expect(await managedCodexPoolAuthFiles(root)).toEqual([]);
      const auth = join(dir, "auth.json");
      await writeFile(auth, "fixture");
      expect(await managedCodexPoolAuthFiles(root)).toEqual([auth]);
      await unlink(shim);
      await symlink(root, shim);
      await expect(managedCodexPoolAuthFiles(root)).rejects.toThrow(/unsafe state alias/);
      await unlink(shim);
      await symlink(native.command, join(root, "applypatch"));
      await expect(managedCodexPoolAuthFiles(root)).rejects.toThrow(/unsafe state alias/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "credential inspection accepts only the matching command path across desktop runtime epochs",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "omnesis-epoch-"));
    const command = (epoch: string) =>
      join(
        root,
        "runtime",
        epoch,
        "node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex",
      );
    const resolver = vi
      .spyOn(nativeResolver, "resolveManagedCodexNativeCommand")
      .mockImplementation(async (info) => ({ ...info, command: command("a".repeat(64)) }));
    try {
      const pool = join(root, "home");
      const dir = join(pool, "tmp/arg0-macos/codex-arg0ABC123");
      await mkdir(dir, { recursive: true });
      const shim = join(dir, "apply_patch");
      const old = command("b".repeat(64));
      await symlink(old, shim);
      await symlink(old, join(dir, "applypatch"));
      const auth = join(pool, "auth.json");
      await writeFile(auth, "fixture");
      expect(await managedCodexPoolAuthFiles(pool)).toEqual([auth]);
      for (const target of [
        command("b".repeat(63)),
        command("z".repeat(64)),
        old + "-other",
        old.replace(root, root + "-other"),
        old.replace("/vendor/", "/../vendor/"),
      ]) {
        await unlink(shim);
        await symlink(target, shim);
        await expect(managedCodexPoolAuthFiles(pool)).rejects.toThrow(/unsafe state alias/);
      }
    } finally {
      resolver.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  },
);
