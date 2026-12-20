// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdir, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test as vitestTest, vi } from "vitest";
import { desktopRuntimeHost } from "../test-fixtures/desktop-platform.js";
import { planDesktopCurrentApplicationReplacement } from "./update-plan.js";
import type { DesktopProfile } from "./environment.js";
import type { DesktopUpdateMetadata } from "./update-plan.js";

// Desktop runtime suite: reported as skipped outside DESKTOP_RUNTIME_PLATFORMS.
const test = vitestTest.runIf(desktopRuntimeHost);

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
    configDir: await realpath(await mkdtemp(join(tmpdir(), "omnesis-update-observation-"))),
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
    freeBytes: expect.any(Number),
  });
});

test("large stores, exports and cached runtimes add no copy requirement to update preflight", async () => {
  for (const [directory, bytes] of [
    ["stores", 2 * 1024 ** 3],
    ["exports", 2 * 1024 ** 3],
    ["codex-runtimes", 256 * 1024 ** 2],
  ] as const) {
    await mkdir(join(profile.configDir, directory));
    const file = await open(join(profile.configDir, directory, "large-fixture"), "wx");
    try {
      await file.truncate(bytes);
    } finally {
      await file.close();
    }
  }
  const observed = await observeDesktopUpdate(profile, current, signal());
  const metadata = (productVersion: string): DesktopUpdateMetadata => ({
    format: 1,
    bundleIdentifier: "dev.omnesis.desktop",
    productVersion,
    architecture: "arm64",
    compat: {
      productVersion,
      stores: {
        mainDb: {
          policy: "keyed-migrations",
          version: 240,
          migrations: { numberedHead: 225, head: null, count: 0 },
        },
        config: { policy: "in-place", version: 3 },
      },
      protocols: { ws: 3 },
    },
  });
  expect(() =>
    planDesktopCurrentApplicationReplacement({
      ...observed,
      current: metadata("1.2.2"),
      candidate: metadata("1.2.3"),
      oldEpoch: "a".repeat(64),
      candidateEpoch: "b".repeat(64),
      payloadBytes: 1024,
      applicationBytes: 2048,
      oldApplicationBytes: 2048,
      freeBytes: 512 * 1024 ** 2 + 8192,
    }),
  ).not.toThrow();
  expect(observed).not.toHaveProperty("backupBytes");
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
