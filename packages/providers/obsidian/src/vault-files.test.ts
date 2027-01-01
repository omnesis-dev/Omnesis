// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { VaultFiles, type VaultFilesOptions } from "./vault-files.js";

const options: VaultFilesOptions = { isInsideVault: () => true, onRefused: () => {} };

function vaultOf(...paths: string[]): VaultFiles {
  const vault = new VaultFiles(options);
  for (const path of paths) vault.add({ path, absolutePath: `/vault/${path}` });
  return vault;
}

describe("which file a link means", () => {
  test.each([
    ["a name anywhere in the vault", ["files/deep/a.png"], "a.png", "n.md", "files/deep/a.png"],
    ["a path from the root", ["x/a.png", "y/x/a.png"], "x/a.png", "y/n.md", "x/a.png"],
    ["the end of a path", ["files/trip/a.png"], "trip/a.png", "n.md", "files/trip/a.png"],
    ["a folder name in part only", ["mytrip/a.png"], "trip/a.png", "n.md", undefined],
    [
      "the note's folder first",
      ["a/p.png", "long/folder/p.png"],
      "p.png",
      "long/folder/n.md",
      "long/folder/p.png",
    ],
    ["else the shortest path", ["long/folder/p.png", "b/p.png"], "p.png", "other/n.md", "b/p.png"],
    ["a file beside the note", ["p.png", "a/p.png"], "./p.png", "a/n.md", "a/p.png"],
    ["a file above the note", ["a/p.png", "a/b/p.png"], "../p.png", "a/b/n.md", "a/p.png"],
    ["never above the vault", ["p.png"], "../../p.png", "a/n.md", undefined],
    ["a relative link only there", ["b/p.png"], "./p.png", "a/n.md", undefined],
    ["a leading slash only from the root", ["a/p.png"], "/p.png", "a/n.md", undefined],
    ["another case", ["Files/Photo.PNG"], "photo.png", "n.md", "Files/Photo.PNG"],
    ["the same case before another", ["photo.png", "Photo.png"], "Photo.png", "n.md", "Photo.png"],
    ["accents stored decomposed", ["cafe\u0301.png"], "caf\u00e9.png", "n.md", "cafe\u0301.png"],
    ["nothing hidden", [".cache/p.png", ".p.png"], "p.png", "n.md", undefined],
  ])("%s", (_name, files, link, note, expected) => {
    expect(vaultOf(...files).resolve(link, note)?.path).toBe(expected);
    expect(vaultOf(...files.toReversed()).resolve(link, note)?.path).toBe(expected);
  });
});

describe("files on this computer", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  test("a file that changed since it was looked at is not read as the version seen", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "obsidian-files-")));
    folders.push(folder);
    const realPath = join(folder, "a.txt");
    writeFileSync(realPath, "first");
    const { size, mtimeMs } = statSync(realPath);
    const vault = new VaultFiles(options);
    const seen = { realPath, size, mtime: mtimeMs };
    expect(new TextDecoder().decode(await vault.read(seen))).toBe("first");
    writeFileSync(realPath, "second, longer");
    await expect(vault.read(seen)).rejects.toThrow("changed");
    const outside = new VaultFiles({ ...options, isInsideVault: () => false });
    await expect(outside.read(seen)).rejects.toThrow("outside the vault");
  });

  test("on Windows a file that is only online is known without opening it", async () => {
    const readDirectoryFlags = vi.fn(async (asked: readonly string[]) => {
      if (asked[0]!.endsWith("closed")) return new Map([[asked[0]!, null]]);
      return new Map([
        [asked[0]!, { hidden: new Set<string>(), onlineOnly: new Set(["away.png"]) }],
      ]);
    });
    const vault = new VaultFiles({ ...options, platform: "win32", readDirectoryFlags });
    const onlineOnly = (path: string) =>
      vault.isOnlineOnly({ path, absolutePath: join("/vault", path) });
    expect(await onlineOnly("files/away.png")).toBe(true);
    expect(await onlineOnly("files/here.png")).toBe(false);
    expect(await onlineOnly("closed/here.png")).toBe(true);
    expect(readDirectoryFlags).toHaveBeenCalledTimes(2);
    const elsewhere = new VaultFiles({ ...options, platform: "linux", readDirectoryFlags });
    expect(await elsewhere.isOnlineOnly({ path: "a.png", absolutePath: "/v/a.png" })).toBe(false);
  });
});
