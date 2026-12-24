// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { closeSync, openSync, readSync } from "node:fs";
import { assertTreeArchitecture } from "../tree.mjs";

const MACHINES = new Map([
  [62, "x64"],
  [183, "arm64"],
]);

/** The architecture a binary was built for, or null for a file that is not an ELF binary. */
export function elfArchitecture(path) {
  const file = openSync(path, "r");
  const header = Buffer.alloc(20);
  let size;
  try {
    size = readSync(file, header, 0, header.length, 0);
  } finally {
    closeSync(file);
  }
  if (size < 4 || header.readUInt32BE(0) !== 0x7f454c46) return null;
  if (size < header.length) throw new Error(`Truncated binary: ${path}`);
  const machine = header[5] === 2 ? header.readUInt16BE(18) : header.readUInt16LE(18);
  return MACHINES.get(machine) ?? `unsupported-${machine}`;
}

/** Refuses a tree holding a binary for another processor. */
export function assertElfTree(root, architecture) {
  return assertTreeArchitecture(root, architecture, elfArchitecture);
}
