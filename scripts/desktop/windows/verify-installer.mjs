#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArguments } from "../arguments.mjs";
import { readRuntimeManifest } from "../packaged-runtime.mjs";
import { smokeWindowsRuntime } from "./prepare-runtime.mjs";
import { SHELL_PROGRAM } from "./publish-shell.mjs";

/**
 * Installs Omnesis for this account, opens it, installs again under the open window, quits and
 * opens it again at once, and removes it. It uses the account's own folders, so it wants a disposable one, with a desktop:
 *
 *   node scripts/desktop/windows/verify-installer.mjs --installer Omnesis-X.Y.Z-windows-x64.exe
 */
const SILENT = ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"];
const UNINSTALL_KEY = String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Omnesis.Desktop_is1`;

/** Only a test of an unreleased build runs this: it reaches no Omnesis service. */
const environment = { ...process.env, OMNESIS_RUNTIME_MODE: "test", OMNESIS_TELEMETRY: "off" };

/** What Win32_Process lists below `folder`, whose text PowerShell gives as one object or a list. */
export function processesBelow(folder, listing) {
  const all = listing.trim() === "" ? [] : [JSON.parse(listing)].flat();
  const start = `${folder}\\`.toLowerCase();
  return all
    .filter(({ ExecutablePath }) => ExecutablePath?.toLowerCase().startsWith(start))
    .map(({ ProcessId, ExecutablePath, CommandLine }) => ({
      id: ProcessId,
      program: ExecutablePath.slice(start.length),
      command: CommandLine ?? "",
    }));
}

const powershell = (command) =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
    encoding: "utf8",
    env: environment,
    maxBuffer: 64 * 1024 * 1024,
  });

const runningIn = (folder) =>
  processesBelow(
    folder,
    powershell(
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress",
    ),
  );

/** What a program that this process starts inherits. */
const workingFolderOf = (id) =>
  execFileSync(
    "powershell.exe",
    [
      ...["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"],
      ...["-File", join(import.meta.dirname, "working-folder.ps1"), "-Id", String(id)],
    ],
    { encoding: "utf8" },
  ).trim();

const windowOf = (id) => powershell(`(Get-Process -Id ${id}).MainWindowTitle`).trim();

function registered() {
  try {
    execFileSync("reg.exe", ["query", UNINSTALL_KEY], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function until(what, ready) {
  for (const end = Date.now() + 180_000; Date.now() < end; await wait(1000)) {
    const found = ready();
    if (found) return found;
  }
  throw new Error(`Waited three minutes for ${what}`);
}

/** The process of the open window, once its interface code runs and the window has a title. */
const openedWindow = (folder) =>
  until("the window and its interface code", () => {
    const processes = runningIn(folder);
    const shell = processes.find(({ program }) => program === SHELL_PROGRAM);
    const ui = processes.some(({ program, command }) => {
      return program === String.raw`runtime\node.exe` && command.includes("desktop ui");
    });
    return shell && ui && windowOf(shell.id) !== "" ? shell.id : undefined;
  });

function expectGone(places) {
  const left = places.filter((path) => existsSync(path));
  if (left.length > 0) throw new Error(`Removing Omnesis left:\n${left.join("\n")}`);
}

/**
 * Quits the application, opens it again and gives the exit code of quitting. The new start comes
 * `pause` milliseconds after the window went, or `latest` after quitting was asked for: a program
 * needs a moment to ask, and one that asks at the same time can come first.
 */
const quitAndOpen = (program, id, { pause, latest }) =>
  powershell(
    [
      `$running = Get-Process -Id ${id}`,
      `$quit = Start-Process -FilePath '${program}' -ArgumentList '--quit' -PassThru`,
      "$null = $quit.Handle",
      "$asked = [Diagnostics.Stopwatch]::StartNew()",
      `while (-not $running.HasExited -and $asked.ElapsedMilliseconds -lt ${latest}) { $running.Refresh(); if ($running.MainWindowHandle -eq 0) { break }; Start-Sleep -Milliseconds 5 }`,
      `Start-Sleep -Milliseconds ${pause}`,
      "$ends = if ($running.HasExited) { 'after its end' } else { 'while it ended' }",
      `Start-Process -FilePath '${program}'`,
      "$quit.WaitForExit()",
      'Write-Output "$($quit.ExitCode) $ends"',
    ].join("; "),
  ).trim();

/** An owner who opens the application right after quitting it finds it open, however far its end had come. */
async function reopenAtOnce(folder) {
  const rounds = [0, 50, 100, 150, 200, 300, 2000].map((pause) => ({ pause, latest: 30_000 }));
  // Sooner than a busy application may have started to end.
  rounds.unshift({ pause: 0, latest: 500 });
  for (const round of rounds) {
    const running = await openedWindow(folder);
    const [code, ...when] = quitAndOpen(join(folder, SHELL_PROGRAM), running, round).split(" ");
    if (code !== "10") throw new Error(`Quitting the open application ended with ${code}`);
    if ((await openedWindow(folder)) === running) throw new Error("The application did not quit");
    process.stdout.write(`Opened again ${round.pause} ms later, ${when.join(" ")}\n`);
  }
}

export async function verifyInstaller(installer) {
  const { LOCALAPPDATA: local, APPDATA: roaming } = process.env;
  const folder = join(local, "Programs", "Omnesis");
  const shortcut = join(roaming, "Microsoft/Windows/Start Menu/Programs/Omnesis.lnk");
  const library = join(local, "Omnesis Desktop");
  if (registered() || existsSync(folder) || existsSync(library))
    throw new Error("This account already has Omnesis or a library of it");
  const run = (program, args, cwd) =>
    execFileSync(program, args, { cwd, env: environment, stdio: "inherit", timeout: 15 * 60_000 });
  const install = (cwd) => run(installer, [...SILENT, `/LOG=${installer}.log`], cwd);

  install();
  if (!registered() || !existsSync(shortcut))
    throw new Error("Windows does not list the application it installed");
  const manifest = await readRuntimeManifest(join(folder, "runtime"), "windows");
  await smokeWindowsRuntime(join(folder, "runtime"), manifest.productVersion);
  if (runningIn(folder).length > 0)
    throw new Error("A silent installation opened the application, or left a program running");

  // The shortcut starts the application in its own folder.
  const start = (args) => {
    const child = spawn(join(folder, SHELL_PROGRAM), args, {
      cwd: folder,
      env: environment,
      stdio: "ignore",
    });
    child.unref();
    return child;
  };
  start([]);
  const before = await openedWindow(folder);
  // As when the application opens the installer of an update: Windows moves no folder that a
  // running program, such as this installer, works in.
  install(workingFolderOf(before));
  const after = await openedWindow(folder);
  if (after === before) throw new Error("The update did not replace the running application");
  expectGone([`${folder}.previous`]);
  await readRuntimeManifest(join(folder, "runtime"), "windows");
  await reopenAtOnce(folder);

  // Whatever the library is, removing the application leaves it.
  const kept = join(library, "kept.txt");
  mkdirSync(library, { recursive: true });
  writeFileSync(kept, "invented\n");
  run(join(folder, "unins000.exe"), SILENT);
  await until("the uninstaller to finish", () => !existsSync(folder) && !registered());
  expectGone([shortcut, `${folder}.previous`]);
  if (!existsSync(kept)) throw new Error("Removing the application removed files of the library");
  rmSync(library, { recursive: true });
  return manifest;
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["installer"],
    required: ["installer"],
  });
  const { productVersion, package: architecture } = await verifyInstaller(
    resolve(args.get("installer")),
  );
  process.stdout.write(
    `Installed, updated and removed Omnesis ${productVersion} (${architecture})\n`,
  );
}
