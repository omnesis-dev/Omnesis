// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DesktopProfile } from "./environment.js";
import type { DesktopUpdateMetadata } from "./update-plan.js";

const fixture = vi.hoisted(() => ({
  mode: "home" as "home" | "joined",
  markers: { secretFiles: true, storage: true },
  remote: undefined as unknown,
}));
vi.mock("@omnesis/core", async (original) => ({
  ...(await original<typeof import("@omnesis/core")>()),
  secretFileEncryptionRequired: vi.fn(() => fixture.markers.secretFiles),
  storageEncryptionRequired: vi.fn(() => fixture.markers.storage),
}));
vi.mock("./bootstrap.js", () => ({
  readDesktopInstall: vi.fn(async () => ({ phase: "configured", mode: fixture.mode })),
}));
vi.mock("./remote-protection.js", () => ({
  probeDesktopRemoteHealth: vi.fn(async () => {
    if (fixture.remote instanceof Error) throw fixture.remote;
    return fixture.remote;
  }),
}));
vi.mock("./gateway-access.js", () => ({
  requestDesktopGateway: vi.fn(async () => {
    throw new Error("A held library has no gateway to ask");
  }),
}));

const { observeDesktopUpdate } = await import("./update-observation.js");

let profile: DesktopProfile;
const current = {
  compat: { stores: { mainDb: { version: 240 }, config: { version: 3 } } },
} as DesktopUpdateMetadata;
const signal = () => new AbortController().signal;

beforeEach(async () => {
  profile = {
    configDir: await mkdtemp(join(tmpdir(), "omnesis-update-observation-")),
    instance: "fixture",
    secretService: "dev.example.omnesis.fixture",
  };
  await writeFile(join(profile.configDir, "omnesis.json"), "{}");
  fixture.mode = "home";
  fixture.markers = { secretFiles: true, storage: true };
  fixture.remote = undefined;
});
afterEach(async () => {
  await rm(profile.configDir, { recursive: true, force: true });
});

test("a held home library is observed without a gateway, from the runtime that last ran it", async () => {
  expect(await observeDesktopUpdate(profile, current, signal())).toEqual({
    mode: "home",
    observed: { mainDbVersion: 240, configVersion: 3 },
    backupBytes: 2,
    freeBytes: expect.any(Number),
  });
});

test("a home library without both encryption markers is refused with a message the app can show", async () => {
  for (const markers of [
    { secretFiles: false, storage: true },
    { secretFiles: true, storage: false },
  ]) {
    fixture.markers = markers;
    await expect(observeDesktopUpdate(profile, current, signal())).rejects.toMatchObject({
      code: "UPDATE_LIBRARY_UNPROTECTED",
      message: expect.stringContaining("encrypted library"),
    });
  }
});

test("a connected Mac is observed through its home gateway, whose protocol the update must speak", async () => {
  fixture.mode = "joined";
  fixture.remote = {
    status: "ok",
    storageProtection: { version: 1, atRest: "encrypted" },
    compat: { schema: 240, ws: 7 },
  };
  expect(await observeDesktopUpdate(profile, current, signal())).toMatchObject({
    mode: "joined",
    observed: { mainDbVersion: 0, configVersion: 3, remoteWsVersion: 7 },
  });
  fixture.remote = { ...(fixture.remote as object), storageProtection: undefined };
  await expect(observeDesktopUpdate(profile, current, signal())).rejects.toMatchObject({
    code: "UPDATE_LIBRARY_UNPROTECTED",
  });
  fixture.remote = new Error("invented connection refusal");
  await expect(observeDesktopUpdate(profile, current, signal())).rejects.toMatchObject({
    code: "UPDATE_HOME_UNREACHABLE",
  });
});
