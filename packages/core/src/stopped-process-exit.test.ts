// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { exitStoppedProcess, type ExitingProcess } from "./stopped-process-exit.js";

function exiting(active: string[], execve: (() => never) | undefined) {
  const order: string[] = [];
  const ended = (name: string) => (): never => {
    order.push(name);
    throw new Error(name);
  };
  const self = {
    execPath: "/opt/node",
    getActiveResourcesInfo: () => active,
    emit: (event: string, code: number) => order.push(`${event} handlers ${code}`) > 0,
    execve: execve && vi.fn(execve),
    exit: vi.fn(ended("exit")),
  };
  return { self: self as typeof self & ExitingProcess, order, ended };
}

describe("ending a stopped process", () => {
  it("replaces the process while a name lookup is pending, after its exit handlers", () => {
    const { self, order } = exiting(["TCPSocketWrap", "GetAddrInfoReqWrap"], () => {
      throw new Error("replaced");
    });
    expect(() => exitStoppedProcess(7, self)).toThrow("exit");
    expect(order).toEqual(["exit handlers 7", "exit"]);
    expect(self.execve).toHaveBeenCalledWith(
      "/opt/node",
      ["/opt/node", "-e", "process.exit(7)"],
      {},
    );
  });

  it.each([
    ["no lookup is pending", ["TCPSocketWrap"], true],
    ["a file operation is pending too", ["GetAddrInfoReqWrap", "FSReqPromise"], true],
    ["the system cannot replace a process", ["GetAddrInfoReqWrap"], false],
  ])("exits the ordinary way when %s", (_name, active, replaces) => {
    const { self, order, ended } = exiting(active, undefined);
    const execve = vi.fn(ended("replaced"));
    if (replaces) self.execve = execve;
    expect(() => exitStoppedProcess(3, self)).toThrow("exit");
    expect(order).toEqual(["exit"]);
    expect(self.exit).toHaveBeenCalledWith(3);
    expect(execve).not.toHaveBeenCalled();
  });
});

describe.skipIf(process.platform === "win32")("a process with a blocked thread", () => {
  const directory = mkdtempSync(join(tmpdir(), "omnesis-exit-"));
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it("ends at once with its exit code and process id", async () => {
    // Opening a pipe nobody writes to blocks a pool thread for good, as a lookup does for a while.
    const pipe = join(directory, "pipe");
    execFileSync("mkfifo", [pipe]);
    const module = fileURLToPath(new URL("./stopped-process-exit.ts", import.meta.url));
    const script = `
      import { open } from "node:fs";
      const { exitStoppedProcess } = await import(${JSON.stringify(module)});
      process.on("exit", (code) => console.log("exit handlers", code));
      open(${JSON.stringify(pipe)}, "r", () => {});
      process.getActiveResourcesInfo = () => ["GetAddrInfoReqWrap"];
      setTimeout(() => exitStoppedProcess(7), 200);
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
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
