// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What `roles-world.mts` changes on the computer that a journey runs on, so that the application meets
 * its surroundings as it would the real ones: whom the computer trusts, where its questions about
 * names end, and where a page goes that a program opens. All of it is undone at the end, yet it is for
 * computers that are thrown away: one inside `own-network.sh`, or a hosted Windows runner.
 */
import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { appendFile, chmod, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface Computer {
  /** Where this computer asks for the names of a journey's surroundings. */
  readonly dnsPort: number;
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
    trust: (certificate) => appendFile(authorities, `\n${certificate}`),
    writePages: () => Promise.resolve(),
    allowReading: (folder, allowed) => chmod(folder, allowed ? 0o700 : 0),
    close: () => Promise.resolve(),
  };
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
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted")
    throw new Error("It changes whom this computer trusts. Run it on a hosted runner only.");
  const undo: (() => Promise<unknown>)[] = [];
  let authorities = 0;
  return {
    dnsPort: 18153,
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
    async close() {
      const undone = await Promise.allSettled(undo.splice(0).map((step) => step()));
      const failures = undone.flatMap((step) => (step.status === "rejected" ? [step.reason] : []));
      if (failures.length > 0)
        throw new AggregateError(failures, "This computer keeps some of the changes.");
    },
  };
}

export const thisComputer = (directory: string): Computer =>
  process.platform === "win32" ? windows(directory) : linux();
