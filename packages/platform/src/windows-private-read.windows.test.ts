// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { linkSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { execWindowsJob } from "./windows-job-exec.js";
import { windowsPowerShellExecutable } from "./windows-powershell.js";
import {
  createWindowsPrivateFileSync,
  prepareWindowsPrivateStorageDirectorySync,
  readWindowsPrivateInputStream,
  windowsPrivateInputIdentitySync,
} from "./windows-private-file.js";

describe.runIf(process.platform === "win32")("native private input streams", () => {
  let dir: string;
  let path: string;
  const signal = new AbortController().signal;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "private-input-"));
    prepareWindowsPrivateStorageDirectorySync(dir);
    path = join(dir, "artifact");
    createWindowsPrivateFileSync(path, Buffer.alloc(8 * 1024 * 1024, 71));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const reader = (path: string, maxBytes = 16 * 1024 * 1024, abort = signal) =>
    readWindowsPrivateInputStream(path, { maxBytes, signal: abort });

  test("streams a native-private file, retains its identity and bounds every delivered block", async () => {
    const identity = windowsPrivateInputIdentitySync(path);
    let total = 0;
    for await (const chunk of reader(path)) {
      expect(chunk.byteLength).toBeLessThanOrEqual(65536);
      expect(chunk.every((byte) => byte === 71)).toBe(true);
      total += chunk.byteLength;
    }
    expect(total).toBe(8 * 1024 * 1024);
    expect(windowsPrivateInputIdentitySync(path)).toBe(identity);
  });

  test("refuses oversize and hard-linked inputs without streaming private bytes", async () => {
    await expect(reader(path, 10).next()).rejects.toThrow();
    const hard = join(dir, "hard");
    linkSync(path, hard);
    expect(() => windowsPrivateInputIdentitySync(path)).toThrow();
    await expect(reader(path).next()).rejects.toThrow();
    unlinkSync(hard);
    const alias = join(dir, "alias");
    symlinkSync(dir, alias, "junction");
    await expect(reader(join(alias, "artifact")).next()).rejects.toThrow();
    expect(() => windowsPrivateInputIdentitySync(join(alias, "artifact"))).toThrow();
  });

  test.each(["return", "abort"])(
    "%s joins its native reader before allowing replacement",
    async (mode) => {
      const abort = new AbortController();
      const reading = reader(path, 16 * 1024 * 1024, abort.signal);
      expect((await reading.next()).done).toBe(false);
      expect(() => renameSync(path, path + "-moved")).toThrow();
      if (mode === "return") await reading.return();
      else {
        abort.abort();
        await expect(reading.next()).rejects.toThrow();
      }
      // Successful replacement immediately after completion proves the deny-delete handle drained.
      renameSync(path, path + "-moved");
      renameSync(path + "-moved", path);
    },
  );

  test("a private leaf remains readable beneath a broadly writable but pinned parent", async () => {
    await execWindowsJob(
      windowsPowerShellExecutable(),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
$p=$env:OMNESIS_PRIVATE_INPUT_FIXTURE;
$a=[System.IO.Directory]::GetAccessControl($p);
$a.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new([System.Security.Principal.SecurityIdentifier]'S-1-1-0',[System.Security.AccessControl.FileSystemRights]::FullControl,[System.Security.AccessControl.AccessControlType]::Allow));
[System.IO.Directory]::SetAccessControl($p,$a);
`,
      ],
      { env: { ...process.env, OMNESIS_PRIVATE_INPUT_FIXTURE: dir }, timeout: 20_000 },
    );
    expect(windowsPrivateInputIdentitySync(path)).toMatch(/^[a-f0-9]{64}$/u);
    let total = 0;
    for await (const chunk of reader(path)) total += chunk.length;
    expect(total).toBe(8 * 1024 * 1024);
  });

  test("rejects a DACL changed after the first block, and rejects it on subsequent inspection", async () => {
    const reading = reader(path);
    await reading.next();
    await execWindowsJob(
      windowsPowerShellExecutable(),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
$p=$env:OMNESIS_PRIVATE_INPUT_FIXTURE;
$a=[System.IO.File]::GetAccessControl($p);
$a.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new([System.Security.Principal.SecurityIdentifier]'S-1-1-0',[System.Security.AccessControl.FileSystemRights]::Read,[System.Security.AccessControl.AccessControlType]::Allow));
[System.IO.File]::SetAccessControl($p,$a);
`,
      ],
      { env: { ...process.env, OMNESIS_PRIVATE_INPUT_FIXTURE: path }, timeout: 20_000 },
    );
    await expect(
      (async () => {
        for await (const _chunk of reading) {
          /* drain */
        }
      })(),
    ).rejects.toThrow();
    expect(() => windowsPrivateInputIdentitySync(path)).toThrow();
    await expect(reader(path).next()).rejects.toThrow();
  });
});
