// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { assertShellTree } from "./shell-tree.mjs";

let folder;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "omnesis-shell-tree-"));
  for (const name of ["Omnesis.exe", "Omnesis.dll", "Omnesis.Desktop.Shared.dll"])
    writeFileSync(join(folder, name), "code");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("the published Windows application", () => {
  test("is accepted when it is a release", () => {
    expect(() => assertShellTree(folder)).not.toThrow();
  });

  test("is refused without one of its parts", () => {
    rmSync(join(folder, "Omnesis.Desktop.Shared.dll"));
    expect(() => assertShellTree(folder)).toThrow("has no Omnesis.Desktop.Shared.dll");
  });

  test.each([
    ["the server", "Omnesis.Desktop.Shared.dll", Buffer.from("..AutomationServer..", "utf8")],
    ["its address", "Omnesis.dll", Buffer.from("OMNESIS_DESKTOP_AUTOMATION", "utf16le")],
  ])("is refused with %s of the journey suite in it", (_, name, code) => {
    writeFileSync(join(folder, name), code);
    expect(() => assertShellTree(folder)).toThrow("automation build");
  });
});
