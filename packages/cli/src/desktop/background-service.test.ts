// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SystemdDesktopService,
  WindowsDesktopService,
  desktopBackgroundService,
  desktopKeeperRecall,
  desktopSystemdUnit,
  cancelDesktopKeepers,
  windowsLoginCommand,
} from "./background-service.js";
import type { ExecRunner } from "../service/supervisor.js";
import type { DesktopProfile } from "./environment.js";

const profile: DesktopProfile = {
  configDir: "/library",
  instance: "desktop-0123456789abcdef",
  secretService: "test",
};
const unit = "omnesis-desktop-0123456789abcdef.service";
const activation = {
  operationId: "11111111-1111-4111-8111-111111111111",
  attemptId: "22222222-2222-4222-8222-222222222222",
  epoch: null,
};
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "omnesis-units-"));
  vi.stubEnv("HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it("leaves the background process to the native app on macOS", async () => {
  await expect(desktopBackgroundService()).resolves.toBeNull();
});

describe("systemd", () => {
  function service(states: string[], options: { listening?: boolean; failing?: string } = {}) {
    const calls: string[] = [];
    let start: string | undefined;
    const exec = vi.fn(async (_command: string, args: readonly string[]) => {
      const call = args.slice(1).join(" ");
      calls.push(call);
      if (args[1] === "is-active")
        return { code: 0, stdout: `${states.shift() ?? "inactive"}\n`, stderr: "" };
      if (args[1] === "restart" && existsSync(join(home, `${unit}.start`)))
        start = readFileSync(join(home, `${unit}.start`), "utf8");
      return args[1] === options.failing
        ? { code: 1, stdout: "", stderr: "refused" }
        : { code: 0, stdout: "", stderr: "" };
    }) as unknown as ExecRunner;
    const instance = new SystemdDesktopService({
      exec,
      home,
      listening: async () => options.listening ?? false,
      runtimeDirectory: home,
    });
    return { instance, calls, started: () => start };
  }

  it("runs the daemon under its own name, restarts failures and drains", () => {
    const text = desktopSystemdUnit(
      profile,
      { command: "/opt/omnesis 100%/node", args: ["index.js", "desktop", "daemon"] },
      { XDG_DATA_HOME: "/data", OPENAI_API_KEY: "secret" },
    );
    expect(text).toContain("ConditionPathExists=/opt/omnesis 100%%/node");
    expect(text).toContain("Restart=on-failure");
    expect(text).toContain("KillMode=mixed");
    expect(text).toContain("WantedBy=default.target");
    expect(text).toMatch(/Environment=.*XDG_DATA_HOME=\/data/u);
    expect(text).not.toContain("secret");
  });

  it("installs once, enables and starts", async () => {
    const { instance, calls } = service([]);
    await instance.start(profile);
    expect(calls).toEqual([
      "daemon-reload",
      `enable ${unit}`,
      `is-active ${unit}`,
      `reset-failed ${unit}`,
      `restart ${unit}`,
    ]);
    calls.length = 0;
    await instance.start(profile);
    expect(calls[0]).toBe(`enable ${unit}`);
  });

  it("waits for a stopping daemon, and leaves one that listens alone", async () => {
    const stopping = service(["deactivating", "active", "inactive"]);
    await stopping.instance.start(profile);
    expect(stopping.calls.at(-1)).toBe(`restart ${unit}`);
    const running = service(["active"], { listening: true });
    await running.instance.start(profile);
    expect(running.calls).not.toContain(`restart ${unit}`);
  });

  it("gives up the next attempt of a daemon that keeps failing", async () => {
    for (const [state, stopped] of [
      ["inactive", true],
      ["failed", true],
      ["deactivating", false],
    ] as const) {
      const { instance, calls } = service([state]);
      expect(await instance.cancel(profile)).toBe(stopped);
      expect(calls).toEqual([`stop ${unit}`, `is-active ${unit}`]);
    }
  });

  it("passes a restore's start to one start only", async () => {
    const { instance, started } = service([]);
    await instance.start(profile, activation);
    // systemd reads the file as one quoted value, then splits it as quoted words.
    const value = /^OMNESIS_DESKTOP_START_ARGUMENTS=(".*")\n$/u.exec(started() ?? "")?.[1];
    const words = /^'--restore-start' '([^']+)'$/u.exec(JSON.parse(value!) as string);
    expect(JSON.parse(words![1]!)).toEqual(activation);
    expect(existsSync(join(home, `${unit}.start`))).toBe(false);
  });

  it("removes its unit, and reports a manager that refuses", async () => {
    const { instance, calls } = service([]);
    await instance.unregister(profile);
    expect(calls).toEqual([]);
    await instance.start(profile);
    await instance.unregister(profile);
    expect(calls.slice(-2)).toEqual([`disable --now ${unit}`, "daemon-reload"]);
    expect(existsSync(join(home, ".config/systemd/user", unit))).toBe(false);
    await expect(service([], { failing: "enable" }).instance.start(profile)).rejects.toThrow(
      "enable failed: refused",
    );
  });
});

