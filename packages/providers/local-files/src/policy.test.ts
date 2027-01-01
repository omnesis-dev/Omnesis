// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect } from "vitest";
import {
  classifyFile,
  isInMediaLibrary,
  isProtectedAbsolutePath,
  isRefusedPath,
  subtreePruneReason,
} from "./policy.js";

describe("classifyFile", () => {
  test("indexes text and binary allow-list types", () => {
    expect(classifyFile("notes.txt")).toEqual({
      kind: "index",
      mimeType: "text/plain",
      via: "text",
    });
    expect(classifyFile("doc.MD")).toEqual({
      kind: "index",
      mimeType: "text/markdown",
      via: "text",
    });
    expect(classifyFile("data.csv")).toEqual({ kind: "index", mimeType: "text/csv", via: "text" });
    expect(classifyFile("quote.pdf")).toMatchObject({ kind: "index", via: "extract" });
    expect(classifyFile("deck.pptx")).toMatchObject({ kind: "index", via: "extract" });
    expect(classifyFile("sheet.XLSX")).toMatchObject({ kind: "index", via: "extract" });
    expect(classifyFile("saved.eml")).toMatchObject({ kind: "index", via: "extract" });
  });

  test("knows a picture by its extension", () => {
    expect(classifyFile("shot.png")).toEqual({
      kind: "index",
      mimeType: "image/png",
      via: "picture",
    });
    expect(classifyFile("photo.JPG")).toMatchObject({ mimeType: "image/jpeg", via: "picture" });
    expect(classifyFile("scan.tif")).toMatchObject({ mimeType: "image/tiff", via: "picture" });
    expect(classifyFile("icon.svg").kind).toBe("skip");
  });

  test("knows the library of a photo program, in any folder above the file", () => {
    expect(isInMediaLibrary("Pictures/Holiday.photoslibrary/originals/0/a.heic")).toBe(true);
    expect(isInMediaLibrary("catalog-previews.LRDATA/a.jpg")).toBe(true);
    expect(isInMediaLibrary("Pictures/a.photoslibrary.jpg")).toBe(false);
    expect(isInMediaLibrary("Pictures/Holiday/a.jpg")).toBe(false);
  });

  test("refuses archives and media", () => {
    expect(classifyFile("backup.zip")).toEqual({ kind: "skip", reason: "archive" });
    expect(classifyFile("disk.dmg")).toEqual({ kind: "skip", reason: "archive" });
    expect(classifyFile("clip.mp4")).toEqual({ kind: "skip", reason: "media" });
    expect(classifyFile("note.mp3")).toEqual({ kind: "skip", reason: "media" });
  });

  test("refuses secrets before reading", () => {
    expect(classifyFile(".env")).toEqual({ kind: "skip", reason: "secret" });
    expect(classifyFile(".env.production")).toEqual({ kind: "skip", reason: "secret" });
    expect(classifyFile("id_rsa")).toEqual({ kind: "skip", reason: "secret" });
    expect(classifyFile("backup.pem")).toEqual({ kind: "skip", reason: "secret" });
    expect(classifyFile("vault.kdbx")).toEqual({ kind: "skip", reason: "secret" });
    expect(classifyFile("notes.txt")).not.toEqual({ kind: "skip", reason: "secret" });
  });

  test("skips dotfiles, iCloud placeholders, extensionless files", () => {
    expect(classifyFile(".DS_Store")).toEqual({ kind: "skip", reason: "dotfile" });
    // The name macOS actually writes: hidden, and re-suffixed. A test using
    // the un-hidden spelling passes against a classifier that never sees one.
    expect(classifyFile(".report.pdf.icloud")).toEqual({
      kind: "skip",
      reason: "icloud-placeholder",
    });
    expect(classifyFile("Makefile")).toEqual({ kind: "skip", reason: "no-extension" });
    expect(classifyFile("script.sh")).toEqual({ kind: "skip", reason: "type-excluded" });
  });
});

