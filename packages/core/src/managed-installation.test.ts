// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MANAGED_INSTALLATION_FILE,
  ManagedInstallationReader,
  managedRefusal,
  readManagedInstallation,
  runsInManagedRuntime,
  type ManagedChange,
  type ManagedInstallation,
} from "./managed-installation.js";

const declaration: ManagedInstallation = {
  version: 1,
  by: "the example app",
  owns: [
    { kind: "device", id: "dev_app" },
    { kind: "device", id: "dev_collector" },
    { kind: "account-link" },
    { kind: "config", key: "gateway.localMcp.enabled" },
    { kind: "runtime" },
  ],
};

const refused: ManagedChange[] = [
  { action: "device.revoke", deviceId: "dev_app" },
  { action: "device.forget", deviceId: "dev_collector" },
  { action: "device.token.revoke", deviceId: "dev_app" },
  { action: "device.update", deviceIds: ["dev_phone", "dev_collector"] },
  { action: "account.unlink" },
  { action: "account.start-over" },
  { action: "relay.disable" },
  { action: "relay.configure", fields: ["relayUrl"] },
  { action: "relay.configure", fields: ["termsAccepted", "publicOrigin"] },
  {
    action: "config.write",
    before: { gateway: { localMcp: { enabled: false } } },
    after: { gateway: { localMcp: { enabled: true } } },
  },
  {
    action: "config.write",
    before: { gateway: { localMcp: { enabled: false } } },
    after: {},
  },
  { action: "runtime.update" },
  { action: "runtime.service" },
  { action: "runtime.uninstall" },
];

const allowed: ManagedChange[] = [
  { action: "device.revoke", deviceId: "dev_phone" },
  { action: "device.forget", deviceId: "dev_old" },
  { action: "device.token.revoke", deviceId: "dev_phone" },
  { action: "device.update", deviceIds: ["dev_phone"] },
  { action: "relay.configure", fields: ["termsAccepted"] },
  {
    action: "config.write",
    before: { gateway: { localMcp: { enabled: false }, memoryLimitMb: 4096 } },
    after: { gateway: { localMcp: { enabled: false }, memoryLimitMb: 8192 } },
  },
];

describe("managedRefusal", () => {
  it.each(refused)("refuses a breaking change: %j", (change) => {
    expect(managedRefusal(declaration, change)).toEqual({
      code: "MANAGED_SETTING",
      by: "the example app",
      message: "Managed by the example app — change it there.",
    });
  });

  it.each(allowed)("allows a change that leaves every owned item intact: %j", (change) => {
    expect(managedRefusal(declaration, change)).toBeUndefined();
  });

  it.each(refused)("refuses nothing on an installation nobody manages: %j", (change) => {
    expect(managedRefusal(undefined, change)).toBeUndefined();
  });

  it("names the manager's id beside its text when the declaration has one", () => {
    expect(
      managedRefusal(
        { ...declaration, managerId: "example-manager" },
        { action: "runtime.update" },
      ),
    ).toEqual({
      code: "MANAGED_SETTING",
      managerId: "example-manager",
      by: "the example app",
      message: "Managed by the example app — change it there.",
    });
  });

  it("refuses only what the declaration owns", () => {
    const devicesOnly: ManagedInstallation = {
      version: 1,
      by: "x",
      owns: [{ kind: "device", id: "dev_app" }],
    };
    expect(managedRefusal(devicesOnly, { action: "account.unlink" })).toBeUndefined();
    expect(managedRefusal(devicesOnly, { action: "runtime.update" })).toBeUndefined();
    expect(
      managedRefusal(devicesOnly, { action: "device.revoke", deviceId: "dev_app" }),
    ).toBeDefined();
  });

  it("compares fixed config values structurally, not by key order", () => {
    const fixed: ManagedInstallation = {
      version: 1,
      by: "x",
      owns: [{ kind: "config", key: "gateway.storage" }],
    };
    expect(
      managedRefusal(fixed, {
        action: "config.write",
        before: { gateway: { storage: { a: 1, b: 2 } } },
        after: { gateway: { storage: { b: 2, a: 1 } } },
      }),
    ).toBeUndefined();
  });
});

