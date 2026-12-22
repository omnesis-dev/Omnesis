#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PROGRAM = "Omnesis.exe";
const ASSEMBLIES = ["Omnesis.dll", "Omnesis.Desktop.Shared.dll"];

// .NET keeps the names of types as UTF-8 and the text of a program as UTF-16.
const AUTOMATION = [
  Buffer.from("AutomationServer", "utf8"),
  Buffer.from("OMNESIS_DESKTOP_AUTOMATION", "utf16le"),
];

/**
 * Refuses a published Windows application that is incomplete, or that lets another program see and
 * drive it as the build for the journey suite does.
 */
export function assertShellTree(folder) {
  for (const name of [PROGRAM, ...ASSEMBLIES])
    if (!existsSync(join(folder, name))) throw new Error(`The application has no ${name}`);
  for (const name of ASSEMBLIES) {
    const code = readFileSync(join(folder, name));
    if (AUTOMATION.some((mark) => code.includes(mark)))
      throw new Error(`${name} is from an automation build, which must not be released`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (!folder) throw new Error("Usage: shell-tree.mjs <published application>");
  assertShellTree(folder);
}
