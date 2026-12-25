// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectedDesktopDirectory } from "./generation.js";
import { desktopPlatform } from "./platform/index.js";
import {
  desktopLibraryLocation,
  selectDesktopLibraryLocation,
  validateDesktopLibraryParent,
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

  it("never moves a setup that has started", async () => {
    mkdirSync(anchor, { recursive: true });
    await expect(selectDesktopLibraryLocation(disk)).rejects.toThrow("already started");
  });

  it("refuses folders that cannot hold a library", async () => {
    await expect(validateDesktopLibraryParent("relative")).rejects.toThrow("connected");
    await expect(validateDesktopLibraryParent(join(root, "missing"))).rejects.toThrow("connected");
    symlinkSync(disk, join(root, "link"));
    await expect(validateDesktopLibraryParent(join(root, "link"))).rejects.toThrow("connected");
    mkdirSync(join(disk, "Omnesis Library"));
    await expect(validateDesktopLibraryParent(disk)).rejects.toThrow("already has");
  });
});
