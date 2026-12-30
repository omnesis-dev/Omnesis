// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  inspectWindowsPrivatePathSync,
  prepareWindowsPrivateStorageDirectorySync,
  secureWindowsPrivatePathSync,
} from "./windows-private-file.js";
import { execWindowsJob } from "./windows-job-exec.js";
import { windowsPowerShellExecutable } from "./windows-powershell.js";
let root: string;
async function descriptor(path: string, nonInheriting = false): Promise<string> {
  const result = await execWindowsJob(
    windowsPowerShellExecutable(),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
$ErrorActionPreference='Stop';$PSModuleAutoLoadingPreference='None';$path=$env:OMNESIS_STORAGE_FIXTURE;
if($env:OMNESIS_STORAGE_NO_INHERIT -eq '1') {
 $acl=[Security.AccessControl.DirectorySecurity]::new();$user=[Security.Principal.WindowsIdentity]::GetCurrent().User;
 $acl.SetOwner($user);$acl.SetAccessRuleProtection($true,$false);
 foreach($sid in @($user.Value,'S-1-5-18','S-1-5-32-544')) {$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]$sid,[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow));}
 [IO.Directory]::SetAccessControl($path,$acl);
}
$sections=[Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Group;
[Console]::Out.Write([IO.Directory]::GetAccessControl($path,$sections).GetSecurityDescriptorSddlForm($sections));
`,
    ],
    {
      env: {
        ...process.env,
        OMNESIS_STORAGE_FIXTURE: path,
        OMNESIS_STORAGE_NO_INHERIT: nonInheriting ? "1" : "0",
      },
      timeout: 20_000,
    },
  );
  return result.stdout.trim();
}
/** Upper bounds for the virtual disk steps, each several times what it took on hosted Windows. */
const SETUP_LIMIT_MS = 30_000,
  DETACH_LIMIT_MS = 15_000,
  RELEASE_LIMIT_MS = 10_000;
/**
 * Runs one program without blocking the event loop, so the test's own timers keep running. Says
 * what went wrong, naming the step, or returns undefined when it ended with status 0.
 */
async function runStep(
  step: string,
  command: string,
  args: readonly string[],
  limitMs: number,
): Promise<string | undefined> {
  const child = spawn(command, args, { windowsHide: true });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, limitMs);
  const status = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  }).finally(() => clearTimeout(timer));
  if (timedOut) return `"${step}" did not finish within ${limitMs} ms: ${output}`;
  return status === 0 ? undefined : `"${step}" ended with ${status}: ${output}`;
}
describe.runIf(process.platform === "win32")("private Windows storage directories", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "private-storage-"));
    secureWindowsPrivatePathSync(root, "directory");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  it("creates only a new private suffix and protects ordinary future file creation before bytes", () => {
    const directory = join(root, "new", "state");
    prepareWindowsPrivateStorageDirectorySync(directory);
    expect(inspectWindowsPrivatePathSync(directory, "directory").private).toBe(true);
    expect(readdirSync(directory)).toEqual([]);
    const file = join(directory, "ordinary.db"),
      fd = openSync(file, "wx", 0o666);
    try {
      expect(inspectWindowsPrivatePathSync(file, "file").private).toBe(true);
      writeSync(fd, "invented private bytes");
    } finally {
      closeSync(fd);
    }
    expect(readdirSync(directory)).toEqual(["ordinary.db"]);
  });
  it("refuses a private but non-inheriting existing directory without rewriting its DACL or leaving a probe", async () => {
    const directory = join(root, "existing");
    mkdirSync(directory);
    const before = await descriptor(directory, true);
    expect(inspectWindowsPrivatePathSync(directory, "directory").private).toBe(true);
    expect(() => prepareWindowsPrivateStorageDirectorySync(directory)).toThrow();
    expect(await descriptor(directory)).toBe(before);
    expect(readdirSync(directory)).toEqual([]);
  });
  it("rejects a foreign-writable higher ancestor even when immediate private parents are safe", async () => {
    const shared = join(root, "shared"),
      bridge = join(shared, "bridge"),
      directory = join(bridge, "state");
    prepareWindowsPrivateStorageDirectorySync(directory);
    const before = await descriptor(directory);
    execFileSync(
      join(process.env.SystemRoot!, "System32", "icacls.exe"),
      [shared, "/grant", "*S-1-1-0:(M)"],
      { windowsHide: true, timeout: 10_000 },
    );
    expect(inspectWindowsPrivatePathSync(directory, "directory").private).toBe(true);
    expect(() => prepareWindowsPrivateStorageDirectorySync(directory)).toThrow();
    expect(await descriptor(directory)).toBe(before);
    expect(readdirSync(directory)).toEqual([]);
  });
  it("names a disk step that does not finish instead of waiting for the test to time out", async () => {
    // The program would sleep for longer than the test may take: only the step's limit ends it.
    const outcome = await runStep(
      "wait forever",
      windowsPowerShellExecutable(),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 120"],
      1_000,
    );
    expect(outcome).toMatch(/^"wait forever" did not finish within 1000 ms/);
  });
  // Making, formatting, mounting and detaching the disk took 4–7 s in all on hosted Windows. The
  // budget is the sum of the step limits, so a slow step fails naming itself before the test times out.
  it(
    "accepts the top folder of a drive that every account may modify, and no folder below it",
    { timeout: SETUP_LIMIT_MS + DETACH_LIMIT_MS + RELEASE_LIMIT_MS + 10_000, repeats: 23 },
    async () => {
      const t0 = performance.now();
      // Apart from the other files: the disk is a file of its own folder. Its long path, because
      // Windows knows an attached disk by that path: selected through an 8.3 short name, such as the
      // hosted runner's `RUNNER~1` temporary folder, the same file reads as already detached.
      const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "storage-disk-"))),
        disk = join(folder, "disk.vhdx"),
        script = join(folder, "disk.txt");
      const letter = [..."PQRTUVWXY"].find((name) => !existsSync(`${name}:\\`))!;
      const diskpart = (step: string, limitMs: number, ...lines: string[]) => {
        writeFileSync(script, lines.join("\r\n"));
        const started = performance.now();
        return runStep(step, "diskpart", ["/s", script], limitMs).then((outcome) => {
          console.error(
            `[vhd-timing] ${step}: ${Math.round(performance.now() - started)}ms ${outcome ?? "ok"}`,
          );
          return outcome;
        });
      };
      const attached = await diskpart(
        "make and mount the disk",
        SETUP_LIMIT_MS,
        `create vdisk file="${disk}" maximum=64 type=expandable`,
        `select vdisk file="${disk}"`,
        "attach vdisk",
        "create partition primary",
        "format fs=ntfs quick",
        `assign letter=${letter}`,
      );
      let failure: unknown;
      try {
        expect(attached).toBeUndefined();
        const top = `${letter}:\\`,
          library = join(top, "library"),
          directory = join(library, "data");
        // Windows 11 lets every account modify a new drive; Windows Server does not.
        execFileSync(
          join(process.env.SystemRoot!, "System32", "icacls.exe"),
          [top, "/grant", "*S-1-5-11:(OI)(CI)(M)"],
          { windowsHide: true, timeout: 10_000 },
        );
        // Only a folder inside the library counts as private: anyone may add to the top of the drive.
        prepareWindowsPrivateStorageDirectorySync(library);
        prepareWindowsPrivateStorageDirectorySync(directory);
        expect(inspectWindowsPrivatePathSync(directory, "directory").private).toBe(true);
        mkdirSync(join(top, "shared"));
        expect(() =>
          prepareWindowsPrivateStorageDirectorySync(join(top, "shared", "library")),
        ).toThrow();
      } catch (error) {
        failure = error;
      }
      // Detaching takes the volume and its letter with it. A disk left attached would hold its file
      // and a drive letter until the machine restarts, so a refused detach fails the test.
      const detached = await diskpart(
        "detach the disk",
        DETACH_LIMIT_MS,
        `select vdisk file="${disk}"`,
        "detach vdisk",
      );
      if (failure !== undefined) throw failure;
      expect(detached).toBeUndefined();
      // Windows may still be looking at the volume it just lost; the file is free once it lets go.
      const t1 = performance.now();
      let tries = 0;
      await vi.waitFor(
        () => {
          tries++;
          rmSync(folder, { recursive: true });
        },
        { timeout: RELEASE_LIMIT_MS, interval: 250 },
      );
      console.error(
        `[vhd-timing] free: ${Math.round(performance.now() - t1)}ms (${tries} tries); total ${Math.round(performance.now() - t0)}ms`,
      );
    },
  );
  it("never creates a missing suffix through an intermediate junction", () => {
    const external = join(root, "external"),
      alias = join(root, "alias");
    mkdirSync(external);
    symlinkSync(external, alias, "junction");
    expect(() =>
      prepareWindowsPrivateStorageDirectorySync(join(alias, "must-not-create")),
    ).toThrow();
    expect(readdirSync(external)).toEqual([]);
  });
});
