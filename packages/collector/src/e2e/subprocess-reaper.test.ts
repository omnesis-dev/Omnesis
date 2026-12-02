// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WindowsProcessTree, killWindowsProcessTree } from "@omnesis/core";
import {
  killSubprocessGroup,
  liveGroupCountForTest,
  registerSubprocessGroup,
  unregisterSubprocessGroup,
} from "./subprocess-reaper.js";
import { processGroupMembers } from "./process-group-members.js";

const parentControlUrl = new URL("../../../core/src/parent-shutdown.ts", import.meta.url).href;

/** True iff `pid` is still alive (signal 0 probes without delivering). */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // ESRCH = gone; EPERM = alive but not ours (won't happen here).
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitUntil(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return pred();
}

describe("subprocess-reaper", () => {
  let dir: string;
  // Tracked so afterEach can guarantee no leak even if the test fails midway.
  let parentPid: number | undefined;
  let grandchildPid: number | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-reaper-"));
    parentPid = undefined;
    grandchildPid = undefined;
  });
  afterEach(() => {
    for (const target of [parentPid, grandchildPid]) {
      if (typeof target !== "number") continue;
      try {
        process.kill(-target, "SIGKILL"); // group
      } catch {
        /* gone */
      }
      try {
        process.kill(target, "SIGKILL"); // bare pid (parent isn't detached)
      } catch {
        /* gone */
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("joins concurrent teardown requests before releasing the owned process", async () => {
    const child = spawn(
      process.execPath,
      ["-e", "process.send('ready'); setInterval(() => {}, 1000)"],
      {
        detached: true,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    parentPid = child.pid;
    await new Promise<void>((resolve, reject) => {
      child.once("message", () => resolve());
      child.once("error", reject);
    });
    await registerSubprocessGroup(child);
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    const first = killSubprocessGroup(child);
    const second = killSubprocessGroup(child);
    expect(second).toBe(first);
    await Promise.all([first, second, exited]);
    expect(isAlive(child.pid!)).toBe(false);
    expect(liveGroupCountForTest()).toBe(0);
    parentPid = undefined;
  });

  it("reaps a detached child group when the runner is SIGTERM'd before cleanup", async () => {
    // A fixture process that mirrors what a harness does: register a
    // detached, long-lived grandchild and then idle. When this fixture is
    // SIGTERM'd (as `timeout` does to the e2e runner), the reaper's signal
    // handler must kill the grandchild's group — without it, the grandchild
    // would orphan (the original leak).
    const reaperUrl = pathToFileURL(join(import.meta.dirname, "subprocess-reaper.ts")).href;
    const fixture = join(dir, "fixture.mts");
    writeFileSync(
      fixture,
      [
        `import { registerSubprocessGroup } from ${JSON.stringify(reaperUrl)};`,
        `import { spawn } from "node:child_process";`,
        // Detached grandchild that never exits on its own.
        `const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], { detached: true, stdio: "ignore" });`,
        `await registerSubprocessGroup(child);`,
        `process.on('message', (message) => { if (message === 'terminate') process.emit('SIGTERM'); });`,
        `process.stdout.write("CHILD_PID=" + child.pid + "\\n");`,
        // Keep the fixture alive until signalled.
        `setInterval(() => {}, 1e9);`,
      ].join("\n"),
    );

    // Run the fixture as a SINGLE node process with the tsx loader (no
    // `npx`/`tsx` wrapper), replicating tsx's own invocation, so the
    // SIGTERM below reaches the process that runs the reaper directly —
    // exactly as `timeout` SIGTERMs the e2e test runner.
    const repoRoot = join(import.meta.dirname, "../../../..");
    const tsxDist = join(repoRoot, "node_modules", "tsx", "dist");
    const parent = spawn(
      process.execPath,
      [
        "--require",
        join(tsxDist, "preflight.cjs"),
        "--import",
        pathToFileURL(join(tsxDist, "loader.mjs")).href,
        fixture,
      ],
      { cwd: repoRoot, stdio: ["ignore", "pipe", "ignore", "ipc"] },
    );
    parentPid = parent.pid;

    // Read the grandchild PID the fixture prints.
    let buf = "";
    const childPid = await new Promise<number>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("fixture never reported a child pid")), 20000);
      parent.stdout!.on("data", (d: Buffer) => {
        buf += d.toString();
        const m = buf.match(/CHILD_PID=(\d+)/);
        if (m) {
          clearTimeout(t);
          resolve(Number(m[1]));
        }
      });
      parent.on("exit", () => {
        clearTimeout(t);
        reject(new Error("fixture exited before reporting a child pid"));
      });
    });

    grandchildPid = childPid;
    expect(isAlive(childPid)).toBe(true);

    // Kill the runner the way `timeout` would — SIGTERM, no stop() call.
    // Windows process.kill forcibly terminates Node without running handlers;
    // use its inherited control channel to exercise the same reaper handler.
    if (process.platform === "win32") parent.send!("terminate");
    else parent.kill("SIGTERM");

    // The reaper must take the grandchild down with it.
    const died = await waitUntil(() => !isAlive(childPid), 10000);
    if (!died) {
      try {
        process.kill(-childPid, "SIGKILL");
      } catch {
        /* cleanup best-effort */
      }
    }
    expect(died).toBe(true);
  }, 30000);
});

