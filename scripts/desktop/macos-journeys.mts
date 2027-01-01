#!/usr/bin/env -S node --import tsx
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Plays the journeys in `desktop/src/Omnesis.Desktop.MacOS/Journeys` with the application that
 * `prepare-macos-journeys.mjs` made:
 *   macos-journeys.mts --output <folder> [journey…]
 * The XCUITests use the application as its owner would. What happens around that computer they ask of
 * this program, which plays it with `roles-world.mts`, and which gives every journey a computer that
 * never ran Omnesis. It erases what Omnesis keeps for this user, so it only runs on a hosted runner.
 */
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { openElsewhere } from "./roles-world.mjs";
import type { AddressInfo } from "node:net";
import type { Elsewhere } from "../../packages/desktop-ui/journeys/elsewhere.js";

const run = promisify(execFile);
if (process.platform !== "darwin" || process.env.RUNNER_ENVIRONMENT !== "github-hosted")
  throw new Error("It erases what Omnesis keeps on this computer. Run it on a hosted Mac only.");

const APPLICATION = "/Applications/Omnesis.app";
const PROJECT = resolve(import.meta.dirname, "../../desktop/src/Omnesis.Desktop.MacOS/Journeys");
const LIBRARY = join(homedir(), "Library");
const LOGS = join(LIBRARY, "Logs/Omnesis Desktop");
const RUNTIMES = join(LIBRARY, "Application Support/Omnesis Desktop Runtime");

const { values, positionals } = parseArgs({
  options: { output: { type: "string" } },
  allowPositionals: true,
});
if (!values.output) throw new Error("Name a folder for the pictures with --output.");
const output = resolve(values.output);

/** The processes of Omnesis: the application, its helper, and what they run from its runtime. */
async function omnesis(): Promise<number[]> {
  const { stdout } = await run("ps", ["-axo", "pid=,command="], { maxBuffer: 16 * 1024 * 1024 });
  return stdout.split("\n").flatMap((line) => {
    const [, pid, command] = /^\s*(\d+) (.*)$/u.exec(line) ?? [];
    return command?.startsWith(`${APPLICATION}/`) || command?.startsWith(`${RUNTIMES}/`)
      ? [Number(pid)]
      : [];
  });
}

async function endOmnesis(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt++) {
    const left = await omnesis();
    if (left.length === 0) return;
    for (const pid of left) {
      try {
        process.kill(pid, attempt < 40 ? "SIGTERM" : "SIGKILL");
      } catch {
        // It ended meanwhile.
      }
    }
    await delay(250);
  }
  throw new Error("Omnesis did not end.");
}

/** Leaves this computer as if it never ran Omnesis. */
async function forgetOmnesis(): Promise<void> {
  await endOmnesis();
  const support = join(LIBRARY, "Application Support");
  for (const name of await readdir(support))
    if (name.startsWith("Omnesis Desktop"))
      await rm(join(support, name), { recursive: true, force: true });
  await rm(LOGS, { recursive: true, force: true });
  for (const name of await readdir("/tmp"))
    if (name.startsWith("omnesis-desktop-"))
      await rm(join("/tmp", name), { recursive: true, force: true });
  for (const domain of ["dev.omnesis.desktop", "dev.omnesis.desktop.background"])
    await run("defaults", ["delete", domain]).catch(() => {});
  const { stdout } = await run("security", ["dump-keychain"], { maxBuffer: 16 * 1024 * 1024 });
  for (const [, service] of stdout.matchAll(/"svce"<blob>="(dev\.omnesis\.desktop\.[^"]*)"/gu))
    await run("security", ["delete-generic-password", "-s", service!]);
}

/** What Omnesis asks macOS before it copies its runtime: the free space, with what macOS can clear. */
const ROOM = `const room = Ref();
$.NSURL.fileURLWithPath($.NSHomeDirectory())
  .getResourceValueForKeyError(room, $.NSURLVolumeAvailableCapacityForImportantUsageKey, null);
room[0].js`;

/**
 * The service of macOS that adds up this space answers zero on some runners, however empty their disk
 * is, and Omnesis then refuses to start. A new one is started until it answers.
 */
