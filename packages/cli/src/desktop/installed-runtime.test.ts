// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  desktopRuntimeReplaced,
  installedDesktopEpoch,
  watchInstalledRuntime,
} from "./installed-runtime.js";

let directory: string;
let node: string;
const install = (build: string) => writeFileSync(join(directory, "desktop-runtime.json"), build);
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "omnesis-runtime-"));
  node = join(directory, "node");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it("names installed code by its manifest", () => {
  expect(installedDesktopEpoch(node)).toBeNull();
  install("one");
  const first = installedDesktopEpoch(node);
  expect(first).toMatch(/^[a-f0-9]{64}$/u);
  install("two");
  expect(installedDesktopEpoch(node)).not.toBe(first);
  install("");
  expect(() => installedDesktopEpoch(node)).toThrow("invalid");
  rmSync(join(directory, "desktop-runtime.json"));
  mkdirSync(join(directory, "desktop-runtime.json"));
  expect(() => installedDesktopEpoch(node)).toThrow("invalid");
});

it("waits until a replacement stays in place", async () => {
  const seen = [null, "old", new Error("half written"), "new", "newer", "newer"];
  const read = () => {
    const next = seen.shift()!;
    if (next instanceof Error) throw next;
    return next;
  };
  const change = watchInstalledRuntime(new AbortController().signal, {
    running: "old",
    read,
    pollMs: 1,
  });
  await expect(change).resolves.toBe("replaced");
  expect(seen).toEqual([]);
});

it("notices removal and stops with its caller", async () => {
  const options = { running: "old", read: () => null, pollMs: 1 };
  await expect(watchInstalledRuntime(new AbortController().signal, options)).resolves.toBe(
    "removed",
  );
  await expect(watchInstalledRuntime(AbortSignal.abort(), options)).rejects.toThrow();
});

it("knows when a process no longer runs the installed code", () => {
  expect(desktopRuntimeReplaced("old", () => "old")).toBe(false);
  expect(desktopRuntimeReplaced("old", () => "new")).toBe(true);
  expect(desktopRuntimeReplaced("old", () => null)).toBe(true);
  const halfWritten = () => {
    throw new Error("half written");
  };
  expect(desktopRuntimeReplaced("old", halfWritten)).toBe(true);
  expect(desktopRuntimeReplaced(null, () => "new")).toBe(false);
});
