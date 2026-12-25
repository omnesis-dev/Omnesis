// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { windowsPowerShellExecutable } from "./windows-powershell.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));

/** Everything runs in a copy of Node that has the worker beside it, as an installer leaves it. */
describe.skipIf(process.platform !== "win32")("a worker installed beside Node", () => {
  let folder: string;
  let node: string;
  const run = (code: string) =>
    JSON.parse(
      execFileSync(
        node,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "--eval",
          `import * as platform from ${JSON.stringify(new URL("./index.ts", import.meta.url).href)};
           import { join } from "node:path"; import { existsSync } from "node:fs";
           const folder = ${JSON.stringify(folder)};
           console.log(JSON.stringify(await (async () => {${code}})()));`,
        ],
        // No cache of compiled workers exists here, and none may appear.
        {
          cwd: root,
          encoding: "utf8",
          env: { ...process.env, LOCALAPPDATA: join(folder, "local") },
        },
      ),
    ) as Record<string, unknown>;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "omnesis-packaged-worker-"));
    node = join(folder, "node.exe");
    copyFileSync(process.execPath, node);
    execFileSync(
      process.execPath,
      ["--import", "tsx", "scripts/desktop/windows/build-worker.mjs", "--out", folder],
      { cwd: root, stdio: "inherit" },
    );
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it("keeps private files private without compiling a worker", () => {
    const result = run(`
      const path = join(folder, "private.txt");
      platform.createWindowsPrivateFileSync(path, Buffer.from("invented"));
      return {
        text: platform.readWindowsPrivateFileSync(path).toString(),
        state: platform.inspectWindowsPrivatePathSync(path, "file"),
        compiled: existsSync(join(folder, "local")),
      };`);
    expect(result).toMatchObject({ text: "invented", state: { private: true }, compiled: false });
  });

  it("refuses a file that other accounts may read", () => {
    const result = run(`
      const { execFileSync } = await import("node:child_process");
      const path = join(folder, "shared.txt");
      platform.createWindowsPrivateFileSync(path, Buffer.from("invented"));
      execFileSync("icacls", [path, "/grant", "*S-1-1-0:R"], { stdio: "ignore" });
      try { platform.readWindowsPrivateFileSync(path); return { code: "read" }; }
      catch (error) { return { code: error.code }; }`);
    expect(result).toEqual({ code: "EPRIVATE" });
  });

  it("runs a program in a job", () => {
    const result = run(`
      const job = await platform.runWindowsJob(process.execPath, ["-p", "6*7"], { timeoutMs: 30000 });
      return { exitCode: job.exitCode, output: Buffer.from(job.stdout).toString().trim() };`);
    expect(result).toEqual({ exitCode: 0, output: "42" });
  });

  it("names a process by the same creation time as PowerShell", () => {
    const expected = execFileSync(
      windowsPowerShellExecutable(),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `[Diagnostics.Process]::GetProcessById(${process.pid}).StartTime.ToUniversalTime().Ticks`,
      ],
      { encoding: "utf8" },
    ).trim();
    const result = run(`return {
      known: platform.windowsProcessStart(${process.pid}),
      unknown: platform.windowsProcessStart(4294967292),
    };`);
    expect(result).toEqual({ known: expected, unknown: null });
    expect(existsSync(join(folder, "local"))).toBe(false);
  });
});
