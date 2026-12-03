// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, expect, test, vi } from "vitest";

const nativeRead = vi.hoisted(() => vi.fn<(path: string) => Buffer>());
vi.mock("@omnesis/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@omnesis/core")>();
  return { ...actual, readWindowsPrivateFileSync: nativeRead };
});

const directory = mkdtempSync(join(tmpdir(), "omnesis-pair-code-boundary-"));
process.env.OMNESIS_CONFIG_DIR = join(directory, "config");
const { readPairingCodeFile } = await import("./devices.js");
const actualProcess = process;
function windows(): void {
  vi.stubGlobal(
    "process",
    new Proxy(actualProcess, {
      get(target, key) {
        return key === "platform" ? "win32" : Reflect.get(target, key);
      },
    }),
  );
}

afterAll(() => rmSync(directory, { recursive: true, force: true }));

afterEach(() => {
  vi.unstubAllGlobals();
  nativeRead.mockReset();
});

test("Windows pairing-code reads use the verified native private-file boundary", () => {
  windows();
  nativeRead.mockReturnValue(Buffer.from("  35168AE493\n"));
  expect(readPairingCodeFile("pairing-code.txt")).toBe("35168AE493");
  expect(nativeRead).toHaveBeenCalledExactlyOnceWith(resolve("pairing-code.txt"));
});

test.each(["EPRIVATE", "ENOENT"])(
  "native %s refusal is preserved without leaking file bytes",
  (code) => {
    windows();
    nativeRead.mockImplementation(() => {
      throw Object.assign(new Error("35168AE493"), { code });
    });
    expect(() => readPairingCodeFile("pairing-code.txt")).toThrow(code);
    expect(() => readPairingCodeFile("pairing-code.txt")).not.toThrow("35168AE493");
  },
);

test("uncertain native worker cleanup retains its receipt", () => {
  windows();
  const failure = Object.assign(new Error("native worker cleanup incomplete"), {
    cleanupFailure: "fictional retained worker",
  });
  nativeRead.mockImplementation(() => {
    throw failure;
  });
  let received: unknown;
  try {
    readPairingCodeFile("pairing-code.txt");
  } catch (error) {
    received = error;
  }
  expect(received).toBe(failure);
});
