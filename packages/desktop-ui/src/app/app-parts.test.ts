// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { LibraryRefusal } from "../library/api.js";
import { failureText } from "./failures.js";
import {
  backupFileProblem,
  readRecoveryFile,
  recoveryFileProblem,
  selectFile,
  writeProblem,
} from "./files.js";
import { Preferences } from "./preferences.js";

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), "omnesis-parts-"))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("preferences", () => {
  const theme = z.enum(["system", "dark"]);

  it("keeps choices for the next start, readable only by their owner", () => {
    const path = join(folder, "settings", "window.json");
    new Preferences(path).set("theme", "dark");
    expect(new Preferences(path).get("theme", theme, "system")).toBe("dark");
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("keeps a choice until the end when it cannot be saved", () => {
    const failures: unknown[] = [];
    writeFileSync(join(folder, "taken"), "");
    const preferences = new Preferences(join(folder, "taken", "window.json"), (error) =>
      failures.push(error),
    );
    preferences.set("theme", "dark");
    expect(preferences.get("theme", theme, "system")).toBe("dark");
    expect(failures).toHaveLength(1);
  });

  it("falls back when the file or one choice is damaged", () => {
    const path = join(folder, "window.json");
    writeFileSync(path, "{");
    expect(new Preferences(path).get("theme", theme, "system")).toBe("system");
    writeFileSync(path, JSON.stringify({ theme: 4, other: true }));
    const preferences = new Preferences(path);
    expect(preferences.get("theme", theme, "system")).toBe("system");
    expect(preferences.get("other", z.boolean(), false)).toBe(true);
  });
});

describe("failure wording", () => {
  it.each([
    ["Turn on Bluetooth and try again.", true],
    ["Choose a folder on a disk connected to this computer.", true],
    ["connect ECONNREFUSED 127.0.0.1:7600", false],
    ["The request failed with status 502.", false],
    ["Cannot read properties of undefined.", false],
    ["Could not open /home/maya/file.", false],
  ])("%s", (text, shown) => {
    expect(failureText(new Error(text), "Other.")).toBe(shown ? text : "Other.");
  });

  it("says that the library’s computer is full, without the library’s figures", () => {
    const full = (text: string) =>
      failureText(new LibraryRefusal(507, undefined, text, {}), "Other.");
    expect(full("need ~4.8 MB, but only 0 B is free in S:\\Data")).toContain("enough free space");
    expect(full("Storage limit reached.")).toBe("Storage limit reached.");
  });
});

describe("chosen files", () => {
  it("says why a recovery file was not taken", async () => {
    const missing = await readRecoveryFile("/fictional/recovery.json").catch(recoveryFileProblem);
    expect(missing).toContain("can’t be read any more");
    const denied = Object.assign(new Error("fictional"), { code: "EACCES" });
    expect(recoveryFileProblem(denied)).toContain("isn’t allowed to open");
    expect(recoveryFileProblem(new Error("fictional"))).toContain("isn’t an Omnesis recovery file");
  });

  it.each([
    ["ENOSPC", "enough free space there"],
    ["EACCES", "isn’t allowed to write"],
    ["EIO", "may have been disconnected"],
    ["ECONNREFUSED", undefined],
  ])("says why a file could not be written: %s", (code, words) => {
    const problem = writeProblem(Object.assign(new Error("fictional"), { code }));
    if (words) expect(problem).toContain(words);
    else expect(problem).toBeUndefined();
  });

  it("accepts one ordinary file of a fitting size", async () => {
    const path = join(folder, "a.tar");
    writeFileSync(path, "abc");
    await expect(selectFile(path, 3)).resolves.toMatchObject({ path, bytes: 3 });
    await expect(selectFile(path, 2)).rejects.toThrow();
    writeFileSync(path, "");
    await expect(selectFile(path, 3)).rejects.toThrow();
  });

  it("refuses folders and links", async () => {
    mkdirSync(join(folder, "sub"));
    await expect(selectFile(join(folder, "sub"), 1e9)).rejects.toThrow();
    if (process.platform === "win32") return;
    writeFileSync(join(folder, "real"), "x");
    symlinkSync(join(folder, "real"), join(folder, "link"));
    await expect(selectFile(join(folder, "link"), 1e9)).rejects.toThrow();
  });

  it("says why a chosen backup was not taken", async () => {
    const path = join(folder, "backup.tar");
    const problem = (limit: number) => selectFile(path, limit).then(String, backupFileProblem);
    writeFileSync(path, "");
    expect(await problem(10)).toContain("is empty");
    writeFileSync(path, "abc");
    expect(await problem(2)).toContain("enough free space");
    expect(backupFileProblem({ code: "EACCES" })).toContain("isn’t allowed");
    expect(backupFileProblem({ code: "ENOENT" })).toContain("disk is connected");
    expect(backupFileProblem(new Error("fictional"))).toContain("can’t be used");
  });

  it("reads only one small object as a recovery file", async () => {
    const path = join(folder, "key.json");
    for (const content of ["[]", "null", "text", JSON.stringify({ a: "x".repeat(20_000) })]) {
      writeFileSync(path, content);
      await expect(readRecoveryFile(path)).rejects.toThrow();
    }
  });
});
