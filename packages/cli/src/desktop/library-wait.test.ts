// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DesktopLibraryFolderError } from "./generation.js";
import { awaitDesktopLibrary } from "./library-wait.js";
import type { DesktopProfile } from "./environment.js";

const folder = join("disk", "Omnesis Library");
const away = new DesktopLibraryFolderError("away", folder, "away");
const library = (configDir: string): DesktopProfile => ({
  configDir,
  instance: "desktop-0123456789abcdef",
  secretService: "test",
});
const wait = (...results: (DesktopProfile | Error)[]) => {
  const sleep = vi.fn(async () => {});
  const find = () => {
    const next = results.shift()!;
    if (next instanceof Error) throw next;
    return next;
  };
  return { sleep, found: awaitDesktopLibrary(away, find, sleep) };
};

describe("a start at login before the library's disk is there", () => {
  it("waits until the disk brings the library back", async () => {
    const back = library(join(folder, "Data"));
    const { sleep, found } = wait(away, away, back);
    await expect(found).resolves.toBe(back);
    expect(sleep).toHaveBeenCalledTimes(3);
  });

  it("gives up once another library, or none, took its place", async () => {
    await expect(wait(away, library("elsewhere")).found).resolves.toBeUndefined();
    const other = new DesktopLibraryFolderError("away", join("other", "Omnesis Library"), "away");
    await expect(wait(other).found).resolves.toBeUndefined();
  });

  it("passes on any other refusal", async () => {
    const shared = new DesktopLibraryFolderError("shared", folder, "shared");
    await expect(wait(shared).found).rejects.toBe(shared);
    await expect(awaitDesktopLibrary(shared, () => library(folder))).rejects.toBe(shared);
  });
});
