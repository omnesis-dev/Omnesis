// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { WindowsJobControl } from "./windows-job-control.js";
import { runWindowsOwnedProcess, spawnWindowsOwnedProcess } from "./windows-owned-process.js";

// A real Node process implements only the public wire protocol. This exercises
// asynchronous listener setup and binary stdin ordering without claiming native
// Windows ownership or ancestry validation on another operating system.
const helperSource = String.raw`
const { connect } = require('node:net');
let bytes = Buffer.alloc(0), config, socket, acked = false, ended = false;
process.stdin.on('data', chunk => {
  bytes = Buffer.concat([bytes, chunk]);
  if (!config && bytes.length >= 4 && bytes.length >= 4 + bytes.readUInt32LE()) {
    const length = bytes.readUInt32LE();
    config = JSON.parse(bytes.subarray(4, 4 + length));
    bytes = bytes.subarray(4 + length);
    socket = connect(process.env.CONTROL_ENDPOINT, () => {
      socket.write(JSON.stringify({ cookie: config.cookie, pid: process.pid }) + '\n');
    });
    socket.on('data', data => {
      if (data.length !== 1 || data[0] !== 0) process.exit(91);
      acked = true;
      process.stderr.write('OMNESIS_JOB:0\n');
      finish();
    });
  }
});
process.stdin.on('end', () => { ended = true; finish(); });
function finish() {
  if (!acked || !ended) return;
  if (process.env.HELPER_CRASH === '1') process.exit(9);
  process.stdout.write(bytes, () => {
    if (process.env.HELPER_WITHHOLD_JOIN !== '1') socket.end(Buffer.from([2]));
  });
  socket.on('close', () => process.exit(7));
}
`;

function frame(control: WindowsJobControl): Buffer {
  const body = Buffer.from(JSON.stringify(control.configuration));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length);
  return Buffer.concat([length, body]);
}

function invocation(control: WindowsJobControl, crash = false) {
  return {
    command: process.execPath,
    args: ["-e", helperSource],
    env: {
      ...process.env,
      CONTROL_ENDPOINT: control.endpoint,
      HELPER_CRASH: crash ? "1" : "0",
      HELPER_WITHHOLD_JOIN: "0",
    },
  };
}

// Reports a started job and writes its result while a process it started keeps
// its stdout and stderr open: what a process spawned elsewhere looks like when
// it inherited the helper's pipe handles. With HELPER_STAY it then waits to be
// killed instead of exiting.
const pipeHolderSource = String.raw`
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
process.stderr.write('OMNESIS_JOB:0\n');
const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
  stdio: ['ignore', 'inherit', 'inherit'],
  detached: true,
});
writeFileSync(process.env.HOLDER_PID_FILE, String(holder.pid));
holder.unref();
if (process.env.HELPER_MISSING === '1') {
  process.stderr.write('ENOENT:open:2\n', () => process.exit(1));
} else {
  process.stdout.write(Buffer.alloc(200000, 65), () => {
    if (process.env.HELPER_STAY === '1') setInterval(() => {}, 1000);
    else process.exit(0);
  });
}
`;

