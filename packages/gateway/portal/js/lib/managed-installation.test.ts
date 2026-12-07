// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test } from "vitest";
import {
  keepsAccountLinked,
  keepsDevicePaired,
  managedInstallation,
  managedReason,
  setManagedInstallation,
} from "./managed-installation.js";
import type { ManagedInstallation } from "./managed-installation.js";

afterEach(() => setManagedInstallation(null));

const managed: ManagedInstallation = {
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
  expect(managedReason(managed)).toBe("Managed by the example app — change it there.");
});

test("an installation nobody manages owns nothing and shows no reason", () => {
  expect(keepsDevicePaired(null, "device_app")).toBe(false);
  expect(keepsAccountLinked(null)).toBe(false);
  expect(managedReason(null)).toBe("");
});

test("ignores a malformed declaration", () => {
  setManagedInstallation({ by: 3, owns: [] });
  expect(managedInstallation()).toBeNull();
  setManagedInstallation(managed);
  expect(managedInstallation()).toEqual(managed);
});
