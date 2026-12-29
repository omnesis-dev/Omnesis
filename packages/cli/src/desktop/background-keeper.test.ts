// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLogFile } from "@omnesis/core";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  awaitDesktopLibrary,
  keepDesktopDaemon,
  runDesktopKeeperEntry,
} from "./background-keeper.js";
import { desktopLogDirectory } from "./environment.js";
import { DesktopLibraryFolderError } from "./generation.js";
import { DESKTOP_CODE_CHANGED_EXIT } from "./installed-runtime.js";
import type { ChildProcess } from "node:child_process";
import type { DesktopProfile } from "./environment.js";

const profile: DesktopProfile = {
  configDir: "/library",
  instance: "desktop-0123456789abcdef",
  secretService: "test",
};
const activation = {
  operationId: "11111111-1111-4111-8111-111111111111",
  attemptId: "22222222-2222-4222-8222-222222222222",
  epoch: null,
};

class Daemon extends EventEmitter {
  connected = true;
  pid = 1;
  readonly kill = vi.fn((_signal: NodeJS.Signals) => {
    this.emit("exit", 0);
    return true;
  });
  send = vi.fn(() => (this.emit("exit", 0), true));
}
function keeper(exits: (number | null)[]) {
  const spawn = vi.fn((_activation?: unknown) => {
    const child = new Daemon();
    const code = exits.shift();
    if (code !== undefined) queueMicrotask(() => child.emit("exit", code));
    return child as unknown as ChildProcess;
  });
  return {
    spawn,
    sleep: vi.fn(async () => {}),
    relaunch: vi.fn(async () => {}),
    recall: vi.fn(async (): Promise<string | null> => null),
    recallCheckMs: 5,
    now: () => 0,
  };
}

it("restarts a failing daemon with a growing wait, and a restore's start only once", async () => {
  const deps = keeper([1, null, 1, 0]);
  await keepDesktopDaemon(profile, { signal: new AbortController().signal, activation }, deps);
  expect(deps.spawn.mock.calls).toEqual([[activation], [undefined], [undefined], [undefined]]);
  expect(deps.sleep.mock.calls.map(([ms]: unknown[]) => ms)).toEqual([1000, 2000, 4000]);
  expect(deps.relaunch).not.toHaveBeenCalled();
});

it("hands over to a keeper from newly installed code", async () => {
  const deps = keeper([DESKTOP_CODE_CHANGED_EXIT]);
  await keepDesktopDaemon(profile, { signal: new AbortController().signal }, deps);
  expect(deps.relaunch).toHaveBeenCalledExactlyOnceWith(profile);
  expect(deps.spawn).toHaveBeenCalledOnce();
});

it("gives up its next attempt when it was recalled meanwhile", async () => {
  const deps = keeper([1, 1, 0]);
  deps.recall.mockResolvedValueOnce("earlier").mockResolvedValueOnce("earlier");
  deps.recall.mockResolvedValueOnce("now");
  await keepDesktopDaemon(profile, { signal: new AbortController().signal }, deps);
  expect(deps.spawn).toHaveBeenCalledTimes(2);
});

it("stops an attempt that is still starting when it was recalled", async () => {
  const deps = keeper([]);
  deps.recall.mockResolvedValueOnce("earlier").mockResolvedValueOnce("earlier");
  deps.recall.mockResolvedValue("now");
  await keepDesktopDaemon(profile, { signal: new AbortController().signal }, deps);
  expect(deps.spawn).toHaveBeenCalledOnce();
  expect(deps.sleep).not.toHaveBeenCalled();
});

it("drains the daemon when it is stopped itself", async () => {
  const stop = new AbortController();
  const deps = keeper([]);
  const kept = keepDesktopDaemon(profile, { signal: stop.signal }, deps);
  await vi.waitFor(() => expect(deps.spawn).toHaveBeenCalled());
  stop.abort();
  await kept;
  expect(deps.sleep).not.toHaveBeenCalled();
});

it("keeps the background log when a login starts it without one", async () => {
  const home = mkdtempSync(join(tmpdir(), "omnesis-keeper-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("LOCALAPPDATA", home);
  vi.stubEnv("OMNESIS_LOG_FILE", undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    setLogFile(null);
    rmSync(home, { recursive: true, force: true });
  });
  const log = join(desktopLogDirectory(), "background.log");
  const inherited: unknown[] = [];
  const deps = keeper([1, 0]);
  deps.sleep.mockImplementation(async () => void inherited.push(process.env.OMNESIS_LOG_FILE));
  await runDesktopKeeperEntry(() => profile, undefined, deps);
  expect(inherited).toEqual([log]);
  expect(readFileSync(log, "utf8")).toContain("Background service ended (1)");
});

it("waits at login for a library whose disk appears later, and leaves another library alone", async () => {
  const signal = new AbortController().signal;
  const folder = join("disk", "Omnesis Library");
  const away = new DesktopLibraryFolderError("away", folder, "away");
  const back = { ...profile, configDir: join(folder, "Data") };
  const finds = (...results: (DesktopProfile | Error)[]) =>
    vi.fn(() => {
      const next = results.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
  const sleep = vi.fn(async () => {});

  await expect(awaitDesktopLibrary(finds(profile), signal, sleep)).resolves.toBe(profile);
  expect(sleep).not.toHaveBeenCalled();
  await expect(awaitDesktopLibrary(finds(away, away, back), signal, sleep)).resolves.toBe(back);
  expect(sleep).toHaveBeenCalledTimes(2);
  await expect(awaitDesktopLibrary(finds(away, profile), signal, sleep)).resolves.toBeUndefined();
  const other = new DesktopLibraryFolderError("away", join("other", "Omnesis Library"), "away");
  await expect(awaitDesktopLibrary(finds(away, other), signal, sleep)).resolves.toBeUndefined();
  const shared = new DesktopLibraryFolderError("shared", folder, "shared");
  await expect(awaitDesktopLibrary(finds(shared), signal, sleep)).rejects.toBe(shared);
  await expect(
    awaitDesktopLibrary(finds(away), AbortSignal.abort(), sleep),
  ).resolves.toBeUndefined();
});
