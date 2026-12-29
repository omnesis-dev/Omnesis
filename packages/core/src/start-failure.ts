// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A reason the gateway cannot start that only its owner can remove. */
export type StartFailure = "settings" | "damaged" | "forbidden" | "full";

/** The exit status that reports each reason to whatever supervises the gateway, after sysexits. */
const EXIT_CODES: Readonly<Record<StartFailure, number>> = {
  damaged: 65,
  full: 74,
  forbidden: 77,
  settings: 78,
};

const BY_CODE: Readonly<Record<string, StartFailure>> = {
  SQLITE_CORRUPT: "damaged",
  SQLITE_NOTADB: "damaged",
  SQLITE_FULL: "full",
  ENOSPC: "full",
  EDQUOT: "full",
  EACCES: "forbidden",
  EPERM: "forbidden",
  EROFS: "forbidden",
  SQLITE_READONLY: "forbidden",
};

/** SQLite's own words, for an error that crossed a worker thread and lost its code there. */
const BY_MESSAGE: readonly (readonly [string, StartFailure])[] = [
  ["database disk image is malformed", "damaged"],
  ["file is not a database", "damaged"],
  ["database or disk is full", "full"],
  ["attempt to write a readonly database", "forbidden"],
];

/** Operations on a port or a program, whose codes say nothing about the library's own files. */
const NOT_A_FILE = /^(?:listen|bind|connect|spawn)/u;

/** How far an error is followed through the errors that caused it. */
const MAX_DEPTH = 8;

export function startFailure(error: unknown): StartFailure | undefined {
  let current = error;
  for (let depth = 0; depth < MAX_DEPTH && current instanceof Error; depth++) {
    if (current.name === "ConfigBootError") return "settings";
    const { code, syscall } = current as { code?: unknown; syscall?: unknown };
    if (typeof syscall === "string" && NOT_A_FILE.test(syscall)) return undefined;
    // SQLite extends its codes with a suffix, as in SQLITE_CORRUPT_INDEX.
    const base = typeof code === "string" ? (/^SQLITE_[A-Z]+/u.exec(code)?.[0] ?? code) : "";
    const { message } = current;
    const reason =
      (Object.hasOwn(BY_CODE, base) ? BY_CODE[base] : undefined) ??
      BY_MESSAGE.find(([words]) => message.includes(words))?.[1];
    if (reason) return reason;
    current = current.cause;
  }
  return undefined;
}

export const startFailureExitCode = (error: unknown): number => {
  const reason = startFailure(error);
  return reason ? EXIT_CODES[reason] : 1;
};

export const startFailureFromExitCode = (code: number | null): StartFailure | undefined =>
  (Object.keys(EXIT_CODES) as StartFailure[]).find((reason) => EXIT_CODES[reason] === code);