describe("reading the declaration", () => {
  const dirs: string[] = [];
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), "omnesis-managed-"));
    dirs.push(d);
    return d;
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it("reports an installation without the file as not managed", () => {
    expect(readManagedInstallation(dir())).toEqual({ state: "absent" });
  });

  it("parses a valid declaration", () => {
    const d = dir();
    writeFileSync(join(d, MANAGED_INSTALLATION_FILE), JSON.stringify(declaration));
    expect(readManagedInstallation(d)).toEqual({ state: "declared", declaration });
  });

  it("parses a declaration with a manager id, and one without", () => {
    const d = dir();
    const withId = { ...declaration, managerId: "example-manager" };
    writeFileSync(join(d, MANAGED_INSTALLATION_FILE), JSON.stringify(withId));
    expect(readManagedInstallation(d)).toEqual({ state: "declared", declaration: withId });
    writeFileSync(join(d, MANAGED_INSTALLATION_FILE), JSON.stringify(declaration));
    expect(readManagedInstallation(d)).toEqual({ state: "declared", declaration });
  });

  it.each(["", "Example_App", "example_manager", "-example", "x".repeat(65)])(
    "treats a malformed manager id as a malformed file: %j",
    (managerId) => {
      const d = dir();
      writeFileSync(
        join(d, MANAGED_INSTALLATION_FILE),
        JSON.stringify({ ...declaration, managerId }),
      );
      expect(readManagedInstallation(d).state).toBe("invalid");
    },
  );

  it("treats a malformed file as owning the account link and the runtime", () => {
    const d = dir();
    writeFileSync(join(d, MANAGED_INSTALLATION_FILE), JSON.stringify({ version: 2 }));
    const read = readManagedInstallation(d);
    expect(read.state).toBe("invalid");
    if (read.state !== "invalid") return;
    expect(managedRefusal(read.declaration, { action: "account.unlink" })).toBeDefined();
    expect(managedRefusal(read.declaration, { action: "runtime.update" })).toBeDefined();
    expect(
      managedRefusal(read.declaration, { action: "device.revoke", deviceId: "dev_phone" }),
    ).toBeUndefined();
  });

  it("picks up a rewritten declaration without a restart", () => {
    const d = dir();
    const reasons: string[] = [];
    const reader = new ManagedInstallationReader(d, (reason) => reasons.push(reason));
    expect(reader.declaration()).toBeUndefined();
    writeFileSync(join(d, MANAGED_INSTALLATION_FILE), JSON.stringify({ ...declaration, owns: [] }));
    expect(reader.declaration()?.owns).toEqual([]);
    writeFileSync(join(d, MANAGED_INSTALLATION_FILE), JSON.stringify(declaration));
    expect(reader.declaration()?.owns).toHaveLength(5);
    writeFileSync(join(d, MANAGED_INSTALLATION_FILE), "{");
    expect(reader.declaration()?.by).toBe("the app that manages this installation");
    expect(reasons).toEqual(["not JSON"]);
  });
});

describe("runsInManagedRuntime", () => {
  const dirs: string[] = [];
  const dir = (contents?: string) => {
    const d = mkdtempSync(join(tmpdir(), "omnesis-managed-runtime-"));
    dirs.push(d);
    if (contents !== undefined) writeFileSync(join(d, MANAGED_INSTALLATION_FILE), contents);
    return d;
  };
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const launched = { OMNESIS_DESKTOP_MANAGED: "1" };
  const runtimeOnly = JSON.stringify({
    version: 1,
    by: "the example app",
    owns: [{ kind: "runtime" }],
  });
  const withoutRuntime = JSON.stringify({
    version: 1,
    by: "the example app",
    owns: [{ kind: "account-link" }],
  });

  it.each([
    ["launched, runtime declared", launched, runtimeOnly, true],
    ["launched, every item declared", launched, JSON.stringify(declaration), true],
    ["launched, an unreadable declaration", launched, "{", true],
    ["launched, no declaration", launched, undefined, false],
    ["launched, a declaration without the runtime", launched, withoutRuntime, false],
    ["launched with another value", { OMNESIS_DESKTOP_MANAGED: "true" }, runtimeOnly, false],
    ["not launched, runtime declared", {}, runtimeOnly, false],
    ["not launched, no declaration", {}, undefined, false],
  ] as const)("%s", (_case, env, contents, expected) => {
    const d = dir(contents);
    expect(runsInManagedRuntime({ ...env }, d)).toBe(expected);
    expect(runsInManagedRuntime({ ...env, OMNESIS_CONFIG_DIR: d })).toBe(expected);
  });

  it("follows the declaration when the managing program writes it after the process started", () => {
    const d = dir();
    expect(runsInManagedRuntime(launched, d)).toBe(false);
    writeFileSync(join(d, MANAGED_INSTALLATION_FILE), runtimeOnly);
    expect(runsInManagedRuntime(launched, d)).toBe(true);
  });

  it("keeps a process the manager launched inside its runtime whatever environment a caller names", () => {
    vi.stubEnv("OMNESIS_DESKTOP_MANAGED", "1");
    vi.stubEnv("OMNESIS_CONFIG_DIR", dir(runtimeOnly));
    const undeclared = dir();
    expect(runsInManagedRuntime()).toBe(true);
    expect(runsInManagedRuntime({ ...launched, OMNESIS_CONFIG_DIR: undeclared })).toBe(true);
    expect(runsInManagedRuntime({}, undeclared)).toBe(true);
  });

  it("lets a caller's environment add the managed policy to a process outside it, not remove it", () => {
    vi.stubEnv("OMNESIS_DESKTOP_MANAGED", "");
    vi.stubEnv("OMNESIS_CONFIG_DIR", dir());
    expect(runsInManagedRuntime()).toBe(false);
    expect(runsInManagedRuntime(launched, dir(runtimeOnly))).toBe(true);
    expect(runsInManagedRuntime(launched, dir())).toBe(false);
  });
});
