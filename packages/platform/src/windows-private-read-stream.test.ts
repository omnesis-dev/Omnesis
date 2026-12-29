// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, expect, test, vi } from "vitest";
import type { WindowsJobOptions, WindowsJobResult } from "./windows-owned-process.js";
const owned = vi.hoisted(() => ({ run: vi.fn(), sync: vi.fn() }));
vi.mock("./windows-owned-process.js", () => ({
  runWindowsOwnedProcess: owned.run,
  runWindowsOwnedProcessSync: owned.sync,
}));
vi.mock("./windows-worker-cache.js", () => ({ prepareWindowsNativeWorker: vi.fn() }));
vi.mock("./windows-job.js", () => ({
  bootstrapWindowsWorker: vi.fn(),
  windowsFilesystemInvocation: () => ({ command: "native-worker.exe", args: ["filesystem"] }),
}));
import {
  readWindowsPrivateInputStream,
  windowsPrivateInputIdentitySync,
} from "./windows-private-file.js";
const success: WindowsJobResult = {
  exitCode: 0,
  signal: null,
  stdout: Buffer.alloc(0),
  stderr: "",
};
beforeEach(() => {
  owned.run.mockReset();
  owned.sync.mockReset();
});

test("bounded native stream acknowledges each block and waits for physical completion before EOF", async () => {
  const joined = Promise.withResolvers<WindowsJobResult>();
  let delivered!: Promise<void>;
  owned.run.mockImplementation((_run, input: Buffer, opts: WindowsJobOptions) => {
    const config = JSON.parse(input.subarray(4, 4 + input.readUInt32LE()).toString());
    expect(config).toEqual({
      action: "read",
      path: "C:\\private\\artifact",
      limit: 100,
      privateInput: true,
    });
    expect(opts.timeoutMs).toBeUndefined();
    delivered = opts.onStdout!(Buffer.from("bytes"));
    return joined.promise;
  });
  const reader = readWindowsPrivateInputStream("C:\\private\\artifact", {
    maxBytes: 100,
    signal: new AbortController().signal,
  });
  expect(await reader.next()).toEqual({ done: false, value: Buffer.from("bytes") });
  let done = false;
  const eof = reader.next().then((value) => {
    done = true;
    return value;
  });
  await delivered;
  expect(done).toBe(false);
  joined.resolve(success);
  expect(await eof).toEqual({ done: true, value: undefined });
});

test.each(["return", "abort"])("%s stops the producer and awaits owned join", async (mode) => {
  const joined = Promise.withResolvers<WindowsJobResult>();
  const controller = new AbortController();
  let stopped = false;
  owned.run.mockImplementation((_run, _input, opts: WindowsJobOptions) => {
    opts.signal!.addEventListener("abort", () => {
      stopped = true;
    });
    void opts.onStdout!(Buffer.from("bytes")).catch(() => {});
    return joined.promise;
  });
  const reader = readWindowsPrivateInputStream("C:\\private\\artifact", {
    maxBytes: 100,
    signal: controller.signal,
  });
  await reader.next();
  if (mode === "abort") controller.abort();
  let done = false;
  const ending = (mode === "return" ? reader.return() : reader.next()).then(
    () => {
      done = true;
    },
    (error) => {
      done = true;
      if (mode !== "abort") throw error;
    },
  );
  await Promise.resolve();
  expect(stopped).toBe(true);
  expect(done).toBe(false);
  joined.resolve({ ...success, failure: "aborted" });
  await ending;
});

test("late native validation and cleanup failures cannot become successful EOF", async () => {
  owned.run.mockResolvedValue({ ...success, exitCode: 1, stderr: "EPRIVATE:validate:5" });
  await expect(
    readWindowsPrivateInputStream("C:\\private\\artifact", {
      maxBytes: 100,
      signal: new AbortController().signal,
    }).next(),
  ).rejects.toThrow("private");
  owned.run.mockResolvedValue({ ...success, cleanupFailure: { reason: "unconfirmed" } });
  await expect(
    readWindowsPrivateInputStream("C:\\private\\artifact", {
      maxBytes: 100,
      signal: new AbortController().signal,
    }).next(),
  ).rejects.toHaveProperty("cleanupFailure");
  // An unexpected native abort is a failure on ordinary EOF, even without caller cancellation.
  owned.run.mockResolvedValue({ ...success, failure: "aborted" });
  await expect(
    readWindowsPrivateInputStream("C:\\private\\artifact", {
      maxBytes: 100,
      signal: new AbortController().signal,
    }).next(),
  ).rejects.toThrow("private");
});

test("strict native identity accepts only one canonical fixed response", () => {
  owned.sync.mockReturnValue({
    ...success,
    stdout: Buffer.from(JSON.stringify({ identity: "a".repeat(64) })),
  });
  expect(windowsPrivateInputIdentitySync("C:\\private\\input.db")).toBe("a".repeat(64));
  for (const value of [{ identity: "short" }, { identity: "a".repeat(64), extra: true }, []]) {
    owned.sync.mockReturnValue({ ...success, stdout: Buffer.from(JSON.stringify(value)) });
    expect(() => windowsPrivateInputIdentitySync("C:\\private\\input.db")).toThrow();
  }
});

test.each([
  { exitCode: 1, stderr: "EPRIVATE:validate:5" },
  { failure: "aborted" as const, stderr: "EPRIVATE:validate:5" },
  { cleanupFailure: undefined },
])("early return retains an observed native refusal or unconfirmed join: %j", async (refusal) => {
  owned.run.mockImplementation((_run, _input, opts: WindowsJobOptions) => {
    void opts.onStdout!(Buffer.from("bytes")).catch(() => {});
    return Promise.resolve({ ...success, ...refusal });
  });
  const reader = readWindowsPrivateInputStream("C:\\private\\artifact", {
    maxBytes: 100,
    signal: new AbortController().signal,
  });
  await reader.next();
  await expect(reader.return()).rejects.toThrow();
});
