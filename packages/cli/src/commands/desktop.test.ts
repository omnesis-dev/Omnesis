// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { runCommand } from "citty";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
const profile = { instance: "desktop-invented" };
vi.mock("../desktop/environment.js", () => ({ desktopProfile: () => profile }));
vi.mock("../desktop/daemon-control.js", () => ({
  stopDesktopDaemon: vi.fn(async (stopped: unknown) => {
    expect(stopped).toBe(profile);
    calls.push("stop");
    return true;
  }),
}));
vi.mock("../desktop/background-service.js", () => ({
  desktopBackgroundService: async () => ({
    start: async (started: unknown) => {
      expect(started).toBe(profile);
      calls.push("start");
    },
  }),
  unregisterDesktopBackgroundService: async () => {
    calls.push("forget login");
  },
}));

const { desktopCommand } = await import("./desktop.js");
const run = (...rawArgs: string[]) => runCommand(desktopCommand, { rawArgs });

describe("the commands an installer runs", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("stops the library before an update, which leaves its start at login", async () => {
    await run("system-stop");
    expect(calls).toEqual(["stop"]);
  });

  it("also forgets the start at login before the application is removed", async () => {
    await run("system-stop", "--forget-login");
    expect(calls).toEqual(["forget login", "stop"]);
  });

  it("starts the library again after an update", async () => {
    await run("system-start");
    expect(calls).toEqual(["start"]);
  });
});
