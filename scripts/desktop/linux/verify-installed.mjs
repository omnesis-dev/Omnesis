#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { parseArguments } from "../arguments.mjs";
import { readRuntimeManifest } from "../packaged-runtime.mjs";
import { listTree } from "../tree.mjs";
import { elfArchitecture } from "./elf.mjs";
import { APPLICATION_ID, PACKAGE } from "./package.mjs";
import { smokeLinuxRuntime } from "./prepare-runtime.mjs";

/**
 * Checks an installed package as an ordinary account with its own session bus and a display:
 *
 *   xvfb-run -a dbus-run-session -- node scripts/desktop/linux/verify-installed.mjs --version X.Y.Z
 */
const code = `/usr/lib/${PACKAGE}`;
const runtime = join(code, "runtime");
const objectPath = `/${APPLICATION_ID.replaceAll(".", "/")}`;

/** The C library of musl systems, which the variants for those systems name. Nothing here loads them. */
const MUSL = /^libc\.(?:so|musl-\w+\.so\.1)$/u;

/** Binaries that need a library this system lacks. */
export function missingLibraries(root, architecture) {
  const missing = [];
  for (const { path, link } of listTree(root)) {
    if (link !== undefined || elfArchitecture(join(root, path)) !== architecture) continue;
    const { stdout } = spawnSync("ldd", [join(root, path)], { encoding: "utf8" });
    for (const [, name] of stdout.matchAll(/^\s*(\S+) => not found$/gmu))
      if (!MUSL.test(name)) missing.push(`${path}: ${name}`);
  }
  return missing;
}

/** The names in the desktop entry's `Actions`, which the running application must know. */
export function desktopActions(entry) {
  return /^Actions=(.*)$/mu.exec(entry)[1].split(";").filter(Boolean);
}

const call = (destination, path, method, ...values) =>
  execFileSync(
    "gdbus",
    ["call", "--session", "--timeout", "30", "--dest", destination, "--object-path", path]
      .concat(["--method", method])
      .concat(values),
    { encoding: "utf8" },
  );

/** The bundled Node processes of this account, by their arguments. */
function runtimeProcesses() {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/u.test(name))
    .flatMap((pid) => {
      try {
        if (readlinkSync(`/proc/${pid}/exe`) !== join(runtime, "node")) return [];
        return [readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").slice(2, -1).join(" ")];
      } catch {
        // It ended meanwhile, or belongs to another account.
        return [];
      }
    });
}

async function until(what, ready) {
  for (const end = Date.now() + 60_000; Date.now() < end; await wait(250)) if (ready()) return;
  throw new Error(`Waited a minute for ${what}`);
}

const named = (name) =>
  call(
    "org.freedesktop.DBus",
    "/org/freedesktop/DBus",
    "org.freedesktop.DBus.NameHasOwner",
    name,
  ).includes("true");

/** Starts the application like the desktop does, looks at what it offers, quits it and opens it again. */
async function verifyApplication() {
  const home = await mkdtemp(join(tmpdir(), "omnesis-desktop-installed-"));
  const env = {
    ...process.env,
    HOME: home,
    OMNESIS_RUNTIME_MODE: "test",
    OMNESIS_TELEMETRY: "off",
    // The interface code takes a while to end, as when it still has something to save.
    OMNESIS_DESKTOP_UI: JSON.stringify(["/bin/sh", "-c", `${runtime}/omnesis desktop ui; sleep 3`]),
  };
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"])
    delete env[name];
  const application = spawn(PACKAGE, [], { env, stdio: ["ignore", "inherit", "inherit"] });
  let ended;
  application.on("error", (error) => (ended = error.message));
  application.on("exit", (status, signal) => (ended ??= `with ${signal ?? status}`));
  try {
    const running = () => {
      if (ended !== undefined) throw new Error(`The application ended early: ${ended}`);
      return true;
    };
    await until("the application on the bus", () => running() && named(APPLICATION_ID));
    await until("the interface code", () => running() && runtimeProcesses().includes("desktop ui"));
    await wait(5000);
    running();
    if (!runtimeProcesses().includes("desktop ui")) throw new Error("The interface code ended");
    const offered = call(APPLICATION_ID, objectPath, "org.gtk.Actions.List");
    const entry = readFileSync(`/usr/share/applications/${APPLICATION_ID}.desktop`, "utf8");
    for (const action of desktopActions(entry))
      if (!offered.includes(`'${action}'`))
        throw new Error(`The application has no action named ${action}`);
    // The bus starts the search provider from the installed service file.
    const results = call(
      `${APPLICATION_ID}.SearchProvider`,
      `${objectPath}/SearchProvider`,
      "org.gnome.Shell.SearchProvider2.GetInitialResultSet",
      "['invented', 'question']",
    );
    if (!results.includes("invented question")) throw new Error("The search provider is silent");
    const interfaceRuns = () => running() && runtimeProcesses().includes("desktop ui");
    const quit = async () => {
      call(APPLICATION_ID, objectPath, "org.gtk.Actions.Activate", "quit", "[]", "{}");
      await until("the interface code to end", () => !runtimeProcesses().includes("desktop ui"));
    };
    // An owner who opens the application while it is still ending gets it back.
    await quit();
    running();
    execFileSync(PACKAGE, [], { env, stdio: "inherit", timeout: 30_000 });
    await until("the application to open again", interfaceRuns);
    await until("its actions", () => running() && named(APPLICATION_ID));
    await wait(5000);
    await quit();
    await until("the application to quit", () => ended !== undefined);
    if (ended !== "with 0") throw new Error(`The application ended ${ended}`);
  } finally {
    if (ended === undefined) application.kill("SIGKILL");
    await rm(home, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = parseArguments(process.argv.slice(2), {
    values: ["version"],
    required: ["version"],
  });
  if (process.getuid() === 0) throw new Error("Verify the package as an ordinary account");
  if (existsSync("/usr/bin/omnesis")) throw new Error("The package must not provide `omnesis`");
  const manifest = await readRuntimeManifest(runtime, "linux");
  const missing = missingLibraries(code, manifest.architecture);
  if (missing.length > 0) throw new Error(`Libraries are missing:\n${missing.join("\n")}`);
  await smokeLinuxRuntime(runtime, args.get("version"));
  await verifyApplication();
  process.stdout.write(`Verified ${PACKAGE} ${args.get("version")}\n`);
}