describe("isRefusedPath", () => {
  test("refuses dot segments, dependency trees, and secret dirs", () => {
    expect(isRefusedPath(".git/config")).toBe(true);
    expect(isRefusedPath("proj/node_modules/lib/index.js")).toBe(true);
    expect(isRefusedPath("proj/.venv/bin/activate")).toBe(true);
    expect(isRefusedPath(".ssh/id_rsa")).toBe(true);
    expect(isRefusedPath("Docs/report.pdf")).toBe(false);
    expect(isRefusedPath("Projects/House/quotes.pdf")).toBe(false);
  });

  test("refuses platform config dirs and app bundles", () => {
    expect(isRefusedPath("Library/Caches/x")).toBe(true);
    expect(isRefusedPath(".config/app/settings.json")).toBe(true);
    expect(isRefusedPath("Fancy.app/Contents/Info.plist")).toBe(true);
  });
});

describe("subtreePruneReason", () => {
  test("a .git entry leaves the working tree eligible", () => {
    // Git metadata is excluded by path policy, not by pruning its parent.
    expect(subtreePruneReason([".git", "README.md", "src"])).toBeNull();
    expect(subtreePruneReason(["src", "notes.txt"])).toBeNull();
    expect(subtreePruneReason([])).toBeNull();
  });

  test("an .obsidian entry prunes the vault", () => {
    expect(subtreePruneReason(["daily.md", ".obsidian"])).toBe("obsidian-vault");
  });

  test("an Obsidian vault remains excluded when it also uses git", () => {
    expect(subtreePruneReason([".git", ".obsidian"])).toBe("obsidian-vault");
  });

  test("marker names match exactly", () => {
    expect(subtreePruneReason([".GIT", "notes.txt"])).toBeNull();
    expect(subtreePruneReason(["git", "notes.txt"])).toBeNull();
  });
});

describe("absolute sensitive paths", () => {
  test("configuration roots and their aliases cannot bypass a relative-path deny-list", () => {
    expect(
      isProtectedAbsolutePath("/home/example/.config/app/settings.json", { platform: "linux" }),
    ).toBe(true);
    expect(
      isProtectedAbsolutePath("/Users/example/Library/Preferences/settings.json", {
        platform: "darwin",
      }),
    ).toBe(true);
    expect(
      isProtectedAbsolutePath("C:\\Users\\Example\\AppData\\Local\\settings.json", {
        platform: "win32",
        env: {},
      }),
    ).toBe(true);
    expect(
      isProtectedAbsolutePath("C:\\WINDOWS\\settings.json", { platform: "win32", env: {} }),
    ).toBe(true);
    expect(
      isProtectedAbsolutePath("C:\\Users\\Example\\Documents\\report.txt", {
        platform: "win32",
        env: {},
      }),
    ).toBe(false);
  });

  test("redirected Windows config directories are protected by native case-insensitive containment", () => {
    const env = { LOCALAPPDATA: "D:\\Configuration" };
    expect(
      isProtectedAbsolutePath("d:\\configuration\\app\\settings.json", { platform: "win32", env }),
    ).toBe(true);
    expect(
      isProtectedAbsolutePath("D:\\Configuration-archive\\report.txt", { platform: "win32", env }),
    ).toBe(false);
  });

  test("Windows configuration folders inside a selected tree are refused", () => {
    expect(isRefusedPath("AppData/Local/settings.json", "win32")).toBe(true);
    expect(isRefusedPath("ProgramData/app/settings.json", "win32")).toBe(true);
    expect(isRefusedPath("Windows/System32/settings.json", "win32")).toBe(true);
  });
});

test.each(["linux", "darwin"] as const)(
  "Windows directory names retain their ordinary meaning on %s",
  (platform) => {
    for (const name of ["Windows", "AppData", "ProgramData"]) {
      expect(isRefusedPath(`${name}/report.txt`, platform)).toBe(false);
      expect(
        isProtectedAbsolutePath(`/home/example/Documents/${name}/report.txt`, { platform }),
      ).toBe(false);
    }
  },
);
