// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { ownerOnlyMode, persistentIdentity } from "./private-path.js";
import { desktopPlatformFor } from "./index.js";

const linux = desktopPlatformFor("linux");
const windows = desktopPlatformFor("win32");

describe("Linux", () => {
  it("follows absolute XDG folders and ignores relative ones", () => {
    expect(linux.supportDirectory("/home/maya", {})).toBe(
      "/home/maya/.local/share/omnesis-desktop",
    );
    expect(linux.logDirectory("/home/maya", {})).toBe(
      "/home/maya/.local/state/omnesis-desktop/logs",
    );
    const env = { XDG_DATA_HOME: "/data", XDG_STATE_HOME: "state" };
    expect(linux.supportDirectory("/home/maya", env)).toBe("/data/omnesis-desktop");
    expect(linux.settingsDirectory("/home/maya", env)).toBe("/home/maya/.config/omnesis-desktop");
    expect(linux.logDirectory("/home/maya", env)).toBe(
      "/home/maya/.local/state/omnesis-desktop/logs",
    );
  });

  it("listens in the session's runtime folder unless the path is too long for a socket", () => {
    const user = process.getuid?.() ?? "user";
    expect(linux.controlEndpoint("abc", { XDG_RUNTIME_DIR: "/run/test" })).toEqual({
      kind: "socket",
      directory: `/run/test/omnesis-desktop-${user}-abc`,
      path: `/run/test/omnesis-desktop-${user}-abc/control.sock`,
    });
    expect(
      linux.controlEndpoint("abc", { XDG_RUNTIME_DIR: `/${"long/".repeat(30)}` }),
    ).toMatchObject({ directory: `/tmp/omnesis-desktop-${user}-abc` });
  });
});

describe("Windows", () => {
  it("uses the local, non-roaming profile whatever case its variable has", () => {
    const home = String.raw`C:\Users\Maya`;
    expect(windows.supportDirectory(home, {})).toBe(
      String.raw`C:\Users\Maya\AppData\Local\Omnesis Desktop`,
    );
    expect(windows.supportDirectory(home, { LocalAppData: String.raw`D:\Local` })).toBe(
      String.raw`D:\Local\Omnesis Desktop`,
    );
    expect(windows.settingsDirectory(home, {})).toBe(
      String.raw`C:\Users\Maya\AppData\Local\Omnesis Desktop Settings`,
    );
  });
});

it("keeps logs outside the library folder, whose presence means setup has started", () => {
  for (const [platform, home] of [
    [desktopPlatformFor("darwin"), "/Users/maya"],
    [linux, "/home/maya"],
    [windows, String.raw`C:\Users\Maya`],
  ] as const) {
    const support = platform.supportDirectory(home, {});
    const logs = platform.logDirectory(home, {});
    expect(logs.startsWith(`${support}/`) || logs.startsWith(`${support}\\`)).toBe(false);
  }
});

it("names no Mac or Keychain on the other systems", () => {
  for (const message of [
    "Unlock your Mac's Keychain to protect your Omnesis library.",
    "Unlock your Mac's Keychain before connecting this Mac.",
    "Unlock the macOS Keychain to protect your Omnesis library",
    "Stop Omnesis on this Mac and keep its library.",
    "Your local data was erased, but its Keychain cleanup still needs attention.",
  ]) {
    expect(linux.text(message)).not.toMatch(/\bMac\b|macOS|Keychain/u);
    expect(windows.text(message)).not.toMatch(/\bMac\b|macOS|Keychain/u);
    expect(desktopPlatformFor("darwin").text(message)).toBe(message);
  }
});

it("calls the computer what its system calls it", () => {
  const message = "Approve this Mac on the device you already use.";
  expect(linux.text(message)).toBe("Approve this computer on the device you already use.");
  expect(windows.text(message)).toBe("Approve this PC on the device you already use.");
});

it("recognizes a folder after Linux renumbered its volume", () => {
  const before = { dev: 40n, ino: 7n, birthtimeNs: 1_700n };
  const after = { ...before, dev: 41n };
  expect(persistentIdentity(before, true)).toEqual(persistentIdentity(after, true));
  expect(persistentIdentity(before, false)).toEqual({ device: "40", inode: "7" });
  expect(persistentIdentity({ ...before, birthtimeNs: 0n }, true).device).toBe("40");
});

it.skipIf(process.platform === "win32")("reads permission bits where they mean something", () => {
  expect(ownerOnlyMode({ mode: 0o40700 })).toBe(true);
  expect(ownerOnlyMode({ mode: 0o40750n })).toBe(false);
});
