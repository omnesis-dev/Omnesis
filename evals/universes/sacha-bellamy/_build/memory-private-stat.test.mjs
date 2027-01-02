// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, describe, expect, it } from "vitest";
import { callerOwns, modeLacks } from "../../../brain-life/private-stat.mts";

const platform = Object.getOwnPropertyDescriptor(process, "platform");
const getuid = Object.getOwnPropertyDescriptor(process, "getuid");
const on = (name) => Object.defineProperty(process, "platform", { ...platform, value: name });
// Windows has no getuid, so the POSIX cases supply their own on every host.
const uid = (value) =>
  Object.defineProperty(process, "getuid", { configurable: true, value: () => value });
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  if (getuid) Object.defineProperty(process, "getuid", getuid);
  else delete process.getuid;
});

describe.each(["linux", "darwin"])("private scratch on %s", (name) => {
  it("is owned by this user and closed to group and others", () => {
    on(name);
    uid(501);
    expect(callerOwns({ uid: 501, mode: 0o40700 })).toBe(true);
    expect(callerOwns({ uid: 501n, mode: 0o40700n })).toBe(true);
    expect(callerOwns({ uid: 0, mode: 0o40700 })).toBe(false);
    expect(modeLacks({ uid: 501, mode: 0o40700 }, 0o077)).toBe(true);
    expect(modeLacks({ uid: 501, mode: 0o40750 }, 0o077)).toBe(false);
    expect(modeLacks({ uid: 501n, mode: 0o100604n }, 0o077)).toBe(false);
    expect(modeLacks({ uid: 501, mode: 0o100744 }, 0o022)).toBe(true);
    expect(modeLacks({ uid: 501, mode: 0o100764 }, 0o022)).toBe(false);
  });
});

describe("private scratch on Windows", () => {
  it("leaves ownership and mode to the profile's ACL, which stat does not report", () => {
    on("win32");
    // What Windows reports for every entry: no owner uid and wide mode bits.
    const entry = { uid: 0, mode: 0o100666 };
    expect(callerOwns(entry)).toBe(true);
    expect(modeLacks(entry, 0o077)).toBe(true);
    expect(modeLacks(entry, 0o022)).toBe(true);
  });
});
