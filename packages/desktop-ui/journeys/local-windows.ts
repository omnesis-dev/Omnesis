// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Plays the journeys on the Windows desktop this runs in, with the application built for automation
 * from this checkout:
 *   node --import tsx local-windows.ts <output folder> [journey…]
 * The `library` journeys use the library that OMNESIS_GATEWAY_URL, OMNESIS_TOKEN and
 * NODE_EXTRA_CA_CERTS name (scripts/dev-instance.sh info prints them) and are skipped without one.
 * With OMNESIS_PICTURES, the folder scripts/picture-gateway.sh started a library in, and that library
 * named by the same three (<folder>/env exports them), the `pictures` journeys are played instead.
 * The `account` journeys are skipped unless OMNESIS_JOURNEYS_ROLES is 1.
 */
import { spawn, spawnSync, type SpawnOptions } from "node:child_process";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const AUTOMATION = "127.0.0.1:17899";
const PRODUCTION = [
  "omnesis.app",
  "relay.omnesis.app",
  "dns.omnesis.app",
  "telemetry.omnesis.app",
  "omnesis.dev",
];

const script = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL("../../../", import.meta.url));
/** The application as built for this checkout. An x64 Node.js cannot tell that its computer is ARM64. */
const application = ["win-arm64", "win-x64"]
  .map((runtime) =>
    join(
      root,
      "desktop/src/Omnesis.Desktop.WinUI/bin/automation/Debug/net10.0-windows10.0.26100.0",
      runtime,
      "Omnesis.exe",
    ),
  )
  .find((path) => existsSync(path));
const tsx = import.meta.resolve("tsx");

/** The command that runs this file again with other arguments. */
const itself = (...rest: string[]): string[] => [
  process.execPath,
  "--import",
  tsx,
  script,
  ...rest,
];

async function run(argv: string[], options: SpawnOptions): Promise<number> {
  const [code] = (await once(spawn(argv[0]!, argv.slice(1), options), "exit")) as [number | null];
  return code ?? 1;
}

/**
 * Runs the interface, whose error stream goes to the application as before and also to
 * `interface.log`, so that what it noted reaches the journey's folder whatever the application does
 * with it.
 */
async function runKeepingErrors(state: string, argv: string[], options: SpawnOptions) {
  const child = spawn(argv[0]!, argv.slice(1), {
    ...options,
    stdio: ["inherit", "inherit", "pipe"],
  });
  const kept = join(state, "interface.log");
  child.stderr!.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
    appendFileSync(kept, chunk);
  });
  const [code] = (await once(child, "close")) as [number | null];
  return code ?? 1;
}

/** Whether to offer the `account` journeys, which need a hosted runner. */
const roles = process.env.OMNESIS_JOURNEYS_ROLES === "1";

const hosts = join(process.env.SystemRoot ?? "C:\\Windows", "System32/drivers/etc/hosts");
const MARK = "# Omnesis journeys";