async function withPipeHolder<T>(
  stay: boolean,
  run: (env: NodeJS.ProcessEnv) => Promise<T>,
): Promise<T> {
  const pidFile = join(mkdtempSync(join(tmpdir(), "omnesis-pipe-holder-")), "pid");
  try {
    return await run({ ...process.env, HOLDER_PID_FILE: pidFile, HELPER_STAY: stay ? "1" : "0" });
  } finally {
    const holder = Number(readFileSync(pidFile, "utf8"));
    if (holder > 0) {
      try {
        process.kill(holder, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    rmSync(dirname(pidFile), { recursive: true, force: true });
  }
}

describe("owned process pipes held by another process", () => {
  it("ends with the helper's exit and every byte it wrote", async () => {
    // Waiting for the pipes to end would last until the holder exits, a minute
    // later, so the test's own timeout fails it.
    const result = await withPipeHolder(false, (env) =>
      runWindowsOwnedProcess(
        { command: process.execPath, args: ["-e", pipeHolderSource] },
        Buffer.alloc(0),
        { env, timeoutMs: 60_000 },
      ),
    );
    expect(result.failure).toBeUndefined();
    expect(result.exitCode).toBe(0);
    expect(Buffer.from(result.stdout).equals(Buffer.alloc(200000, 65))).toBe(true);
  }, 30_000);

  it("drains the missing-file verdict even when a sibling retains stderr", async () => {
    const result = await withPipeHolder(false, (env) =>
      runWindowsOwnedProcess(
        { command: process.execPath, args: ["-e", pipeHolderSource] },
        Buffer.alloc(0),
        { env: { ...env, HELPER_MISSING: "1" }, timeoutMs: 60_000 },
      ),
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr.trim()).toBe("ENOENT:open:2");
    expect(result.failure).toBeUndefined();
    expect(result).not.toHaveProperty("cleanupFailure");
  }, 30_000);

  it("settles at its deadline when the helper is still running", async () => {
    const result = await withPipeHolder(true, (env) =>
      runWindowsOwnedProcess(
        { command: process.execPath, args: ["-e", pipeHolderSource] },
        Buffer.alloc(0),
        { env, timeoutMs: 5_000 },
      ),
    );
    expect(result.failure).toBe("timeout");
    expect(result.helperExitedAfterMs).toBeUndefined();
  }, 30_000);
});

describe("owned process control at the Node boundary", () => {
  it("delivers bounded acknowledged stdout and preserves the authenticated join result", async () => {
    const control = new WindowsJobControl("123456789"),
      spec = invocation(control);
    const input = Buffer.alloc(1024 * 1024 + 3, 71),
      chunks: Buffer[] = [];
    const result = await runWindowsOwnedProcess(
      spec,
      frame(control),
      {
        env: spec.env,
        input,
        onStdout: async (bytes) => {
          expect(bytes.byteLength).toBeLessThanOrEqual(64 * 1024);
          chunks.push(Buffer.from(bytes));
          await Promise.resolve();
        },
      },
      undefined,
      control,
    );
    expect(result.exitCode).toBe(7);
    expect(result.failure).toBeUndefined();
    expect(result.cleanupFailure).toBeUndefined();
    expect(result.stdout).toHaveLength(0);
    expect(Buffer.concat(chunks)).toEqual(input);
    await expect(control.closed).resolves.toBeUndefined();
  });

  it.each([1, 2 * 1024 * 1024])(
    "retains missing join evidence when cancellation interrupts an output acknowledgement (%i bytes)",
    async (size) => {
      const control = new WindowsJobControl("123456789"),
        spec = invocation(control);
      // Pipe acceptance can precede the consumer's ACK. Make missing JOINED
      // explicit rather than depending on the operating system's pipe capacity.
      spec.env.HELPER_WITHHOLD_JOIN = "1";
      const abort = new AbortController();
      const result = await runWindowsOwnedProcess(
        spec,
        frame(control),
        {
          env: spec.env,
          input: Buffer.alloc(size),
          signal: abort.signal,
          onStdout: async () => {
            abort.abort();
            await new Promise<void>(() => {});
          },
        },
        undefined,
        control,
      );
      expect(result.failure).toBe("aborted");
      // This wire fixture is not a native job: killing it cannot certify JOINED.
      expect(result.cleanupFailure).toBeInstanceOf(Error);
      await expect(control.closed).rejects.toBeInstanceOf(Error);
    },
  );

  it.each(["abort", "input"] as const)(
    "joins unused control resources after early %s refusal",
    async (reason) => {
      const control = new WindowsJobControl("123456789");
      const spec = invocation(control);
      const result = await runWindowsOwnedProcess(
        spec,
        frame(control),
        {
          env: spec.env,
          ...(reason === "abort"
            ? { signal: AbortSignal.abort() }
            : {
                input: Buffer.from([1]),
                inputStream: Readable.from([Buffer.from([2])]),
              }),
        },
        undefined,
        control,
      );
      expect(result.failure).toBe(reason === "abort" ? "aborted" : "spawn");
      expect(result.cleanupFailure).toBeUndefined();
      await expect(control.closed).resolves.toBeUndefined();
    },
  );

  it("preserves immediate binary writes across listener/configuration setup and joins exit 7", async () => {
    const control = new WindowsJobControl("123456789");
    const spec = invocation(control);
    const proc = spawnWindowsOwnedProcess(
      spec,
      frame(control),
      { env: spec.env },
      undefined,
      control,
    );
    const output: Buffer[] = [];
    proc.stdout!.on("data", (bytes: Buffer) => output.push(bytes));
    const input = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < input.length; i++) input[i] = i % 256;
    // Intentionally write before the listening promise can dispatch.
    proc.stdin!.end(input);
    try {
      await proc.jobReady;
      await proc.jobClosed;
      expect(proc.exitCode).toBe(7);
      expect(Buffer.concat(output)).toEqual(input);
    } finally {
      proc.kill("SIGKILL");
      await proc.jobClosed.catch(() => {});
    }
  });

  it("reports missing native completion as an explicit cleanup failure", async () => {
    const control = new WindowsJobControl("123456789");
    const spec = invocation(control, true);
    const result = await runWindowsOwnedProcess(
      spec,
      frame(control),
      { env: spec.env, input: Buffer.from([0, 255]) },
      undefined,
      control,
    );
    expect(result).toMatchObject({ failure: "spawn", exitCode: null });
    expect(result.cleanupFailure).toBeInstanceOf(Error);
    expect(result.failureMessage).toContain("cleanup was not confirmed");
  });

  it("publication failure prevents any frame or target permission and still joins cleanup", async () => {
    const control = new WindowsJobControl("123456789");
    const spec = invocation(control);
    const original = new Error("invented publication failure");
    let called = false;
    await expect(
      runWindowsOwnedProcess(
        spec,
        frame(control),
        { env: spec.env },
        () => {
          called = true;
          throw original;
        },
        control,
      ),
    ).rejects.toBe(original);
    expect(called).toBe(true);
    await expect(control.closed).resolves.toBeUndefined();
  });
});
