// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { closeSync, openSync, readSync } from "node:fs";

const MACHINES = new Map([
  [0x14c, "x86"],
  [0x8664, "x64"],
  [0xaa64, "arm64"],
]);
const ILONLY = 0x1;
const REQUIRES_32_BIT = 0x2;

/**
 * The architecture a Windows program or library was built for. Null for any other file, for a .NET
 * assembly without machine code and for a library of translated text, which work on each.
 */
export function peArchitecture(path) {
  const file = openSync(path, "r");
  try {
    const read = (offset, length) => {
      const bytes = Buffer.alloc(length);
      return readSync(file, bytes, 0, length, offset) === length ? bytes : null;
    };
    const dos = read(0, 64);
    if (dos?.toString("latin1", 0, 2) !== "MZ") return null;
    const start = dos.readUInt32LE(60);
    const header = read(start, 24);
    if (header?.toString("latin1", 0, 4) !== "PE\0\0") return null;
    const machine = header.readUInt16LE(4);
    const found = MACHINES.get(machine) ?? `unsupported-${machine}`;
    const optional = read(start + 24, header.readUInt16LE(20));
    if (!optional || optional.length < 20) throw new Error(`Truncated binary: ${path}`);
    // The size of the code and its entry point.
    if (optional.readUInt32LE(4) === 0 && optional.readUInt32LE(16) === 0) return null;
    if (found !== "x86") return found;
    // The .NET header is the fifteenth directory, after the 96 bytes a 32-bit header begins with.
    const directory = 96 + 14 * 8;
    const address = optional.length >= directory + 8 ? optional.readUInt32LE(directory) : 0;
    if (address === 0) return found;
    const sections = start + 24 + optional.length;
    for (let index = 0; index < header.readUInt16LE(6); index++) {
      const section = read(sections + index * 40, 40);
      if (!section) break;
      const offset = address - section.readUInt32LE(12);
      if (offset < 0 || offset >= section.readUInt32LE(16)) continue;
      const flags = read(section.readUInt32LE(20) + offset, 20)?.readUInt32LE(16) ?? 0;
      return (flags & ILONLY) !== 0 && (flags & REQUIRES_32_BIT) === 0 ? null : found;
    }
    return found;
  } finally {
    closeSync(file);
  }
}
