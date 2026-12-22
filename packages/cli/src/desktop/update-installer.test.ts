// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The system is chosen when the modules below load.
vi.hoisted(() => {
  process.env.OMNESIS_DESKTOP_TEST_PLATFORM = "linux";
});
import { assertDesktopDataAuthority, desktopDataOperationInvocation } from "./data-authority.js";
import { desktopProfileForGeneration } from "./generation.js";
import { DesktopInteractionBroker, type DesktopProtocolContext } from "./protocol.js";
import { readDesktopActiveRuntime, writeDesktopActiveRuntime } from "./update-active.js";
import { DesktopInstallerUpdates, adoptInstalledDesktopRuntime } from "./update-installer.js";
import type { DesktopProfile } from "./environment.js";

const oldEpoch = "a".repeat(64);
const newEpoch = "b".repeat(64);
const metadata = (productVersion: string) =>
  Promise.resolve({ productVersion, architecture: "arm64" }) as never;
const signal = new AbortController().signal;
let root: string;
let profile: DesktopProfile;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "omnesis-installer-")));
  profile = desktopProfileForGeneration(join(root, "library"));
  mkdirSync(profile.configDir, { mode: 0o700 });
  mkdirSync(`${profile.configDir}.bootstrap`, { mode: 0o700 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("newly installed code", () => {
  const operations = (newer: boolean) => ({
    epoch: () => newEpoch,
    installed: () => newEpoch,
    metadata: () => metadata("1.3.0"),
    mayFollow: vi.fn(async () => newer),
    stop: vi.fn(async () => true),
  });

  it("stops what runs from the replaced code, then owns the library", async () => {
    await writeDesktopActiveRuntime(profile, oldEpoch, "1.2.0");
    const deps = operations(true);
    await expect(adoptInstalledDesktopRuntime(profile, signal, deps)).resolves.toBe("adopted");
    expect(deps.stop).toHaveBeenCalledOnce();
    await expect(readDesktopActiveRuntime(profile)).resolves.toMatchObject({
      epoch: newEpoch,
      productVersion: "1.3.0",
    });
    await expect(adoptInstalledDesktopRuntime(profile, signal, deps)).resolves.toBe("current");
    expect(deps.stop).toHaveBeenCalledOnce();
  });

  it("never takes a library over with older code", async () => {
    await writeDesktopActiveRuntime(profile, oldEpoch, "1.4.0");
    const deps = operations(false);
    await expect(adoptInstalledDesktopRuntime(profile, signal, deps)).resolves.toBe("older");
    expect(deps.stop).not.toHaveBeenCalled();
    await expect(readDesktopActiveRuntime(profile)).resolves.toMatchObject({ epoch: oldEpoch });
  });
});

describe("an app left open while its code was replaced", () => {
  it("leaves the library to the new code, even of the same version", async () => {
    await writeDesktopActiveRuntime(profile, newEpoch, "1.3.0");
    const stop = vi.fn(async () => true);
    await expect(
      adoptInstalledDesktopRuntime(profile, signal, {
        epoch: () => oldEpoch,
        installed: () => newEpoch,
        metadata: () => metadata("1.3.0"),
        mayFollow: async () => true,
        stop,
      }),
    ).resolves.toBe("older");
    expect(stop).not.toHaveBeenCalled();
    await expect(readDesktopActiveRuntime(profile)).resolves.toMatchObject({ epoch: newEpoch });
  });
});

describe("installer updates", () => {
  const release = {
    version: "1.3.0",
    architecture: "arm64" as const,
    bytes: 3,
    sha256: "c".repeat(64),
    url: "https://example.com/installer",
  };
  const context = (): DesktopProtocolContext => {
    const interactions: DesktopInteractionBroker = new DesktopInteractionBroker(
      async ({ interaction }) => interactions.respond(interaction.id, "continue"),
    );
    return { signal, interactions };
  };
  const updates = (found: typeof release | null) =>
    new DesktopInstallerUpdates(profile, async () => {}, {
      epoch: () => newEpoch,
      metadata: () => metadata("1.2.0"),
      mayFollow: async () => true,
      discover: async () => found,
      download: async (_release, directory) => {
        const path = join(directory, "download");
        writeFileSync(path, "deb");
        return path;
      },
    });

  it("downloads a release's installer under the name the system opens it by", async () => {
    const controller = updates(release);
    const found = await controller.handle("updateCheck", {}, context());
    expect(found).toMatchObject({ phase: "available", targetVersion: "1.3.0" });
    await expect(
      controller.handle("updateApply", { confirmationId: "d".repeat(64) }, context()),
    ).rejects.toMatchObject({ code: "UPDATE_REVIEW_AGAIN" });
    const result = await controller.handle(
      "updateApply",
      { confirmationId: found.confirmationId },
      context(),
    );
    expect(result).toMatchObject({ phase: "verified", targetVersion: "1.3.0" });
    expect(result.installerPath).toMatch(/Omnesis-1\.3\.0-linux-arm64\.deb$/u);
    expect(existsSync(result.installerPath!)).toBe(true);
    // Once up to date, the installer is no longer kept.
    await updates(null).handle("updateCheck", {}, context());
    expect(existsSync(result.installerPath!)).toBe(false);
  });

  it("answers steps only a signed Mac app has with a typed refusal", async () => {
    for (const command of [
      "updateResume",
      "updateRestore",
      "updateFinish",
      "updateCleanup",
    ] as const)
      await expect(updates(null).handle(command, {}, context())).rejects.toMatchObject({
        code: "UPDATE_INSTALLER_MANAGED",
      });
    await expect(
      updates(null).handle("updateCleanupPreview", {}, context()),
    ).resolves.toMatchObject({ codeCleanup: { reclaimableBytes: 0 } });
  });
});

it("lets a data host perform only the operation it was started for", () => {
  const id = randomUUID();
  const invocation = desktopDataOperationInvocation(profile, "erase", id);
  const argv = [invocation.command, ...invocation.args.slice(-4)];
  expect(() => assertDesktopDataAuthority(profile, "erase", id, argv)).not.toThrow();
  expect(() => assertDesktopDataAuthority(profile, "restore", id, argv)).toThrow("not started");
  expect(() => assertDesktopDataAuthority(profile, "erase", randomUUID(), argv)).toThrow();
  const other = desktopProfileForGeneration(join(root, "other"));
  expect(() => assertDesktopDataAuthority(other, "erase", id, argv)).toThrow("not started");
  expect(() => assertDesktopDataAuthority(profile, "erase", id)).toThrow("not started");
});
