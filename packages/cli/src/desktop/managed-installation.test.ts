// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test as vitestTest } from "vitest";
import { MANAGED_INSTALLATION_FILE, managedRefusal, readManagedInstallation } from "@omnesis/core";
import { desktopRuntimeHost } from "../test-fixtures/desktop-platform.js";
import {
  DESKTOP_MANAGER,
  DESKTOP_MANAGER_ID,
  declareDesktopManagedDevices,
  ensureDesktopJoinedManagedInstallation,
  ensureDesktopManagedInstallation,
} from "./managed-installation.js";
import type { DesktopProfile } from "./environment.js";

// Desktop runtime suite: reported as skipped outside DESKTOP_RUNTIME_PLATFORMS.
const test = vitestTest.runIf(desktopRuntimeHost);

const dirs: string[] = [];
function profile(): DesktopProfile {
  const configDir = mkdtempSync(join(tmpdir(), "omnesis-desktop-managed-"));
  dirs.push(configDir);
  return { configDir, instance: "fictional-instance", secretService: "fictional-service" };
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const devices = {
  appDeviceId: "00000000-0000-4000-8000-000000000005",
  collectorDeviceId: "00000000-0000-4000-8000-000000000004",
};

test("before the gateway starts, the app owns the account link and the runtime", async () => {
  const p = profile();
  await ensureDesktopManagedInstallation(p);
  const read = readManagedInstallation(p.configDir);
  expect(read).toEqual({
    state: "declared",
    declaration: {
      version: 1,
      managerId: "omnesis-desktop",
      by: DESKTOP_MANAGER,
      owns: [{ kind: "account-link" }, { kind: "runtime" }],
    },
  });
  expect(statSync(join(p.configDir, MANAGED_INSTALLATION_FILE)).mode & 0o777).toBe(0o600);
});

test("naming the app's devices protects both, and a restart before they are known keeps them", async () => {
  const p = profile();
  await declareDesktopManagedDevices(p, devices);
  await ensureDesktopManagedInstallation(p);
  const read = readManagedInstallation(p.configDir);
  if (read.state !== "declared") throw new Error(read.state);
  for (const deviceId of [devices.appDeviceId, devices.collectorDeviceId])
    expect(managedRefusal(read.declaration, { action: "device.revoke", deviceId })).toBeDefined();
  expect(managedRefusal(read.declaration, { action: "account.unlink" })).toBeDefined();
  expect(managedRefusal(read.declaration, { action: "runtime.update" })).toBeDefined();
  expect(
    managedRefusal(read.declaration, { action: "device.revoke", deviceId: "another-device" }),
  ).toBeUndefined();
});

test("an unchanged declaration is not rewritten, and a damaged one is replaced", async () => {
  const p = profile();
  const path = join(p.configDir, MANAGED_INSTALLATION_FILE);
  await declareDesktopManagedDevices(p, devices);
  const before = statSync(path).mtimeMs;
  const reviewed = statSync(p.configDir, { bigint: true }).ctimeNs;
  await declareDesktopManagedDevices(p, devices);
  expect(statSync(path).mtimeMs).toBe(before);
  expect(statSync(p.configDir, { bigint: true }).ctimeNs).toBe(reviewed);

  writeFileSync(path, "{");
  await ensureDesktopManagedInstallation(p);
  expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
    managerId: DESKTOP_MANAGER_ID,
    by: DESKTOP_MANAGER,
  });
});

test("another program's declaration is replaced by the app's own", async () => {
  const p = profile();
  const path = join(p.configDir, MANAGED_INSTALLATION_FILE);
  writeFileSync(
    path,
    JSON.stringify({ version: 1, by: DESKTOP_MANAGER, owns: [{ kind: "config", key: "locale" }] }),
  );
  await ensureDesktopManagedInstallation(p);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    version: 1,
    managerId: DESKTOP_MANAGER_ID,
    by: DESKTOP_MANAGER,
    owns: [{ kind: "account-link" }, { kind: "runtime" }],
  });
});

test("the gateway's start never discards devices the status pass declares at the same time", async () => {
  for (let round = 0; round < 40; round += 1) {
    const p = profile();
    if (round % 2 === 1) writeFileSync(join(p.configDir, MANAGED_INSTALLATION_FILE), "{");
    await Promise.all([
      ensureDesktopManagedInstallation(p),
      declareDesktopManagedDevices(p, devices),
    ]);
    const read = readManagedInstallation(p.configDir);
    if (read.state !== "declared") throw new Error(read.state);
    expect(read.declaration.owns).toContainEqual({ kind: "device", id: devices.appDeviceId });
    expect(readdirSync(p.configDir)).toEqual([MANAGED_INSTALLATION_FILE]);
  }
});

test("a joined Mac declares only its runtime, and replaces a home library's declaration", async () => {
  const p = profile();
  await ensureDesktopManagedInstallation(p);
  await ensureDesktopJoinedManagedInstallation(p);
  expect(readManagedInstallation(p.configDir)).toEqual({
    state: "declared",
    declaration: {
      version: 1,
      managerId: DESKTOP_MANAGER_ID,
      by: DESKTOP_MANAGER,
      owns: [{ kind: "runtime" }],
    },
  });
  const before = statSync(join(p.configDir, MANAGED_INSTALLATION_FILE)).mtimeMs;
  await ensureDesktopJoinedManagedInstallation(p);
  expect(statSync(join(p.configDir, MANAGED_INSTALLATION_FILE)).mtimeMs).toBe(before);
});
