// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test } from "vitest";
import {
  fixedConfigKeys,
  keepsAccountLinked,
  keepsDevicePaired,
  managedInstallation,
  managedReason,
  ownsRuntime,
  setManagedInstallation,
} from "./managed-installation.js";

afterEach(() => setManagedInstallation(null));

const managed = {
  by: "the example app",
  owns: [
    { kind: "device", id: "device_app" },
    { kind: "account-link" },
    { kind: "config", key: "gateway.memoryLimitMb" },
    { kind: "runtime" },
  ],
};

test("reads each owned item from the /status declaration", () => {
  expect(keepsDevicePaired(managed, "device_app")).toBe(true);
  expect(keepsDevicePaired(managed, "device_phone")).toBe(false);
  expect(keepsAccountLinked(managed)).toBe(true);
  expect(ownsRuntime(managed)).toBe(true);
  expect(fixedConfigKeys(managed)).toEqual(["gateway.memoryLimitMb"]);
  expect(managedReason(managed)).toBe("Managed by the example app — change it there.");
});

test("an installation nobody manages owns nothing and shows no reason", () => {
  expect(keepsDevicePaired(null, "device_app")).toBe(false);
  expect(keepsAccountLinked(null)).toBe(false);
  expect(ownsRuntime(null)).toBe(false);
  expect(fixedConfigKeys(null)).toEqual([]);
  expect(managedReason(null)).toBe("");
});

test("ignores a malformed declaration", () => {
  setManagedInstallation({ by: 3, owns: [] });
  expect(managedInstallation()).toBeNull();
  setManagedInstallation(managed);
  expect(managedInstallation()).toEqual(managed);
});
