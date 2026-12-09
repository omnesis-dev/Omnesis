// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DesktopProfile } from "./environment.js";
import type { DesktopUpdateMetadata } from "./update-plan.js";

const gateway = vi.hoisted(() => ({ responses: new Map<string, unknown>() }));
vi.mock("./bootstrap.js", () => ({
  readDesktopInstall: vi.fn(async () => ({ phase: "configured", mode: "home" })),
}));
vi.mock("./gateway-access.js", () => ({
  requestDesktopGateway: vi.fn(async (_profile: DesktopProfile, path: string) =>
    gateway.responses.get(path),
  ),
}));

const { observeDesktopUpdate } = await import("./update-observation.js");

let profile: DesktopProfile;
const current = { compat: { stores: { config: { version: 3 } } } } as DesktopUpdateMetadata;
const signal = () => new AbortController().signal;

beforeEach(async () => {
  profile = {
    configDir: await mkdtemp(join(tmpdir(), "omnesis-update-observation-")),
    instance: "fixture",
    secretService: "dev.example.omnesis.fixture",
  };
  await writeFile(join(profile.configDir, "omnesis.json"), "{}");
  gateway.responses.clear();
  gateway.responses.set("/health", { status: "ok", compat: { schema: 240, ws: 2 } });
});
afterEach(async () => {
  await rm(profile.configDir, { recursive: true, force: true });
});

test("an update reads the library's protection from /whoami, which tells it only to a token holder", async () => {
  gateway.responses.set("/whoami", {
    tokenId: "fixture",
    storageProtection: { version: 1, atRest: "encrypted" },
  });
  const observed = await observeDesktopUpdate(profile, current, signal());
  expect(observed).toMatchObject({
    mode: "home",
    observed: { mainDbVersion: 240, configVersion: 3 },
    backupBytes: 2,
  });
});

test("a library /whoami does not name as encrypted is not updated", async () => {
  gateway.responses.set("/whoami", { tokenId: "fixture" });
  await expect(observeDesktopUpdate(profile, current, signal())).rejects.toThrow();
  gateway.responses.set("/whoami", {
    tokenId: "fixture",
    storageProtection: { version: 1, atRest: "unprotected" },
  });
  await expect(observeDesktopUpdate(profile, current, signal())).rejects.toThrow();
});