describe("killSubprocessGroup", () => {
  const spawned: ChildProcess[] = [];

  afterEach(async () => {
    for (const child of spawned.splice(0))
      await killSubprocessGroup(child, { initialSignal: "SIGKILL" });
  });

  /** A detached child that traps SIGTERM and refuses to die — stands in for a
   *  gateway wedged in a long native call, which never runs its TERM handler.
   *
   *  It announces READY *after* installing the handler, and callers must await
   *  that: signalling before the handler is installed kills the fixture via
   *  SIGTERM's default action, which silently turns these tests green without
   *  ever exercising the SIGKILL escalation they exist to cover. */
  async function spawnTermIgnoringChild(): Promise<ReturnType<typeof spawn>> {
    const proc = spawn(
      process.execPath,
      [
        "-e",
        "process.on('SIGTERM', () => {}); process.on('message', () => {}); console.log('READY'); setInterval(() => {}, 1000);",
      ],
      { detached: true, stdio: ["ignore", "pipe", "ignore", "ipc"] },
    );
    spawned.push(proc);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("fixture never signalled READY")), 5000);
      proc.stdout!.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes("READY")) {
          clearTimeout(t);
          resolve();
        }
      });
      proc.once("exit", () => {
        clearTimeout(t);
        reject(new Error("fixture exited before signalling READY"));
      });
    });
    return proc;
  }

  it("escalates to SIGKILL when the child ignores SIGTERM", async () => {
    const proc = await spawnTermIgnoringChild();
    await registerSubprocessGroup(proc);
    const pid = proc.pid!;
    await waitUntil(() => isAlive(pid), 2000);

    await killSubprocessGroup(proc, { termGraceMs: 300, killGraceMs: 3000 });

    expect(isAlive(pid)).toBe(false);
    expect(liveGroupCountForTest()).toBe(0);
  }, 15000);

  it("can ask a foreground harness to stop cleanly with SIGINT", async () => {
    const proc = spawn(
      process.execPath,
      [
        "-e",
        `import(${JSON.stringify(parentControlUrl)}).then(({ installParentShutdownHandler }) => { installParentShutdownHandler(() => process.exit(0)); process.on('SIGINT', () => process.exit(0)); console.log('READY'); setInterval(() => {}, 1000); });`,
      ],
      { detached: true, stdio: ["ignore", "pipe", "ignore", "ipc"] },
    );
    spawned.push(proc);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("fixture never signalled READY")), 5000);
      proc.stdout!.on("data", (chunk: Buffer) => {
        if (!chunk.toString().includes("READY")) return;
        clearTimeout(timer);
        resolve();
      });
      proc.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("fixture exited before signalling READY"));
      });
    });
    await registerSubprocessGroup(proc);

    await killSubprocessGroup(proc, {
      initialSignal: "SIGINT",
      termGraceMs: 3_000,
      killGraceMs: 3_000,
    });

    expect(proc.exitCode).toBe(0);
    expect(proc.signalCode).toBeNull();
    expect(liveGroupCountForTest()).toBe(0);
  }, 15000);

  it("kills a stubborn descendant after the group leader stops cleanly", async () => {
    const descendantProgram = [
      "process.on('SIGINT', () => {});",
      "process.on('SIGTERM', () => {});",
      "console.log('READY');",
      "setInterval(() => {}, 1000);",
    ].join("");
    const leaderProgram = [
      "const { spawn } = require('node:child_process');",
      `void import(${JSON.stringify(parentControlUrl)}).then(({ installParentShutdownHandler }) => { installParentShutdownHandler(() => process.exit(0));`,
      `const child = spawn(process.execPath, ['-e', ${JSON.stringify(descendantProgram)}], { stdio: ['ignore', 'pipe', 'ignore'] });`,
      "child.stdout.once('data', () => console.log('DESCENDANT_PID=' + child.pid));",
      "process.on('SIGINT', () => process.exit(0));",
      "process.on('SIGTERM', () => process.exit(0));",
      "setInterval(() => {}, 1000);",
      "});",
    ].join("");
    const proc = spawn(process.execPath, ["-e", leaderProgram], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore", "ipc"],
    });
    spawned.push(proc);
    const descendantPid = await new Promise<number>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("fixture descendant was not ready")), 5000);
      proc.stdout!.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const match = output.match(/DESCENDANT_PID=(\d+)/u);
        if (!match) return;
        clearTimeout(timer);
        resolve(Number(match[1]));
      });
      proc.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("fixture leader exited before its descendant was ready"));
      });
    });
    await registerSubprocessGroup(proc);

    await killSubprocessGroup(proc, {
      initialSignal: "SIGINT",
      termGraceMs: 300,
      killGraceMs: 3_000,
    });

    expect(proc.exitCode).toBe(0);
    expect(await waitUntil(() => !isAlive(descendantPid), 3_000)).toBe(true);
    expect(liveGroupCountForTest()).toBe(0);
  }, 15_000);

  it("reaps descendants and untracks the group when its leader exits first", async () => {
    const descendantProgram = [
      "process.on('SIGINT', () => {});",
      "process.on('SIGTERM', () => {});",
      "console.log('READY');",
      "setInterval(() => {}, 1000);",
    ].join("");
    const leaderProgram = [
      "const { spawn } = require('node:child_process');",
      `const child = spawn(process.execPath, ['-e', ${JSON.stringify(descendantProgram)}], { stdio: ['ignore', 'pipe', 'ignore'] });`,
      "child.stdout.once('data', () => console.log('DESCENDANT_PID=' + child.pid));",
      "process.on('message', (message) => { if (message === 'release') process.exit(0); });",
      "setInterval(() => {}, 1000);",
    ].join("");
    const proc = spawn(process.execPath, ["-e", leaderProgram], {
      detached: true,
      stdio: ["ignore", "pipe", "ignore", "ipc"],
    });
    spawned.push(proc);
    const descendantPid = await new Promise<number>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("fixture descendant was not ready")), 5000);
      proc.stdout!.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const match = output.match(/DESCENDANT_PID=(\d+)/u);
        if (!match) return;
        clearTimeout(timer);
        resolve(Number(match[1]));
      });
      proc.once("error", reject);
    });

    await registerSubprocessGroup(proc);
    proc.send!("release");

    expect(await waitUntil(() => !isAlive(descendantPid), 3_000)).toBe(true);
    expect(await waitUntil(() => liveGroupCountForTest() === 0, 3_000)).toBe(true);
  }, 15_000);

  it("keeps the group registered until the child is confirmed dead", async () => {
    // Regression: teardown used to untrack the group *before* signalling, then
    // await an exit that could never come. A hook timing out in that window
    // left a live gateway that the exit/signal reaper no longer knew about —
    // teardown had disarmed the net it depends on.
    const proc = await spawnTermIgnoringChild();
    await registerSubprocessGroup(proc);
    expect(liveGroupCountForTest()).toBe(1);

    const pending = killSubprocessGroup(proc, { termGraceMs: 1500, killGraceMs: 3000 });

    // Mid-teardown, while the child is stubbornly alive: still tracked, so a
    // runner dying right now would still sweep it.
    await new Promise((r) => setTimeout(r, 400));
    expect(liveGroupCountForTest()).toBe(1);

    await pending;
    expect(liveGroupCountForTest()).toBe(0);
  }, 15000);

  it("untracks and returns promptly for an already-dead child", async () => {
    const proc = await spawnTermIgnoringChild();
    await registerSubprocessGroup(proc);
    const pid = proc.pid!;
    if (process.platform === "win32") await killWindowsProcessTree(pid);
    else process.kill(-pid, "SIGKILL");
    await waitUntil(() => !isAlive(pid), 5000);

    await killSubprocessGroup(proc, { termGraceMs: 5000, killGraceMs: 5000 });

    expect(liveGroupCountForTest()).toBe(0);
  }, 15000);

  it("fails and keeps an unresponsive group registered after the final wait times out", async () => {
    const fakePid = 2_000_000_000;
    const proc = new EventEmitter() as ChildProcess;
    Object.assign(proc, {
      pid: fakePid,
      exitCode: null,
      signalCode: null,
      kill: () => false,
    });
    let treeAlive = true;
    if (process.platform === "win32") {
      vi.spyOn(WindowsProcessTree.prototype, "refresh").mockResolvedValue();
      vi.spyOn(WindowsProcessTree.prototype, "kill").mockResolvedValue();
      vi.spyOn(WindowsProcessTree.prototype, "alive", "get").mockImplementation(() => treeAlive);
    }
    await registerSubprocessGroup(proc);
    const processKill = vi.spyOn(process, "kill").mockImplementation(() => true);

    try {
      await expect(killSubprocessGroup(proc, { termGraceMs: 1, killGraceMs: 1 })).rejects.toThrow(
        `subprocess group ${fakePid} survived SIGTERM and SIGKILL`,
      );
      expect(liveGroupCountForTest()).toBe(1);
    } finally {
      processKill.mockRestore();
      treeAlive = false;
      proc.emit("exit", null, "SIGKILL");
      await waitUntil(() => liveGroupCountForTest() === 0, 3_000);
      vi.restoreAllMocks();
    }
    expect(liveGroupCountForTest()).toBe(0);
  });
});