/** Whether this computer is thrown away after the run, so its hosts file may be changed. */
const disposable =
  process.env.OMNESIS_JOURNEYS_DISPOSABLE === "1" ||
  (process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted");

/**
 * Keeps Omnesis's own names on this computer while a journey runs a new library. A managed library
 * drops inherited settings, so it cannot be pointed at another relay, and Windows has no network for
 * one program alone. Meanwhile a check of DNS questions cannot see that such a name was asked for.
 */
async function keepNamesHere(): Promise<void> {
  if (!disposable)
    throw new Error(
      "A journey on a new computer changes this computer's hosts file. Set OMNESIS_JOURNEYS_DISPOSABLE=1 only where the computer is thrown away afterwards.",
    );
  releaseNames();
  appendFileSync(hosts, PRODUCTION.map((name) => `\r\n127.0.0.1 ${name} ${MARK}`).join(""));
  spawnSync("ipconfig.exe", ["/flushdns"]);
  for (const name of PRODUCTION) {
    const found = await lookup(name, { all: true });
    if (found.length === 0 || found.some(({ address }) => address !== "127.0.0.1"))
      throw new Error(`${name} does not stay on this computer.`);
  }
}

function releaseNames(): void {
  const lines = readFileSync(hosts, "utf8").split("\r\n");
  const kept = lines.filter((line) => !line.endsWith(MARK));
  if (kept.length === lines.length) return;
  writeFileSync(hosts, kept.join("\r\n"));
  spawnSync("ipconfig.exe", ["/flushdns"]);
}

/** Ends what a new library of this checkout left in the background, and keeps it from starting at the next sign-in. */
function endLibrary(): void {
  const ended = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference = 'Stop'
      function Find-Library {
        @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object {
          $line = "$($_.CommandLine)".Replace('/', '\\')
          $line.Contains($env:OMNESIS_JOURNEYS_CLI) -and $line -match ' desktop '
        })
      }
      for ($turn = 0; $turn -lt 40; $turn++) {
        $left = Find-Library
        if ($left.Count -eq 0) { break }
        $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Milliseconds 250
      }
      if ($left.Count) { exit 1 }
      $run = Get-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue
      if ($run) {
        foreach ($name in $run.GetValueNames()) {
          if ("$($run.GetValue($name))".Contains($env:OMNESIS_JOURNEYS_CLI)) { Remove-ItemProperty $run.PSPath $name }
        }
      }`,
    ],
    {
      stdio: "inherit",
      env: { ...process.env, OMNESIS_JOURNEYS_CLI: join(root, "packages\\cli\\src\\index.ts") },
    },
  );
  if (ended.status !== 0) throw new Error("The new library did not end.");
}

/** Starts the application again as an entry of its taskbar menu does, which the running one takes over. */
async function shortcut(name: string): Promise<number> {
  const argument = { "new-conversation": "--new-conversation", tell: "--tell", find: "--find" }[
    name
  ];
  if (!application || !argument) throw new Error(`The application has no shortcut named ${name}.`);
  return run([application, argument], { stdio: "inherit" });
}

async function start(state: string, kind: string): Promise<void> {
  if (!application) throw new Error("Build the application for automation first (README.md).");
  if (kind === "fresh") await keepNamesHere();
  // An application that starts again finds what the last one left.
  const home = mkdtempSync(join(state, "home-"));
  const log = openSync(join(state, "application.log"), "w");
  writeFileSync(join(state, "interface.log"), "");
  const child = spawn(application, [], {
    detached: true,
    stdio: ["ignore", log, log],
    env: {
      ...process.env,
      OMNESIS_DESKTOP_AUTOMATION: AUTOMATION,
      OMNESIS_DESKTOP_UI: JSON.stringify(itself("interface", home, kind)),
    },
  });
  await once(child, "spawn");
  writeFileSync(join(state, "pid"), String(child.pid));
  child.unref();
}

/** The interface's process, with every folder of a new computer when the journey starts on one. */
function runInterface(home: string, kind: string): Promise<number> {
  const state = dirname(home);
  const env = { ...process.env };
  const pages = {
    library: "scripts/preview.ts",
    pictures: "scripts/preview.ts",
    gallery: "scripts/gallery.ts",
    scenes: "scenes/player.ts",
  }[kind];
  if (pages)
    return runKeepingErrors(state, [process.execPath, "--import", tsx, pages], {
      cwd: join(root, "packages/desktop-ui"),
      env,
    });
  // It meets a relay of its own, and the computer's resolver tells of any other question.
  const entry =
    kind === "account" ? "scripts/desktop/roles-interface.mts" : "packages/cli/src/index.ts";
  for (const name of ["OMNESIS_GATEWAY_URL", "OMNESIS_TOKEN"]) delete env[name];
  const local = join(home, "AppData/Local");
  mkdirSync(local, { recursive: true });
  return runKeepingErrors(state, [process.execPath, "--import", tsx, entry, "desktop", "ui"], {
    cwd: root,
    env: { ...env, USERPROFILE: home, LOCALAPPDATA: local, APPDATA: join(home, "AppData/Roaming") },
  });
}

/** What the libraries and collectors of new computers wrote. Nothing else of theirs is kept. */
function keepLogs(state: string, output: string): void {
  for (const name of readdirSync(state)) {
    const logs = join(state, name, "AppData/Local/Omnesis Desktop Logs");
    if (!name.startsWith("home-") || !existsSync(logs)) continue;
    cpSync(logs, output, { recursive: true });
    rmSync(logs, { recursive: true, force: true });
  }
}

function stop(state: string, output: string): void {
  try {
    const pid = join(state, "pid");
    if (existsSync(pid)) {
      // The application's interface and library are its children.
      spawnSync("taskkill.exe", ["/T", "/F", "/PID", readFileSync(pid, "utf8")]);
      rmSync(pid);
      // One that started again is a program of its own.
      if (disposable) spawnSync("taskkill.exe", ["/T", "/F", "/IM", "Omnesis.exe"]);
      copyFileSync(join(state, "application.log"), join(output, "application.log"));
    }
    const kept = join(state, "interface.log");
    if (existsSync(kept)) {
      copyFileSync(kept, join(output, "interface.log"));
      rmSync(kept);
    }
    if (disposable) endLibrary();
    keepLogs(state, output);
  } finally {
    if (disposable) releaseNames();
  }
}

async function play(output: string, chosen: string[]): Promise<number> {
  // Windows can name the temporary folder in its short form (RUNNER~1), and a library accepts only the real one.
  const state = mkdtempSync(join(realpathSync.native(tmpdir()), "omnesis-journeys-"));
  const target = join(state, "target.json");
  const library = process.env.OMNESIS_PICTURES ? "pictures" : "library";
  writeFileSync(
    target,
    JSON.stringify({
      name: "this computer",
      automation: AUTOMATION,
      input: { type: "windows" },
      desk: { type: "windows" },
      shortcut: itself("shortcut"),
      start: {
        fresh: itself("start", state, "fresh"),
        gallery: itself("start", state, "gallery"),
        ...(process.env.OMNESIS_GATEWAY_URL && { [library]: itself("start", state, library) }),
        ...(process.env.OMNESIS_SCENES && { scenes: itself("start", state, "scenes") }),
        ...(roles && { account: itself("start", state, "account") }),
      },
      ...(roles && { elsewhere: join(root, "scripts/desktop/roles-world.mts") }),
      stop: itself("stop", state),
    }),
  );
  process.env.OMNESIS_SCENES_PORT ??= "17811";
  const runner = fileURLToPath(new URL("run.ts", import.meta.url));
  try {
    return await run(
      [
        process.execPath,
        "--import",
        tsx,
        runner,
        "--target",
        target,
        "--output",
        output,
        ...chosen,
      ],
      { stdio: "inherit" },
    );
  } finally {
    stop(state, output);
    // Windows keeps a program's files for a moment after it ended.
    await delay(1_000);
    await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

const [action, ...rest] = process.argv.slice(2);
switch (action) {
  case undefined:
    throw new Error("Name a folder for the pictures.");
  case "start":
    await start(rest[0]!, rest[1]!);
    break;
  case "interface":
    process.exitCode = await runInterface(rest[0]!, rest[1]!);
    break;
  case "shortcut":
    process.exitCode = await shortcut(rest[0]!);
    break;
  case "stop":
    stop(rest[0]!, rest[1]!);
    break;
  default:
    process.exitCode = await play(action, rest);
}