describe("keepers", () => {
  const library = { ...profile };
  beforeEach(() => {
    library.configDir = home;
  });

  it("are recalled by name, after an attempt already under way was stopped", async () => {
    const signal = new AbortController().signal;
    expect(await desktopKeeperRecall(library)).toBeNull();
    const stop = vi.fn(async () => false);
    expect(await cancelDesktopKeepers(library, signal, stop, 300)).toBe(true);
    const first = await desktopKeeperRecall(library);
    expect(first).toBeTruthy();
    stop.mockClear();
    stop.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await cancelDesktopKeepers(library, signal, stop, 60_000)).toBe(true);
    expect(stop).toHaveBeenCalledTimes(2);
    expect(await desktopKeeperRecall(library)).not.toBe(first);
  });

  it("need no recall without a library", async () => {
    library.configDir = join(home, "absent");
    const stop = vi.fn(async () => false);
    expect(await cancelDesktopKeepers(library, new AbortController().signal, stop)).toBe(true);
    expect(stop).not.toHaveBeenCalled();
    expect(existsSync(library.configDir)).toBe(false);
  });
});

describe("Windows", () => {
  const root = String.raw`C:\Windows`;

  it("starts at login without a console window", () => {
    expect(
      windowsLoginCommand(root, {
        command: String.raw`C:\Omnesis App\node.exe`,
        args: ["index.js", "--keep"],
      }),
    ).toBe(
      String.raw`C:\Windows\System32\conhost.exe --headless "C:\Omnesis App\node.exe" index.js --keep`,
    );
    for (const command of ['C:\\bad"name.exe', `C:\\${"x".repeat(260)}`])
      expect(() => windowsLoginCommand(root, { command, args: [] })).toThrow("path");
  });

  it("starts at login through the installed application's own program", () => {
    const own = String.raw`C:\Omnesis App\runtime\omnesis-background.exe`;
    expect(
      windowsLoginCommand(
        root,
        { command: String.raw`C:\Omnesis App\runtime\node.exe`, args: ["index.js", "--keep"] },
        (path) => path === own,
      ),
    ).toBe(`"${own}"`);
  });

  it("registers for the signed-in user only and forgets again", async () => {
    let registered = false;
    const exec = vi.fn(async (_command: string, args: readonly string[]) => {
      if (args[0] === "query") return { code: registered ? 0 : 1, stdout: "", stderr: "" };
      registered = args[0] === "add";
      return { code: 0, stdout: "", stderr: "" };
    });
    const keeper = vi.fn(async () => {});
    // The checkout's own loader path is longer than a login entry may be.
    const service = new WindowsDesktopService({
      exec: exec as unknown as ExecRunner,
      keeper,
      systemRoot: root,
      command: () => ({ command: String.raw`C:\Omnesis\node.exe`, args: ["index.js"] }),
    });
    await service.start(profile, activation);
    expect(exec.mock.calls[0]![1]).toEqual(
      expect.arrayContaining([
        String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`,
        "Omnesis desktop-0123456789abcdef",
      ]),
    );
    expect(keeper).toHaveBeenCalledExactlyOnceWith(profile, activation);
    await service.unregister(profile);
    await service.unregister(profile);
    expect(exec.mock.calls.filter(([, args]) => args[0] === "delete")).toHaveLength(1);
  });
});
