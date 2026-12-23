// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
  memberStillActingOnKill,
  processGroupMembers,
  statusShowsKillPending,
  type ProcessGroupMember,
} from "./process-group-members.js";

function status(sigPnd: string, shdPnd: string): string {
  return [
    "Name:\tMainThread",
    "State:\tR (running)",
    `SigPnd:\t${sigPnd}`,
    `ShdPnd:\t${shdPnd}`,
    "SigBlk:\t0000000000000100",
    "SigIgn:\t0000000001001000",
    "SigCgt:\t0000000188004602",
    "",
  ].join("\n");
}

describe("statusShowsKillPending", () => {
  it("reads SIGKILL (bit 8) from the thread's or the process's pending set", () => {
    expect(statusShowsKillPending(status("0000000000000100", "0000000000000000"))).toBe(true);
    expect(statusShowsKillPending(status("0000000000000000", "0000000000000100"))).toBe(true);
    expect(statusShowsKillPending(status("0000000000004102", "0000000000000000"))).toBe(true);
  });

  it("ignores other pending signals and the blocked set", () => {
    // SIGHUP, SIGTERM and SIGUSR1 pending; SIGKILL's bit appears only in SigBlk.
    expect(statusShowsKillPending(status("0000000000004201", "0000000000000200"))).toBe(false);
    expect(statusShowsKillPending("")).toBe(false);
  });
});

describe("memberStillActingOnKill", () => {
  const base: ProcessGroupMember = { pid: 1, ppid: 0, state: "R", command: "MainThread" };

  it("counts a member in disk sleep, with SIGKILL pending, or exiting", () => {
    expect(memberStillActingOnKill({ ...base, state: "D" })).toBe(true);
    expect(memberStillActingOnKill({ ...base, state: "U" })).toBe(true);
    expect(memberStillActingOnKill({ ...base, killPending: true })).toBe(true);
    expect(memberStillActingOnKill({ ...base, state: "S", exiting: true })).toBe(true);
  });

  it("does not count a member running or sleeping with no sign of the kill", () => {
    expect(memberStillActingOnKill(base)).toBe(false);
    expect(memberStillActingOnKill({ ...base, state: "S" })).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("processGroupMembers", () => {
  const pids: number[] = [];

  afterEach(() => {
    for (const pid of pids.splice(0)) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  });

  it("reports a live member as neither exiting nor carrying a pending SIGKILL", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    const pid = child.pid!;
    pids.push(pid);
    let members: ProcessGroupMember[] | null = null;
    for (let i = 0; i < 100 && !members?.length; i++) {
      members = processGroupMembers(pid);
      if (!members?.length) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const leader = members?.find((member) => member.pid === pid);
    expect(leader?.state).toMatch(/^[RS]/);
    expect(leader?.exiting).toBeUndefined();
    expect(leader?.killPending).toBeUndefined();
  });
});
