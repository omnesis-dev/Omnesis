// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { startFailure, startFailureExitCode, startFailureFromExitCode } from "./start-failure.js";

const coded = (code: string, message = "fictional failure") =>
  Object.assign(new Error(message), { code });

describe("startFailure", () => {
  it.each([
    [coded("SQLITE_CORRUPT_INDEX"), "damaged"],
    [coded("SQLITE_NOTADB"), "damaged"],
    [new Error("database disk image is malformed"), "damaged"],
    [coded("ENOSPC"), "full"],
    [new Error("database or disk is full"), "full"],
    [coded("EACCES"), "forbidden"],
    [coded("SQLITE_READONLY_DIRECTORY"), "forbidden"],
    [new Error("Could not open the store", { cause: coded("EROFS") }), "forbidden"],
    // A worker thread passes on the words of an error, not its code.
    [new Error("EPERM: operation not permitted, open 'C:\\library\\omnesis.db'"), "forbidden"],
    [new Error("ENOSPC: no space left on device, write"), "full"],
    [Object.assign(new Error("not valid JSON"), { name: "ConfigBootError" }), "settings"],
    [new Error("Could not open", { cause: new Error("the database's schema version 9") }), "newer"],
  ] as const)("reports %s to a supervisor", (error, reason) => {
    expect(startFailure(error)).toBe(reason);
    expect(startFailureFromExitCode(startFailureExitCode(error))).toBe(reason);
  });

  it("leaves every other failure as a plain one", () => {
    for (const error of [new Error("anything else"), coded("toString"), "text", undefined]) {
      expect(startFailure(error)).toBeUndefined();
      expect(startFailureExitCode(error)).toBe(1);
    }
    for (const code of [0, 1, null]) expect(startFailureFromExitCode(code)).toBeUndefined();
  });

  it("does not take a port or a program for the library's files", () => {
    for (const syscall of ["listen", "bind", "connect", "spawn node"])
      expect(startFailure(Object.assign(coded("EACCES"), { syscall }))).toBeUndefined();
    expect(
      startFailure(new Error("EACCES: permission denied, listen 127.0.0.1:443")),
    ).toBeUndefined();
    expect(startFailure(Object.assign(coded("EACCES"), { syscall: "open" }))).toBe("forbidden");
  });

  it("stops at an error that causes itself", () => {
    const error = new Error("round");
    error.cause = error;
    expect(startFailure(error)).toBeUndefined();
  });
});
