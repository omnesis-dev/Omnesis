// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { windowsDesktop } from "../../../packages/cli/src/desktop/platform/windows.js";
import { readRuntimeManifest, writeRuntimeManifest } from "../packaged-runtime.mjs";
import { INNO_SETUP, acquireInnoSetup } from "./inno-setup.mjs";
import { buildDesktopInstaller } from "./package.mjs";
import { peArchitecture } from "./pe.mjs";
import { publishArguments } from "./publish-shell.mjs";
import { processesBelow } from "./verify-installer.mjs";

const VERSION = "1.2.3";
const MACHINES = { x86: 0x14c, x64: 0x8664, arm64: 0xaa64 };
let folder;
beforeEach(() => (folder = mkdtempSync(join(tmpdir(), "omnesis-windows-package-"))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** The headers of a program. `clr` gives it a .NET header with those flags. */
function binary(architecture, { clr, code = true } = {}) {
  const bytes = Buffer.alloc(1024);
  bytes.write("MZ", 0, "latin1");
  bytes.writeUInt32LE(64, 60);
  bytes.write("PE\0\0", 64, "latin1");
  bytes.writeUInt16LE(MACHINES[architecture], 68);
  bytes.writeUInt16LE(1, 70);
  bytes.writeUInt16LE(224, 84);
  if (code) bytes.writeUInt32LE(512, 88 + 4);
  if (clr !== undefined) {
    const optional = 88;
    bytes.writeUInt32LE(0x2000, optional + 96 + 14 * 8);
    const section = optional + 224;
    bytes.writeUInt32LE(0x2000, section + 12);
    bytes.writeUInt32LE(512, section + 16);
    bytes.writeUInt32LE(512, section + 20);
    bytes.writeUInt32LE(clr, 512 + 16);
  }
  return bytes;
}

function write(root, path, content) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  return target;
}

describe("the architecture of a Windows binary", () => {
  test.each(["x86", "x64", "arm64"])("reads %s", (architecture) => {
    expect(peArchitecture(write(folder, "a.exe", binary(architecture)))).toBe(architecture);
  });

  test("a .NET assembly without machine code runs on each, unless it asks for 32 bits", () => {
    expect(peArchitecture(write(folder, "any.dll", binary("x86", { clr: 0x1 })))).toBeNull();
    expect(peArchitecture(write(folder, "32.dll", binary("x86", { clr: 0x3 })))).toBe("x86");
    expect(peArchitecture(write(folder, "native.dll", binary("x86", { clr: 0x0 })))).toBe("x86");
  });

  test("a library that holds only translated text serves every program", () => {
    expect(peArchitecture(write(folder, "a.mui", binary("x86", { code: false })))).toBeNull();
  });

  test("other files have none", () => {
    expect(peArchitecture(write(folder, "short", "MZ"))).toBeNull();
    expect(peArchitecture(write(folder, "text", "invented ".repeat(20)))).toBeNull();
  });
});

describe("the installer compiler", () => {
  const response = (bytes) => async () => ({ ok: true, arrayBuffer: async () => bytes });

  test("a download that differs from the pinned one is never started", async () => {
    const run = vi.fn();
    await expect(
      acquireInnoSetup(folder, { fetchFile: response(Buffer.from("invented")), run }),
    ).rejects.toThrow("pinned checksum");
    expect(run).not.toHaveBeenCalled();
    expect(readdirSync(folder)).toEqual([]);
  });

  test("a host that is briefly unavailable is asked again", async () => {
    const wait = vi.fn(async () => {});
    const run = vi.fn();
    const fetchFile = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 502 })
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockImplementationOnce(response(Buffer.from("invented")));
    await expect(acquireInnoSetup(folder, { fetchFile, run, wait })).rejects.toThrow(
      "pinned checksum",
    );
    expect(fetchFile).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
    expect(run).not.toHaveBeenCalled();
  });

  test("a host that stays unavailable fails with its answer", async () => {
    const wait = vi.fn(async () => {});
    const fetchFile = vi.fn(async () => ({ ok: false, status: 503 }));
    await expect(acquireInnoSetup(folder, { fetchFile, wait })).rejects.toThrow("failed: 503");
    expect(fetchFile).toHaveBeenCalledTimes(3);
  });

  test("a file that is not there is not asked for again", async () => {
    const wait = vi.fn();
    const fetchFile = vi.fn(async () => ({ ok: false, status: 404 }));
    await expect(acquireInnoSetup(folder, { fetchFile, wait })).rejects.toThrow("failed: 404");
    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  test("one already unpacked is used without a download", async () => {
    const compiler = write(folder, `inno-setup-${INNO_SETUP.version}/ISCC.exe`, "");
    const fetchFile = vi.fn();
    expect(await acquireInnoSetup(folder, { fetchFile })).toBe(compiler);
    expect(fetchFile).not.toHaveBeenCalled();
  });
});

describe("the installer", () => {
  async function inputs(architecture) {
    const runtime = join(folder, "runtime");
    write(runtime, "node.exe", binary("x64"));
    for (const name of ["omnesis.exe", "omnesis-background.exe"])
      write(runtime, name, binary("x86", { clr: 0x1 }));
    write(
      runtime,
      "desktop-update.json",
      JSON.stringify({ productVersion: VERSION, architecture: "x64" }),
    );
    await writeRuntimeManifest(runtime, {
      platform: "windows",
      architecture: "x64",
      productVersion: VERSION,
    });
    const shell = join(folder, "shell");
    write(shell, "Omnesis.exe", binary(architecture));
    for (const name of ["Omnesis.dll", "Omnesis.Desktop.Shared.dll"])
      write(shell, name, binary(architecture));
    write(shell, "Microsoft.Windows.Workloads.Resources_ec.dll", binary("arm64"));
    return { runtime, shell, architecture, output: join(folder, "out"), cache: folder };
  }

  /** Stands in for the compiler: keeps what it was given, and writes the file it was asked for. */
  function compiler() {
    const calls = [];
    const run = (program, args) => {
      const defined = Object.fromEntries(
        args.filter((arg) => arg.startsWith("/D")).map((arg) => arg.slice(2).split(/=(.*)/su)),
      );
      calls.push({ program, defined });
      cpSync(defined.Source, join(folder, "compiled"), { recursive: true });
      const output = args.find((arg) => arg.startsWith("/O")).slice(2);
      writeFileSync(join(output, `${defined.OutputName}.exe`), "invented installer");
    };
    return { calls, run, acquire: async () => "ISCC.exe" };
  }

  test.each(["arm64", "x64"])(
    "for %s has the name the updater downloads, and its runtime looks for that one",
    async (architecture) => {
      const { calls, ...tools } = compiler();
      const built = await buildDesktopInstaller({ ...(await inputs(architecture)), ...tools });
      expect(built.name).toBe(windowsDesktop.releaseArtifact(VERSION, architecture));
      expect(built.sha256).toBe(createHash("sha256").update("invented installer").digest("hex"));
      expect(calls[0].defined).toMatchObject({
        Version: VERSION,
        Architecture: architecture,
        Compression: "lzma2/max",
      });
      const installed = join(folder, "compiled");
      expect(existsSync(join(installed, "Omnesis.exe"))).toBe(true);
      const update = JSON.parse(
        readFileSync(join(installed, "runtime/desktop-update.json"), "utf8"),
      );
      expect(update).toEqual({ productVersion: VERSION, architecture });
      const manifest = await readRuntimeManifest(join(installed, "runtime"), "windows");
      expect(manifest).toMatchObject({ architecture: "x64", package: architecture });
      expect(readdirSync(join(folder, "out"))).toEqual([basename(built.path)]);
    },
  );

  test("refuses an application for another processor, and an output that exists", async () => {
    const tools = compiler();
    const given = { ...(await inputs("arm64")), run: tools.run, acquire: tools.acquire };
    await expect(buildDesktopInstaller({ ...given, architecture: "x64" })).rejects.toThrow();
    await buildDesktopInstaller(given);
    await expect(buildDesktopInstaller(given)).rejects.toThrow("must not already exist");
    expect(tools.calls).toHaveLength(1);
  });

  test("refuses an application the journey suite can drive", async () => {
    const { calls, ...tools } = compiler();
    const given = await inputs("x64");
    write(given.shell, "Omnesis.Desktop.Shared.dll", "AutomationServer");
    await expect(buildDesktopInstaller({ ...given, ...tools })).rejects.toThrow("automation");
    expect(calls).toEqual([]);
  });

  test("refuses a runtime that changed after it was built", async () => {
    const { run, acquire } = compiler();
    const given = await inputs("x64");
    write(given.runtime, "added.js", "");
    await expect(buildDesktopInstaller({ ...given, run, acquire })).rejects.toThrow("changed");
  });
});

test("the application is published with its own .NET for one processor", () => {
  const given = { version: VERSION, output: "out" };
  expect(publishArguments({ ...given, architecture: "arm64" })).toEqual(
    expect.arrayContaining([
      "--self-contained",
      "-p:RuntimeIdentifier=win-arm64",
      "-p:Platform=ARM64",
    ]),
  );
  expect(() => publishArguments({ ...given, architecture: "toString" })).toThrow("architecture");
  expect(() => publishArguments({ ...given, version: "1.2", architecture: "x64" })).toThrow();
});

test("the verifier finds the programs of the installed folder and of no other", () => {
  const row = (ProcessId, ExecutablePath) => ({ ProcessId, ExecutablePath, CommandLine: null });
  const place = String.raw`C:\Invented\Omnesis`;
  const listing = JSON.stringify([
    row(4, null),
    row(8, String.raw`c:\invented\omnesis\runtime\node.exe`),
    row(12, String.raw`C:\Invented\Omnesis.previous\Omnesis.exe`),
  ]);
  expect(processesBelow(place, listing)).toEqual([
    { id: 8, program: String.raw`runtime\node.exe`, command: "" },
  ]);
  expect(processesBelow(place, JSON.stringify(row(9, `${place}\\Omnesis.exe`)))).toHaveLength(1);
  expect(processesBelow(place, "")).toEqual([]);
});
