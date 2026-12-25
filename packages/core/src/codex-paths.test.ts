// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  CODEX_KEYRING_SERVICE,
  codexKeyringAccount,
  codexKeyringEntry,
  codexPaths,
  ownedCodexHomes,
} from "./codex-paths.js";

const roots: string[] = [];
function configDir(): string {
  // The native lookup also spells out a short Windows name such as RUNNER~1.
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), "omnesis-codex-homes-"));
  roots.push(root);
  return join(root, "library");
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("owned Codex homes", () => {
  test("the Keychain account is cli| and the first 16 hex of the home path's SHA-256", () => {
    const home = join(configDir(), "codex-home", "desktop-0123456789abcdef");
    const expected = createHash("sha256").update(home).digest("hex").slice(0, 16);
    expect(codexKeyringAccount(home)).toBe(`cli|${expected}`);
    expect(codexKeyringAccount(home)).toMatch(/^cli\|[a-f0-9]{16}$/u);
  });

  test("on Windows the entry is the key of an encrypted sign-in, named by the home's canonical path", () => {
    const home = join(configDir(), "codex-home", "desktop-0123456789abcdef");
    const digest = createHash("sha256").update(`\\\\?\\${home}`).digest("hex").slice(0, 16);
    const erased = codexKeyringEntry(home, "win32");
    expect(erased).toEqual({ service: "codex", account: `secrets|${digest}` });
    mkdirSync(home, { recursive: true });
    expect(codexKeyringEntry(home, "win32")).toEqual(erased);
    for (const platform of ["darwin", "linux"] as const)
      expect(codexKeyringEntry(home, platform)).toEqual({
        service: CODEX_KEYRING_SERVICE,
        account: codexKeyringAccount(home),
      });
  });

  test.runIf(process.platform === "win32")(
    "a home spelled in another case names the same Windows entry",
    () => {
      const home = join(configDir(), "codex-home");
      mkdirSync(home, { recursive: true });
      expect(codexKeyringEntry(home.toUpperCase())).toEqual(codexKeyringEntry(home));
    },
  );

  test("a config directory with no Codex state owns only its root home", () => {
    const dir = configDir();
    expect(ownedCodexHomes(dir)).toEqual([codexPaths(dir).home]);
  });

  test("lists every generation's home and every pool member, and nothing outside", () => {
    const dir = configDir();
    const current = codexPaths(dir, "desktop-0123456789abcdef");
    const earlier = codexPaths(dir, "desktop-fedcba9876543210");
    for (const path of [
      current.home,
      earlier.home,
      join(current.poolHomeBase, "0"),
      join(current.poolHomeBase, "inference", "1"),
      join(earlier.poolHomeBase, "0"),
    ])
      mkdirSync(path, { recursive: true });
    mkdirSync(join(codexPaths(dir).home, "sessions"), { recursive: true });
    const outside = join(dir, "..", "elsewhere");
    mkdirSync(outside);
    symlinkSync(outside, join(current.poolHomeBase, "2"));

    const homes = ownedCodexHomes(dir);
    expect(homes).toEqual(
      expect.arrayContaining([
        codexPaths(dir).home,
        current.home,
        earlier.home,
        join(current.poolHomeBase, "0"),
        join(current.poolHomeBase, "inference", "1"),
        join(earlier.poolHomeBase, "0"),
      ]),
    );
    expect(homes).not.toContain(join(codexPaths(dir).home, "sessions"));
    expect(homes).not.toContain(join(current.poolHomeBase, "2"));
    expect(homes.every((home) => home.startsWith(dir))).toBe(true);
  });
});
