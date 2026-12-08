// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test } from "vitest";
// @ts-expect-error — portal modules are plain JavaScript.
import { __setLocaleForTest } from "./i18n.js";
import {
  keepsAccountLinked,
  keepsDevicePaired,
  managedInstallation,
  managedReason,
  setManagedInstallation,
} from "./managed-installation.js";
import type { ManagedInstallation } from "./managed-installation.js";

afterEach(async () => {
  setManagedInstallation(null);
  await __setLocaleForTest("en");
});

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

test("names a manager it knows by id in the reader's language", async () => {
  const desktop: ManagedInstallation = {
    managerId: "omnesis-desktop",
    by: "the Omnesis app on this Mac",
    owns: [{ kind: "runtime" }],
  };
  expect(managedReason(desktop)).toBe("Managed by the Omnesis app on this Mac — change it there.");
  await __setLocaleForTest("it");
  expect(managedReason(desktop)).toBe("Gestito dall'app Omnesis su questo Mac: modificalo lì.");
});

test("names an unknown manager id, or none, by its declared text", async () => {
  await __setLocaleForTest("it");
  expect(managedReason({ ...managed, managerId: "example-manager" })).toBe(
    "Gestito da the example app: modificalo lì.",
  );
  expect(managedReason({ ...managed, managerId: "constructor" })).toBe(
    "Gestito da the example app: modificalo lì.",
  );
  expect(managedReason(managed)).toBe("Gestito da the example app: modificalo lì.");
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
