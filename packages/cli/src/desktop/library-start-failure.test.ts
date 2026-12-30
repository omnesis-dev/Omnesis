// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { chmod, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { startDesktopDaemonControl } from "./daemon-control.js";
import { desktopProfile } from "./environment.js";
import { desktopLibraryStartFailure } from "./library-start-failure.js";
import type { StartFailure } from "@omnesis/core";

const posixUser = process.platform !== "win32" && process.getuid?.() !== 0;
const signal = () => new AbortController().signal;
let home: string;
let control: Awaited<ReturnType<typeof startDesktopDaemonControl>> | undefined;
beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-start-failure-")));
  await mkdir(join(desktopProfile(home).configDir, "runtime-owner"), {
    recursive: true,
    mode: 0o700,
  });
});
afterEach(async () => {
  await control?.close();
  control = undefined;
  await chmod(desktopProfile(home).configDir, 0o700);
  await rm(home, { recursive: true, force: true });
});

// The suite runs the macOS rules, whose control endpoint is a Unix socket.
test.skipIf(process.platform === "win32")(
  "passes on what the service says stopped the library, until a start succeeds",
  async () => {
    const profile = desktopProfile(home);
    expect(await desktopLibraryStartFailure(profile, signal())).toBeUndefined();
    let failure: StartFailure | undefined = "damaged";
    control = await startDesktopDaemonControl(profile, {
      stop: () => {},
      drained: Promise.resolve(),
      startFailure: () => failure,
    });
    expect(await desktopLibraryStartFailure(profile, signal())).toBe("damaged");
    failure = undefined;
    expect(await desktopLibraryStartFailure(profile, signal())).toBeUndefined();
  },
);

test.runIf(posixUser)("recognizes a library folder it may not write to", async () => {
  const profile = desktopProfile(home);
  await chmod(profile.configDir, 0o500);
  expect(await desktopLibraryStartFailure(profile, signal())).toBe("forbidden");
});