async function findRoom(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const { stdout } = await run("osascript", ["-l", "JavaScript", "-e", ROOM]);
    if (Number(stdout) > 0) return;
    if (attempt % 10 === 0) {
      process.stderr.write(`macOS says that its disk has ${stdout.trim()} bytes left.\n`);
      await run("killall", ["deleted"]).catch(() => {});
    }
    await delay(3_000);
  }
  throw new Error("macOS does not say how much room its disk has.");
}

/** When the journey under way started, for what macOS logged of the application since. */
let arrived = Date.now();

/**
 * What the application logged during the journey. It names the status of a request the library
 * refused, which its window replaces with a plain sentence; what the library wrote stays private.
 */
async function saveApplicationLog(folder: string): Promise<void> {
  const seconds = Math.ceil((Date.now() - arrived) / 1000) + 5;
  const { stdout } = await run(
    "log",
    [
      ...["show", "--last", String(seconds), "--info", "--style", "compact"],
      ...["--predicate", 'subsystem == "dev.omnesis.desktop"'],
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "application.log"), stdout);
}

const pictures = (journey: string): string => join(output, journey.replaceAll(/[^\w-]/gu, ""));

let elsewhere: Elsewhere | undefined;
const around = (): Elsewhere => {
  if (!elsewhere) throw new Error("No journey is under way.");
  return elsewhere;
};
/** What a journey may ask. */
const answers: Record<string, (value: string) => Promise<unknown>> = {
  async arrive(journey) {
    arrived = Date.now();
    await forgetOmnesis();
    await findRoom();
    await mkdir(pictures(journey), { recursive: true });
    elsewhere = await openElsewhere(await mkdtemp(join(tmpdir(), "journeys-")));
    return elsewhere.environment;
  },
  async leave(journey) {
    await endOmnesis();
    const logs = join(pictures(journey), "logs");
    await cp(LOGS, logs, { recursive: true }).catch(() => {});
    await saveApplicationLog(logs).catch(() => {});
    await elsewhere?.saveLogs(logs).catch(() => {});
    const left = elsewhere;
    elsewhere = undefined;
    await left?.close();
  },
  keepLibrary: () => around().keepLibrary(),
  createAccount: () => around().createAccount(),
  signIn: () => around().signIn(),
  approve: (code) => around().approve(code),
  holds: (word) => around().holds(word),
  notes: () => around().notes(),
};

/** Only the tests this program starts know it. */
const secret = randomBytes(16).toString("hex");
const server = createServer((request, response) => {
  void (async () => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    const body = Buffer.concat(parts);
    const [, given, action = "", ...rest] = decodeURIComponent(request.url ?? "").split("/");
    if (given !== secret) throw new Error("Only the journeys may ask.");
    if (action === "picture") {
      const [journey = "", name = ""] = rest;
      await writeFile(join(pictures(journey), `${name.replaceAll(/[^\w-]/gu, "")}.png`), body);
      return null;
    }
    const answer = Object.hasOwn(answers, action) ? answers[action] : undefined;
    if (!answer) throw new Error(`Nothing around the computer does "${action}".`);
    return (await answer(body.toString())) ?? null;
  })().then(
    (value) => response.end(JSON.stringify({ value })),
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      response.end(JSON.stringify({ error: String(error) }));
    },
  );
});
server.listen(0, "127.0.0.1");
await once(server, "listening");

await mkdir(output, { recursive: true });
const tests = spawn(
  "xcodebuild",
  [
    ...["test", "-project", join(PROJECT, "OmnesisJourneys.xcodeproj")],
    ...["-scheme", "OmnesisJourneys", "-destination", "platform=macOS"],
    ...["-derivedDataPath", join(PROJECT, "build")],
    ...["-resultBundlePath", join(output, "Journeys.xcresult")],
    ...positionals.map((journey) => `-only-testing:OmnesisJourneys/${journey}`),
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      // xcodebuild hands a variable with this prefix to the tests without it.
      TEST_RUNNER_JOURNEYS_AROUND: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${secret}`,
    },
  },
);
const [code] = (await once(tests, "exit")) as [number | null];
process.exitCode = code ?? 1;
// A journey that was cut short could not say that it was over.
await endOmnesis();
await elsewhere?.close();
server.closeAllConnections();
server.close();
