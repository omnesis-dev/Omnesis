// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  readWindowsDirectoryFlags,
  windowsDirectoryFlagsResult,
} from "./windows-directory-flags.js";

const answer = (value: unknown) => Buffer.from(JSON.stringify(value));

it("reads one entry per folder and keeps an unlisted one apart", () => {
  expect(
    windowsDirectoryFlagsResult(
      answer([{ hidden: ["secret.txt"], onlineOnly: ["plan.pdf"] }, { error: 5 }]),
      2,
    ),
  ).toEqual([{ hidden: new Set(["secret.txt"]), onlineOnly: new Set(["plan.pdf"]) }, null]);
});

it.each([[null], [[]], [[{}]], [[null]], [[{ hidden: [1], onlineOnly: [] }]]])(
  "refuses an incomplete description %#",
  (value) => {
    expect(() => windowsDirectoryFlagsResult(answer(value), 1)).toThrow("unknown way");
  },
);

it("asks nothing of the system for no folders", async () => {
  await expect(readWindowsDirectoryFlags([])).resolves.toEqual(new Map());
});

it.runIf(process.platform === "win32")("sees hidden entries and a missing folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "directory-flags-"));
  try {
    mkdirSync(join(root, "kept"));
    writeFileSync(join(root, "open.txt"), "Invented visible note");
    writeFileSync(join(root, "été.txt"), "Invented hidden note");
    execFileSync("attrib.exe", ["+H", join(root, "été.txt")]);
    const missing = join(root, "missing");
    const flags = await readWindowsDirectoryFlags([root, missing]);
    expect(flags.get(root)).toEqual({ hidden: new Set(["été.txt"]), onlineOnly: new Set() });
    expect(flags.get(missing)).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
