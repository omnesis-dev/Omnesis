// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exitStoppedProcess, type ExitingProcess } from "./stopped-process-exit.js";

function exiting(active: string[], replaceable = true) {
  const order: string[] = [];
  const ended = (name: string) => (): never => {
    order.push(name);
    throw new Error(name);
  };
  const self = {
    getActiveResourcesInfo: () => active,
    emit: (event: string, code: number) => order.push(`${event} handlers ${code}`) > 0,
    execve: replaceable ? vi.fn(ended("replaced")) : undefined,
    exit: vi.fn(ended("exit")),
  };
  return { self: self as typeof self & ExitingProcess, order };
}

describe.skipIf(process.platform === "win32")("ending a stopped process", () => {
  it("replaces the process while a name lookup is pending, after its exit handlers", () => {
    const { self, order } = exiting(["TCPSocketWrap", "GetAddrInfoReqWrap"]);
    expect(() => exitStoppedProcess(7, self)).toThrow("replaced");
    expect(order).toEqual(["exit handlers 7", "replaced"]);
    expect(self.execve).toHaveBeenCalledWith("/bin/sh", ["sh", "-c", "exit 7"], {});
  });

  it.each([
    ["no lookup is pending", ["TCPSocketWrap"], true],
    ["a file operation is pending too", ["GetAddrInfoReqWrap", "FSReqPromise"], true],
    ["the system cannot replace a process", ["GetAddrInfoReqWrap"], false],
  ])("exits the ordinary way when %s", (_name, active, replaceable) => {
    const { self, order } = exiting(active, replaceable);
    expect(() => exitStoppedProcess(3, self)).toThrow("exit");
    expect(order).toEqual(["exit"]);
    expect(self.exit).toHaveBeenCalledWith(3);
  });
});

describe.skipIf(process.platform === "win32")("a process with a blocked thread", () => {
  const directory = mkdtempSync(join(tmpdir(), "omnesis-exit-"));
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("ends at once with its exit code, even when its own program was removed", async () => {
    // Opening a pipe nobody writes to blocks a pool thread for good, as a lookup does for a while.
    const pipe = join(directory, "pipe");
    execFileSync("mkfifo", [pipe]);
    const module = fileURLToPath(new URL("./stopped-process-exit.ts", import.meta.url));
    const program = join(directory, "node");
    copyFileSync(process.execPath, program);
    const script = `
      import { open, rmSync, writeSync } from "node:fs";
      const { exitStoppedProcess } = await import(${JSON.stringify(module)});
      // Write before execve replaces the process, independent of terminal colors.
      process.on("exit", (code) => writeSync(1, "exit handlers " + code + "\\n"));
      open(${JSON.stringify(pipe)}, "r", () => {});
      process.getActiveResourcesInfo = () => ["GetAddrInfoReqWrap"];
      rmSync(process.execPath);
      setTimeout(() => exitStoppedProcess(7), 200);
    `;
    const child = spawn(program, ["--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 15_000,
      killSignal: "SIGKILL",
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk));
    const [code, signal] = (await once(child, "close")) as [number | null, string | null];
    expect({ code, signal }).toEqual({ code: 7, signal: null });
    expect(output).toBe("exit handlers 7\n");
  }, 20_000);
});
