// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { keepDesktopDaemon } from "./background-keeper.js";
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
  return { spawn, sleep: vi.fn(async () => {}), relaunch: vi.fn(async () => {}), now: () => 0 };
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

it("drains the daemon when it is stopped itself", async () => {
  const stop = new AbortController();
  const deps = keeper([]);
  const kept = keepDesktopDaemon(profile, { signal: stop.signal }, deps);
  await vi.waitFor(() => expect(deps.spawn).toHaveBeenCalled());
  stop.abort();
  await kept;
  expect(deps.sleep).not.toHaveBeenCalled();
});
