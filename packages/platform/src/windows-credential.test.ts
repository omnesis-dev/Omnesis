// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import {
  WindowsCredentialError,
  windowsCredentialFrame,
  windowsCredentialResult,
} from "./windows-credential.js";
import type { WindowsJobResult } from "./windows-owned-process.js";

const result = (stderr: string, exitCode = 1, stdout = ""): WindowsJobResult => ({
  exitCode,
  signal: null,
  stdout: Buffer.from(stdout),
  stderr,
});

it("frames the value for standard input and refuses names the vault would expand", () => {
  const operation = {
    action: "credential-write",
    target: "omnesis-test/root",
    user: "root",
    value: "secret",
    replace: false,
  } as const;
  const frame = windowsCredentialFrame(operation);
  expect(frame.readUInt32LE()).toBe(frame.length - 4);
  expect(JSON.parse(frame.subarray(4).toString("utf8"))).toEqual(operation);
  for (const target of ["", "a*", "a\0b"])
    expect(() => windowsCredentialFrame({ action: "credential-read", target })).toThrow("name");
  for (const value of ["", "x".repeat(2561), "\ud800"])
    expect(() => windowsCredentialFrame({ ...operation, value })).toThrow("value");
});

it("reports absence only when the vault said so", () => {
  expect(windowsCredentialResult(result("", 0, "value"))?.toString()).toBe("value");
  expect(windowsCredentialResult(result("EPRIVATE:credential-read:1168"))).toBeNull();
  const failure = (stderr: string) => {
    try {
      windowsCredentialResult(result(stderr));
    } catch (error) {
      return error;
    }
    return undefined;
  };
  expect(failure("EEXIST:credential-write:183")).toMatchObject({ code: "EEXIST" });
  // A key-authenticated SSH session has no vault to open.
  expect(failure("EPRIVATE:credential-read:1312")).toMatchObject({
    code: "EUNAVAILABLE",
    nativeCode: 1312,
  });
  expect(failure("ENOENT:open:2")).toBeInstanceOf(WindowsCredentialError);
});
