// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { acquireGatewayLock } from "@omnesis/core";
import { afterEach, expect, test as vitestTest } from "vitest";
import { desktopRuntimeHost } from "../test-fixtures/desktop-platform.js";
import { readDesktopInstall, type DesktopInstall } from "./bootstrap.js";
import { desktopCollectorIdentityFiles, setDesktopCollecting } from "./collecting.js";
import { desktopProfile } from "./environment.js";
import { desktopJournalPath } from "./profile.js";

// Desktop runtime suite: reported as skipped outside DESKTOP_RUNTIME_PLATFORMS.
const test = vitestTest.runIf(desktopRuntimeHost);

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function joined(mode: DesktopInstall["mode"] = "joined") {
  // The real path: on macOS the temporary folder sits behind the /var symbolic link.
  const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-desktop-collecting-")));
  roots.push(home);
  const profile = desktopProfile(home);
  await mkdir(join(profile.configDir, "cloud-relay"), { recursive: true, mode: 0o700 });
  const install: DesktopInstall = {
    version: 1,
    owner: "omnesis-desktop",
    mode,
    instance: profile.instance,
    secretService: profile.secretService,
    embedder: null,
    memoryLimitMb: 512,
    phase: "configured",
  };
  await writeFile(desktopJournalPath(profile), JSON.stringify(install), { mode: 0o600 });
  for (const path of desktopCollectorIdentityFiles(profile))
    await writeFile(path, "fictional", { mode: 0o600 });
  await writeFile(join(profile.configDir, "token"), "fictional-app-token", { mode: 0o600 });
  return profile;
}

const exists = (path: string) =>
  readFile(path).then(
    () => true,
    () => false,
  );

test("stopping collecting discards this Mac's collector identity and keeps the app's", async () => {
  const profile = await joined();
  const signal = new AbortController().signal;
  expect(await setDesktopCollecting(profile, false, signal)).toMatchObject({ collect: false });
  expect((await readDesktopInstall(profile))?.collect).toBe(false);
  for (const path of desktopCollectorIdentityFiles(profile)) expect(await exists(path)).toBe(false);
  expect(await exists(join(profile.configDir, "token"))).toBe(true);

  const resumed = await setDesktopCollecting(profile, true, signal);
  expect("collect" in resumed).toBe(false);
  expect(await readDesktopInstall(profile)).not.toHaveProperty("collect");
});

test("the choice waits for a background service that is still leaving", async () => {
  const profile = await joined();
  const owner = join(profile.configDir, "runtime-owner");
  await mkdir(owner, { mode: 0o700 });
  const service = await acquireGatewayLock(owner, { waitMs: 0 });
  let settled = false;
  const change = setDesktopCollecting(profile, false, new AbortController().signal).finally(() => {
    settled = true;
  });
  // stability-ok: a slow runner can only miss a change made too early, never fail.
  await delay(300);
  expect(settled).toBe(false);
  for (const path of desktopCollectorIdentityFiles(profile)) expect(await exists(path)).toBe(true);
  service.release();
  expect(await change).toMatchObject({ collect: false });
  // The service can start again afterwards.
  (await acquireGatewayLock(owner, { waitMs: 0 })).release();
});

test("a library hosted on this Mac always collects", async () => {
  const profile = await joined("home");
  await expect(
    setDesktopCollecting(profile, false, new AbortController().signal),
  ).rejects.toThrow();
  for (const path of desktopCollectorIdentityFiles(profile)) expect(await exists(path)).toBe(true);
});
