// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What `roles-world.mts` changes on the computer that a journey runs on, so that the application meets
 * its surroundings as it would the real ones: whom the computer trusts, where its questions about
 * names end, and where a page goes that a program opens. All of it is undone at the end, yet it is for
 * computers that are thrown away: one inside `own-network.sh`, or a hosted Windows or Mac runner.
 */
import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { resolve4 } from "node:dns/promises";
import { appendFile, chmod, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const asked = (name: string): Promise<string[]> => resolve4(name).catch(() => []);

export interface Computer {
  /** Where this computer asks for the names of a journey's surroundings. */
  readonly dnsPort: number;
  /** The addresses that programs of this computer get for a name, once something answers at `dnsPort`. */
  addresses(name: string): Promise<string[]>;
  /** Trusts a certificate authority, as if its owner or their company had added it. */
  trust(certificate: string): Promise<void>;
  /** Adds the address of every page that a program opens to this file, one on each line. */
  writePages(file: string): Promise<void>;
  /** Whether programs of this user may read this folder. */
  allowReading(folder: string, allowed: boolean): Promise<void>;
  close(): Promise<void>;
}

/** Inside `own-network.sh`. `local.sh` gives the application its browser. */
function linux(): Computer {
  const authorities = process.env.OMNESIS_JOURNEYS_TRUST;
  if (!authorities) throw new Error("Run it inside scripts/desktop/linux/own-network.sh.");
  return {
    dnsPort: 53,
    addresses: asked,
    trust: (certificate) => appendFile(authorities, `\n${certificate}`),
    writePages: () => Promise.resolve(),
    allowReading: (folder, allowed) => chmod(folder, allowed ? 0o700 : 0),
    close: () => Promise.resolve(),
  };
}

function requireHosted(): void {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted")
    throw new Error("It changes whom this computer trusts. Run it on a hosted runner only.");
}

async function undoAll(undo: (() => Promise<unknown>)[]): Promise<void> {
  const undone = await Promise.allSettled(undo.splice(0).map((step) => step()));
  const failures = undone.flatMap((step) => (step.status === "rejected" ? [step.reason] : []));
  if (failures.length > 0)
    throw new AggregateError(failures, "This computer keeps some of the changes.");
}

/** Browsers a Windows runner comes with. Any of them can be the one that opens links. */
const BROWSERS = ["msedge.exe", "chrome.exe", "firefox.exe"];
const EXECUTION_OPTIONS =
  "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options";
/** Windows starts it in place of a browser, with the browser's own command line behind the file's path. */
const WRITE_PAGE = `
using System;
using System.IO;
static class WritePage {
  static void Main(string[] arguments) {
    for (int i = 1; i < arguments.Length; i++)
      if (arguments[i].StartsWith("https://", StringComparison.Ordinal))
        File.AppendAllText(arguments[0], arguments[i] + "\\n");
  }
}`;

/**
 * A hosted Windows runner. Its resolver is `scripts/ci/production-dns-proxy.py`, which asks the port
 * below for these names.
 */
function windows(directory: string): Computer {
  requireHosted();
  const undo: (() => Promise<unknown>)[] = [];
  let authorities = 0;
  return {
    dnsPort: 18153,
    addresses: asked,
    async trust(certificate) {
      const file = join(directory, `authority-${authorities++}.crt`);
      await writeFile(file, certificate);
      await run("certutil.exe", ["-f", "-addstore", "Root", file]);
      const print = new X509Certificate(certificate).fingerprint.replaceAll(":", "");
      undo.push(() => run("certutil.exe", ["-delstore", "Root", print]));
    },
    async writePages(file) {
      const program = join(directory, "write-page.exe");
      await run(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$ErrorActionPreference = 'Stop'; Add-Type -TypeDefinition $env:SOURCE -OutputAssembly $env:PROGRAM -OutputType WindowsApplication",
        ],
        { env: { ...process.env, SOURCE: WRITE_PAGE, PROGRAM: program } },
      );
      for (const browser of BROWSERS) {
        const key = `${EXECUTION_OPTIONS}\\${browser}`;
        const command = `"${program}" "${file}"`;
        await run("reg.exe", ["add", key, "/v", "Debugger", "/t", "REG_SZ", "/d", command, "/f"]);
        undo.push(() => run("reg.exe", ["delete", key, "/v", "Debugger", "/f"]));
      }
    },
    async allowReading(folder, allowed) {
      // Everyone, by the number that is the same in every language.
      const everyone = "*S-1-1-0";
      await run(
        "icacls.exe",
        allowed ? [folder, "/remove:d", everyone] : [folder, "/deny", `${everyone}:(OI)(CI)(RX)`],
      );
      // A program started from Git's bash has the right to make backups, which no refusal stops.
      const readable = await readdir(folder).then(
        () => true,
        () => false,
      );
      if (readable !== allowed)
        throw new Error(`This user ${readable ? "still" : "no longer"} reads ${folder}.`);
    },
    close: () => undoAll(undo),
  };
}

/** macOS asks the server in this file for every name under the one the file is called. */
const RESOLVER = "/etc/resolver/example.test";
const SYSTEM_KEYCHAIN = "/Library/Keychains/System.keychain";

/** A hosted Mac. `roles-interface.mts` writes down the pages that its application shows. */
function mac(directory: string): Computer {
  requireHosted();
  const administer = (...command: string[]) => run("sudo", ["-n", ...command]);
  const undo: (() => Promise<unknown>)[] = [];
  let authorities = 0;
  return {
    dnsPort: 18153,
    async addresses(name) {
      const file = join(directory, "resolver");
      await writeFile(file, "nameserver 127.0.0.1\nport 18153\ntimeout 5\n");
      await administer("install", "-d", "/etc/resolver");
      undo.push(() => administer("rm", "-f", RESOLVER));
      await administer("install", "-m", "644", file, RESOLVER);
      // The resolver reads the file some time after it appears, and remembers what it was told before.
      for (let attempt = 0; attempt < 60; attempt++) {
        await administer("dscacheutil", "-flushcache");
        await administer("killall", "-HUP", "mDNSResponder");
        const { stdout } = await run("dscacheutil", ["-q", "host", "-a", "name", name]);
        const found = [...stdout.matchAll(/^ip_address: (.+)$/gmu)].map(([, address]) => address!);
        if (found.length > 0) return found;
        await delay(500);
      }
      return [];
    },
    async trust(certificate) {
      const file = join(directory, `authority-${authorities++}.crt`);
      await writeFile(file, certificate);
      await administer(
        ...["security", "add-trusted-cert", "-d", "-r", "trustRoot", "-k", SYSTEM_KEYCHAIN, file],
      );
      const print = new X509Certificate(certificate).fingerprint256.replaceAll(":", "");
      undo.push(() =>
        administer("security", "delete-certificate", "-Z", print, "-t", SYSTEM_KEYCHAIN),
      );
    },
    writePages: () => Promise.resolve(),
    allowReading: (folder, allowed) => chmod(folder, allowed ? 0o700 : 0),
    close: () => undoAll(undo),
  };
}

export function thisComputer(directory: string): Computer {
  if (process.platform === "win32") return windows(directory);
  return process.platform === "darwin" ? mac(directory) : linux();
}
