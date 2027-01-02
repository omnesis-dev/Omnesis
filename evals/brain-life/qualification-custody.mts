// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { callerOwns, modeLacks } from "./private-stat.mjs";

const checkout = resolve(import.meta.dirname, "../..");
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export function command(argv: string[], env: NodeJS.ProcessEnv) {
  const [stage, root, candidate, guard] = argv;
  if (
    env.CI ||
    env.VITEST ||
    env.NODE_ENV === "test" ||
    (stage !== "freeze" && stage !== "live" && stage !== "report") ||
    !root ||
    !isAbsolute(root) ||
    root !== resolve(root) ||
    !candidate ||
    !/^[0-9a-f]{40}$/.test(candidate) ||
    (stage === "report" ? argv.length !== 3 : argv.length !== 4 || !guard || !isAbsolute(guard))
  )
    throw Error("Invalid manual qualification command");
  return { stage, root, candidate, guard } as const;
}
export type Command = ReturnType<typeof command>;

function git(...args: string[]) {
  return execFileSync(
    "git",
    ["--no-optional-locks", "--no-replace-objects", "-C", checkout, ...args],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      timeout: 15_000,
    },
  ).trim();
}

export function assertCleanRevision(candidate: string, head: () => string, status: () => string) {
  if (head() !== candidate || status() || head() !== candidate)
    throw Error("Expected a clean frozen candidate");
}

export function requireCandidate(candidate: string) {
  if (git("rev-parse", "--show-toplevel") !== checkout) throw Error("Unexpected checkout");
  assertCleanRevision(
    candidate,
    () => git("rev-parse", "HEAD"),
    () => git("status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"),
  );
}

function guardStamp(path: string) {
  accessSync(path, constants.X_OK);
  const real = realpathSync(path);
  const stat = lstatSync(real);
  if (!stat.isFile() || !modeLacks(stat, 0o022)) throw Error("Invalid qualification guard");
  // A resume must use the same profile as the frozen guard and model.
  // Keep the local paths out of the journal.
  const { HOME, CODEX_HOME } = process.env;
  if (!HOME || !isAbsolute(HOME) || (CODEX_HOME !== undefined && !isAbsolute(CODEX_HOME)))
    throw Error("Invalid qualification home");
  return sha(JSON.stringify([real, sha(readFileSync(real)), HOME, CODEX_HOME]));
}

function privatePath(path: string, folder: boolean) {
  const stat = lstatSync(path, { bigint: true });
  if (
    realpathSync(path) !== path ||
    !callerOwns(stat) ||
    !modeLacks(stat, 0o077) ||
    (folder ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)
  )
    throw Error("Expected private qualification storage");
  return sha(JSON.stringify([path, String(stat.dev), String(stat.ino)]));
}

// One writer or reader for the entire run. The OS releases SQLite's file
// lock even if a worker is killed. No potentially stale PID file to remove.
export async function exclusive<T>(
  root: string,
  fresh: boolean,
  work: (location: string) => Promise<T>,
) {
  if (root !== resolve(root) || realpathSync(dirname(root)) !== dirname(root))
    throw Error("Expected canonical scratch path");
  for (let dir = root; dir !== dirname(dir); dir = dirname(dir))
    if (existsSync(join(dir, ".git"))) throw Error("Use private scratch outside a checkout");
  const path = join(root, "run.lock");
  if (fresh) {
    mkdirSync(root, { mode: 0o700 });
    writeFileSync(path, "", { flag: "wx", mode: 0o600 });
    mkdirSync(join(root, "reservations"), { mode: 0o700 });
  }
  const location = privatePath(root, true);
  privatePath(path, false);
  privatePath(join(root, "reservations"), true);
  const db = new Database(path, { fileMustExist: true, timeout: 0 });
  try {
    // This empty file provides only the OS lock. A disk rollback journal
    // would appear in the exact roster as an unexpected result on first use.
    // All reservations, results and their independent seals remain on disk.
    db.pragma("journal_mode = MEMORY");
    db.exec("BEGIN EXCLUSIVE");
    return await work(location);
  } finally {
    db.close();
  }
}

export function admission(config: Command, location: string, pinnedGuard: string) {
  return () => {
    if (
      !config.guard ||
      privatePath(config.root, true) !== location ||
      guardStamp(config.guard) !== pinnedGuard
    )
      throw Error("Changed qualification custody");
    requireCandidate(config.candidate);
  };
}

export function freezeGuard(config: Command) {
  if (!config.guard) throw Error("Missing quota guard");
  return guardStamp(config.guard);
}

// Keep a second exclusive reservation outside each split. Deleting a
// capture or a split-local marker must not turn a paid call into a retry.
export const backupName = (split: string, name: string) => sha(JSON.stringify([split, name]));
export function backup(root: string, split: string, name: string, marker: string, verify = false) {
  privatePath(join(root, "reservations"), true);
  const file = join(root, "reservations", backupName(split, name));
  privatePath(marker, false);
  const seal = sha(readFileSync(marker));
  if (!verify) writeFileSync(file, seal, { flag: "wx", mode: 0o600 });
  privatePath(file, false);
  if (readFileSync(file, "utf8") !== seal) throw Error("Changed qualification receipt");
  return file;
}

// The independent completion seal covers failures too. An interrupted
// reservation has neither a result nor its seal. Losing either half of a
// completed pair must never turn a recorded verdict into an interruption.
export function sealResult(root: string, split: string, path: string) {
  return backup(root, split, basename(path), path);
}

export function verifyResultSeal(root: string, split: string, path: string, unused: Set<string>) {
  const name = basename(path);
  const present = existsSync(path);
  if (unused.delete(backupName(split, name)) !== present)
    throw Error("Missing qualification result or seal");
  if (present) backup(root, split, name, path, true);
}