describe.skipIf(process.platform === "win32")(
  "killSubprocessGroup with dead, unreaped members",
  () => {
    const cleanups: (() => void)[] = [];

    afterEach(() => {
      for (const cleanup of cleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          /* already gone */
        }
      }
    });

    /** Members of `pgid` and their states, e.g. `["S"]` or `["Z"]`. */
    function states(pgid: number): string[] {
      return (processGroupMembers(pgid) ?? []).map((member) => member.state[0]!);
    }

    /**
     * What `kill(-pgid, 0)` answers for a group of zombies only: Linux signals
     * a zombie and succeeds; macOS skips zombies and refuses with EPERM. Either
     * way the probe alone does not say the group is gone.
     */
    function expectZombieGroupProbe(pgid: number): void {
      const probe = (): void => {
        process.kill(-pgid, 0);
      };
      if (process.platform === "linux") expect(probe).not.toThrow();
      else if (process.platform === "darwin") expect(probe).toThrow(/EPERM/);
    }

    /** Busy-wait without yielding, so this process's event loop reaps nothing meanwhile. */
    function spinUntil(pred: () => boolean, timeoutMs: number): boolean {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) if (pred()) return true;
      return pred();
    }

    it("treats a group whose members are dead but unreaped by their parent as gone", async () => {
      // The group leader is the child of an intermediary whose event loop is
      // blocked, so it never reaps it: once killed, the leader stays a zombie in
      // its process group for as long as the intermediary lives — the position
      // an orphan is in while init or a subreaper has not reaped it yet.
      const intermediary = spawn(
        process.execPath,
        [
          "-e",
          [
            "const { spawn } = require('node:child_process');",
            "const leader = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });",
            "require('node:fs').writeSync(1, `${leader.pid}\\n`);",
            "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);",
          ].join(" "),
        ],
        { stdio: ["ignore", "pipe", "ignore"] },
      );
      cleanups.push(() => intermediary.kill("SIGKILL"));
      const pgid = await new Promise<number>((resolve, reject) => {
        let out = "";
        intermediary.stdout!.on("data", (chunk: Buffer) => {
          out += chunk.toString();
          const match = /^(\d+)\n/.exec(out);
          if (match) resolve(Number(match[1]));
        });
        intermediary.once("exit", () => reject(new Error("intermediary exited early")));
      });
      cleanups.unshift(() => process.kill(-pgid, "SIGKILL"));
      expect(await waitUntil(() => /^[RS]$/.test(states(pgid).join("")), 5_000)).toBe(true);

      // Stands in for the ChildProcess: the reaper only sees the group's id.
      const group = new EventEmitter() as ChildProcess;
      Object.assign(group, { pid: pgid, exitCode: null, signalCode: null, kill: () => false });
      await registerSubprocessGroup(group);
      cleanups.unshift(() => unregisterSubprocessGroup(group));

      await killSubprocessGroup(group, { termGraceMs: 2_000, killGraceMs: 2_000 });

      expect(states(pgid)).toEqual(["Z"]);
      expectZombieGroupProbe(pgid);
      group.emit("exit", null, "SIGTERM");
      expect(liveGroupCountForTest()).toBe(0);
    }, 15_000);

    it("does not report a killed leader alive while this process has yet to reap it", async () => {
      const proc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        detached: true,
        stdio: "ignore",
      });
      const pid = proc.pid!;
      cleanups.push(() => process.kill(-pid, "SIGKILL"));
      await registerSubprocessGroup(proc);
      expect(await waitUntil(() => /^[RS]$/.test(states(pid).join("")), 5_000)).toBe(true);

      process.kill(-pid, "SIGKILL");
      // Without yielding, the event loop cannot reap the dead leader: this is a
      // runner too loaded to reach its poll phase before the deadline timer.
      expect(spinUntil(() => states(pid).join("") === "Z", 5_000)).toBe(true);
      expectZombieGroupProbe(pid);
      // No grace at all: every check runs before the loop next polls, as when
      // the deadline timer fires ahead of the reaping on a starved runner.
      await killSubprocessGroup(proc, { termGraceMs: 0, killGraceMs: 0 });

      // Resolving still means the child was reaped and its exit is known.
      expect(proc.signalCode).toBe("SIGKILL");
      expect(isAlive(pid)).toBe(false);
      expect(liveGroupCountForTest()).toBe(0);
    }, 15_000);

    it("still reports a member that is running, naming it and its state", async () => {
      const proc = spawn(
        process.execPath,
        ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
        { detached: true, stdio: "ignore" },
      );
      const pid = proc.pid!;
      cleanups.push(() => process.kill(-pid, "SIGKILL"));
      await registerSubprocessGroup(proc);
      expect(await waitUntil(() => /^[RS]$/.test(states(pid).join("")), 5_000)).toBe(true);

      // Drop the signals so the member outlives SIGKILL; the probe still goes through.
      const realKill = process.kill.bind(process);
      const processKill = vi
        .spyOn(process, "kill")
        .mockImplementation((target: number, signal?: string | number) =>
          signal === 0 || signal === undefined ? realKill(target, 0) : true,
        );
      try {
        const failure = await killSubprocessGroup(proc, {
          termGraceMs: 300,
          killGraceMs: 300,
        }).then(
          () => null,
          (error: Error) => error,
        );
        expect(failure?.message).toMatch(
          new RegExp(
            `subprocess group ${pid} survived SIGTERM and SIGKILL: pid ${pid} \\(\\S+\\) state [RS]`,
          ),
        );
        expect(liveGroupCountForTest()).toBe(1);
      } finally {
        processKill.mockRestore();
      }
      await killSubprocessGroup(proc, { initialSignal: "SIGKILL" });
      expect(liveGroupCountForTest()).toBe(0);
    }, 15_000);

    it("reports a running member alive when the probe is refused with EPERM", async () => {
      // EPERM is what every platform answers when the only running members
      // belong to another user, and what macOS answers for a group of zombies.
      // Only the member listing may tell them apart.
      const proc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        detached: true,
        stdio: "ignore",
      });
      const pid = proc.pid!;
      cleanups.push(() => process.kill(-pid, "SIGKILL"));
      await registerSubprocessGroup(proc);
      expect(await waitUntil(() => /^[RS]$/.test(states(pid).join("")), 5_000)).toBe(true);

      // Every signal to the group is refused, and the fallback to the leader
      // alone is dropped, so the member outlives SIGKILL.
      const processKill = vi.spyOn(process, "kill").mockImplementation((target: number) => {
        if (target !== -pid) return true;
        throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
      });
      const leaderKill = vi.spyOn(proc, "kill").mockReturnValue(true);
      try {
        const failure = await killSubprocessGroup(proc, {
          termGraceMs: 300,
          killGraceMs: 300,
        }).then(
          () => null,
          (error: Error) => error,
        );
        expect(processKill.mock.calls.some(([, signal]) => signal === 0)).toBe(true);
        expect(failure?.message).toMatch(
          new RegExp(
            `subprocess group ${pid} survived SIGTERM and SIGKILL: pid ${pid} .* state [RS]`,
          ),
        );
        expect(liveGroupCountForTest()).toBe(1);
      } finally {
        processKill.mockRestore();
        leaderKill.mockRestore();
      }
      await killSubprocessGroup(proc, { initialSignal: "SIGKILL" });
      expect(liveGroupCountForTest()).toBe(0);
    }, 15_000);
  },
);
