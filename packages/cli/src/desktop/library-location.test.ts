// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectedDesktopDirectory } from "./generation.js";
import { desktopPlatform } from "./platform/index.js";
import {
  desktopLibraryLocation,
  leaveMissingDesktopLibrary,
  selectDesktopLibraryLocation,
  resolveDesktopLibraryParent,
} from "./library-location.js";

let root: string;
let anchor: string;
let disk: string;

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "omnesis-location-")));
  anchor = join(root, "support", "app");
  disk = join(root, "disk");
  mkdirSync(disk);
  vi.spyOn(desktopPlatform, "supportDirectory").mockReturnValue(anchor);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("library location", () => {
  it("uses the default until the owner creates a library elsewhere", async () => {
    await expect(desktopLibraryLocation()).resolves.toMatchObject({
      path: join(root, "support"),
      isDefault: true,
      fixed: false,
      freeBytes: expect.any(Number) as number,
    });
    await expect(desktopLibraryLocation(disk)).resolves.toMatchObject({
      path: disk,
      isDefault: false,
      fixed: false,
    });
  });

  it("records a choice that the runtime then follows", async () => {
    await selectDesktopLibraryLocation(disk);
    expect(selectedDesktopDirectory(anchor)).toBe(join(disk, "Omnesis Library", "Data"));
    await expect(desktopLibraryLocation()).resolves.toMatchObject({
      path: disk,
      isDefault: false,
      fixed: true,
    });
  });

  it("lets go of a library whose disk is gone, and only then", async () => {
    const forgotten: string[] = [];
    const leave = () =>
      leaveMissingDesktopLibrary((profile) => {
        forgotten.push(profile.configDir);
        return Promise.resolve();
      });
    await expect(leave()).rejects.toThrow("nothing was changed");
    await selectDesktopLibraryLocation(disk);
    await expect(leave()).rejects.toThrow("nothing was changed");
    const away = join(root, "unplugged");
    renameSync(disk, away);
    await leave();
    expect(forgotten).toEqual([join(disk, "Omnesis Library", "Data")]);
    expect(existsSync(anchor)).toBe(false);
    expect(selectedDesktopDirectory(anchor)).toBe(anchor);
    expect(existsSync(join(away, "Omnesis Library", "identity.json"))).toBe(true);
    // The record of where it was stays.
    const kept = readdirSync(dirname(anchor)).find((name) => name.includes(".missing-"));
    expect(existsSync(join(dirname(anchor), kept!, "library-location.json"))).toBe(true);
  });

  it("never moves a setup that has started", async () => {
    mkdirSync(anchor, { recursive: true });
    await expect(selectDesktopLibraryLocation(disk)).rejects.toThrow("already started");
  });

  it("follows a link to the folder it leads to", async () => {
    symlinkSync(disk, join(root, "link"));
    await expect(resolveDesktopLibraryParent(join(root, "link"))).resolves.toBe(disk);
    await selectDesktopLibraryLocation(join(root, "link"));
    expect(selectedDesktopDirectory(anchor)).toBe(join(disk, "Omnesis Library", "Data"));
  });

  it("refuses folders that cannot hold a library", async () => {
    await expect(resolveDesktopLibraryParent("relative")).rejects.toThrow("connected");
    await expect(resolveDesktopLibraryParent(join(root, "missing"))).rejects.toThrow("connected");
    mkdirSync(join(disk, "Omnesis Library"));
    await expect(resolveDesktopLibraryParent(disk)).rejects.toThrow("already has");
  });

  it.runIf(process.platform === "win32")("refuses a folder its access list protects", async () => {
    execFileSync("icacls", [disk, "/deny", `${userInfo().username}:(AD,WD)`]);
    await expect(resolveDesktopLibraryParent(disk)).rejects.toThrow("you can write to");
    execFileSync("icacls", [disk, "/remove:d", userInfo().username]);
    await expect(resolveDesktopLibraryParent(disk)).resolves.toBe(disk);
  });

  it("leaves nothing behind in a folder it looked at", async () => {
    await resolveDesktopLibraryParent(disk);
    expect(readdirSync(disk)).toEqual([]);
  });
});
