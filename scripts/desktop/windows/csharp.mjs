// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

/** The C# compiler every supported Windows has, on every processor. */
function compiler() {
  const root = process.env.SystemRoot;
  if (!root || !win32.isAbsolute(root)) throw new Error("The Windows directory is unknown");
  return win32.join(root, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
}

/**
 * Compiles one small program for the .NET Framework that is part of Windows. It has no
 * processor of its own, so it runs natively on each. Without a `console` it opens no window.
 */
export function compileCSharp({
  source,
  output,
  main,
  manifest,
  icon,
  console = true,
  references = [],
  run = execFileSync,
}) {
  const scratch = mkdtempSync(join(tmpdir(), "omnesis-csharp-"));
  try {
    const program = join(scratch, "program.cs");
    writeFileSync(program, source);
    const options = [];
    if (manifest !== undefined) {
      const path = join(scratch, "program.manifest");
      writeFileSync(path, manifest);
      options.push(`/win32manifest:${path}`);
    }
    if (icon !== undefined) options.push(`/win32icon:${icon}`);
    if (references.length > 0) options.push(`/reference:${references.join(",")}`);
    run(
      compiler(),
      [
        "/nologo",
        "/utf8output",
        `/target:${console ? "exe" : "winexe"}`,
        "/platform:anycpu",
        "/optimize+",
        "/debug-",
        `/main:${main}`,
        ...options,
        `/out:${output}`,
        program,
      ],
      { stdio: "inherit" },
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
