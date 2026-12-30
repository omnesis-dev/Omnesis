// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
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
/** Runs one diskpart script without blocking the event loop; logs when each output line arrived. */
async function diskpartTimed(
  label: string,
  script: string,
  lines: string[],
): Promise<{ status: number | null; stdout: string; ms: number }> {
  writeFileSync(script, lines.join("\r\n"));
  const started = performance.now();
  const child = spawn("diskpart", ["/s", script], { windowsHide: true });
  let stdout = "";
  const marks: string[] = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
    for (const line of chunk
      .split(/\r?\n/)
      .filter((l) => /DiskPart|Virtual|percent|error/i.test(l)))
      marks.push(`${Math.round(performance.now() - started)}ms ${line.trim().slice(0, 60)}`);
  });
  const status = await new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => child.kill(), 120_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
  const ms = Math.round(performance.now() - started);
  console.error(`[vhd-timing] ${label}: ${ms}ms status=${status}\n  ${marks.join("\n  ")}`);
  return { status, stdout, ms };
}

async function driveLifecycle(run: string, variant: "A" | "B" | "C" = "A"): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), "storage-disk-")),
    disk = join(folder, "disk.vhdx"),
    mount = join(folder, "disk.txt");
  const t0 = performance.now();
  const letter = [..."PQRTUVWXY"].find((name) => !existsSync(`${name}:\\`))!;
  const made = await diskpartTimed(`${run} setup`, mount, [
    `create vdisk file="${disk}" maximum=64 type=expandable`,
    `select vdisk file="${disk}"`,
    "attach vdisk",
    "create partition primary",
    "format fs=ntfs quick",
    `assign letter=${letter}`,
  ]);
  const tSetup = performance.now();
  try {
    expect(made.status, made.stdout).toBe(0);
    const top = `${letter}:\\`,
      library = join(top, "library"),
      directory = join(library, "data");
    execFileSync(
      join(process.env.SystemRoot!, "System32", "icacls.exe"),
      [top, "/grant", "*S-1-5-11:(OI)(CI)(M)"],
      { windowsHide: true, timeout: 10_000 },
    );
    prepareWindowsPrivateStorageDirectorySync(library);
    prepareWindowsPrivateStorageDirectorySync(directory);
    expect(inspectWindowsPrivatePathSync(directory, "directory").private).toBe(true);
    mkdirSync(join(top, "shared"));
    expect(() =>
      prepareWindowsPrivateStorageDirectorySync(join(top, "shared", "library")),
    ).toThrow();
  } finally {
    const tBody = performance.now();
    if (variant === "A") {
      await diskpartTimed(`${run} remove letter`, mount, [
        `select volume ${letter}`,
        `remove letter=${letter} dismount`,
      ]);
      await diskpartTimed(`${run} detach`, mount, [
        `select vdisk file="${disk}"`,
        "detach vdisk noerr",
      ]);
    } else if (variant === "B") {
      await diskpartTimed(`${run} detach only`, mount, [
        `select vdisk file="${disk}"`,
        "detach vdisk",
      ]);
    } else {
      const started = performance.now();
      const ps = spawnSync(
        windowsPowerShellExecutable(),
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `Dismount-DiskImage -ImagePath '${disk}' | Out-Null; 'ok'`,
        ],
        { encoding: "utf8", windowsHide: true, timeout: 60_000 },
      );
      console.error(
        `[vhd-timing] ${run} Dismount-DiskImage: ${Math.round(performance.now() - started)}ms status=${ps.status} ${ps.stdout.trim()} ${ps.stderr.trim().slice(0, 300)}`,
      );
    }
    const tDetach = performance.now();
    let attempts = 0;
    const errors = new Map<string, number>();
    const freed = await vi
      .waitFor(
        () => {
          attempts++;
          try {
            rmSync(disk);
          } catch (error) {
            const key = `vhdx ${(error as NodeJS.ErrnoException).code}`;
            errors.set(key, (errors.get(key) ?? 0) + 1);
            throw error;
          }
        },
        { timeout: 120_000, interval: 250 },
      )
      .then(
        () => true,
        () => false,
      );
    try {
      rmSync(folder, { recursive: true });
    } catch (error) {
      errors.set(`folder ${(error as NodeJS.ErrnoException).code}`, 1);
    }
    console.error(
      `[vhd-timing] ${run} variant ${variant} errors: ${[...errors].map(([k, v]) => `${k}x${v}`).join(", ")}`,
    );
    const tEnd = performance.now();
    console.error(
      `[vhd-timing] ${run} summary: setup=${Math.round(tSetup - t0)} body=${Math.round(tBody - tSetup)} ` +
        `release=${Math.round(tDetach - tBody)} free=${Math.round(tEnd - tDetach)} (${attempts} tries, freed=${freed}) ` +
        `total=${Math.round(tEnd - t0)}`,
    );
  }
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
  it(
    "accepts the top folder of a drive that every account may modify, and no folder below it",
    { timeout: 300_000 },
    async () => {
      await driveLifecycle("test B", "B");
    },
  );
  it("MEASUREMENT ONLY: repeats the virtual disk lifecycle", { timeout: 1_500_000 }, async () => {
    for (const variant of ["A", "B", "C", "A", "B", "C"] as const)
      await driveLifecycle(`round ${variant}`, variant);
  });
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
