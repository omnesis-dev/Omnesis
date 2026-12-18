// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { desktopRuntimeHost } from "../test-fixtures/desktop-platform.js";
import { hasCommandLineSetup } from "./coordinator-runtime.js";
import { withDesktopInstallLease } from "./bootstrap.js";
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

describe("desktop setup hints", () => {
  it.each(["omnesis.db", "collector-token", "headless-setup.json"])(
    "recognizes a regular %s in the default profile",
    async (file) => {
      const user = home();
      const root = join(user, ".config", "omnesis");
      expect(await hasCommandLineSetup(user)).toBe(false);
      expect(existsSync(root)).toBe(false);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, "omnesis.json"), "invalid");
      expect(await hasCommandLineSetup(user)).toBe(false);
      writeFileSync(join(root, file), "invented");
      expect(await hasCommandLineSetup(user)).toBe(true);
    },
  );
  it.skipIf(process.platform === "win32")("ignores aliases to another installation", async () => {
    const user = home();
    const config = join(user, ".config");
    const root = join(config, "omnesis");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(user, "omnesis.db"), "invented");
    symlinkSync(join(user, "omnesis.db"), join(root, "omnesis.db"));
    expect(await hasCommandLineSetup(user)).toBe(false);
    renameSync(root, join(user, "previous"));
    symlinkSync(user, root);
    expect(await hasCommandLineSetup(user)).toBe(false);
  });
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

// Desktop runtime suite: the library record and its folders rest on POSIX owner
// and mode bits, so it is reported as skipped outside DESKTOP_RUNTIME_PLATFORMS.
describe.runIf(desktopRuntimeHost)("desktop library location", () => {
  it("routes every child to the selected profile and refuses a missing or substituted disk", async () => {
    const user = realpathSync(home());
    const local = desktopProfile(user);
    const path = join(user, "Test Volume", "Omnesis Library");
    const record = { version: 1, path, id: randomUUID() };
    mkdirSync(local.configDir, { recursive: true, mode: 0o700 });
    mkdirSync(path, { recursive: true, mode: 0o700 });
    for (const file of [
      join(local.configDir, "library-location.json"),
      join(path, "identity.json"),
    ]) {
      writeFileSync(file, JSON.stringify(record), { mode: 0o600 });
    }
    const profile = initializeDesktopEnvironment({}, user);
    expect(profile.configDir).toBe(join(path, "Data"));
    expect(profile.instance).not.toBe(local.instance);
    expect(Object.keys(profile).sort()).toEqual(["configDir", "instance", "secretService"]);
    expect(desktopEnvironment(profile).OMNESIS_CONFIG_DIR).toBe(profile.configDir);
    renameSync(path, join(user, "Detached"));
    expect(() => desktopProfile(user)).toThrow();
    await expect(
      withDesktopInstallLease(profile, new AbortController().signal, () => Promise.resolve(true)),
    ).rejects.toThrow();
    expect(existsSync(path)).toBe(false);
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, "identity.json"), JSON.stringify({ ...record, id: randomUUID() }), {
      mode: 0o600,
    });
    expect(() => desktopProfile(user)).toThrow();
    writeFileSync(join(local.configDir, "library-location.json"), "null");
    expect(() => desktopProfile(user)).toThrow();
  });
});
