// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  desktopComponentLog,
  desktopEnvironment,
  desktopLogDirectory,
  desktopProfile,
  initializeDesktopEnvironment,
  isDesktopPrivateLog,
} from "./environment.js";

const homes: string[] = [];
const home = () => {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-desktop-env-"));
  homes.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("desktop private logs", () => {
  it("accepts only the named logs directly inside the private log directory", () => {
    const user = home();
    const dir = desktopLogDirectory(user);
    expect(isDesktopPrivateLog(join(dir, "bridge.log"), user)).toBe(true);
    expect(isDesktopPrivateLog(join(dir, "background.log"), user)).toBe(true);
    expect(isDesktopPrivateLog(join(dir, "other.log"), user)).toBe(false);
    expect(isDesktopPrivateLog(join(dir, "nested", "bridge.log"), user)).toBe(false);
    expect(isDesktopPrivateLog(join(user, ".config", "omnesis", "gateway.log"), user)).toBe(false);
    expect(isDesktopPrivateLog(undefined, user)).toBe(false);
  });

  it("keeps the native app's private log and drops any other inherited log path", () => {
    const user = home();
    const log = join(desktopLogDirectory(user), "background.log");
    const kept: NodeJS.ProcessEnv = { OMNESIS_LOG_FILE: log, OMNESIS_TOKEN: "invented" };
    initializeDesktopEnvironment(kept, user);
    expect(kept.OMNESIS_LOG_FILE).toBe(log);
    expect(kept.OMNESIS_TOKEN).toBeUndefined();

    const dropped: NodeJS.ProcessEnv = { OMNESIS_LOG_FILE: join(user, "headless.log") };
    initializeDesktopEnvironment(dropped, user);
    expect(dropped.OMNESIS_LOG_FILE).toBeUndefined();
  });

  it("gives each supervised component its own file beside the supervisor's private log", () => {
    const user = home();
    const dir = desktopLogDirectory(user);
    expect(
      desktopComponentLog("gateway", { OMNESIS_LOG_FILE: join(dir, "background.log") }, user),
    ).toEqual({
      OMNESIS_LOG_FILE: join(dir, "gateway.log"),
    });
    expect(
      desktopComponentLog("collector", { OMNESIS_LOG_FILE: join(user, "elsewhere.log") }, user),
    ).toEqual({});
    expect(desktopComponentLog("collector", {}, user)).toEqual({});
  });
});

describe("desktop child environment", () => {
  it("keeps ordinary children on loopback without inheriting LAN authority", () => {
    const env = desktopEnvironment(desktopProfile(home()), {
      OMNESIS_MDNS_DISABLE: "0",
      OMNESIS_DESKTOP_LAN: "1",
    });
    expect(env.OMNESIS_DESKTOP_LAN).toBeUndefined();
    expect(env.OMNESIS_BIND).toBe("127.0.0.1");
    expect(env.OMNESIS_MDNS_DISABLE).toBe("1");
  });
});
