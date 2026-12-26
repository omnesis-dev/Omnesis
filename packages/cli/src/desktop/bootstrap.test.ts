// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it as vitestIt, vi } from "vitest";
import { desktopRuntimeHost } from "../test-fixtures/desktop-platform.js";
import {
  DESKTOP_MIN_FREE_DISK_MB,
  desktopInstallCollects,
  prepareDesktopInstall,
  readDesktopInstall,
  withDesktopInstallLease,
} from "./bootstrap.js";
import { DesktopFreshInstallService } from "./fresh-install.js";
import { previewDesktopRemoval, removeDesktopInstall, finishDesktopErase } from "./removal.js";
import { writeDesktopRetirement } from "./retirement.js";
import { prepareDesktopRuntime } from "./runtime-state.js";
import { writeDesktopUpdateState } from "./update-state.js";
import { desktopProfile, desktopJournalPath } from "./profile.js";

// Desktop runtime suite: reported as skipped outside DESKTOP_RUNTIME_PLATFORMS.
const it = vitestIt.runIf(desktopRuntimeHost);

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const home = await realpath(await mkdtemp(join(tmpdir(), "omnesis-desktop-bootstrap-")));
  roots.push(home);
  const profile = desktopProfile(home);
  const controller = new AbortController();
  const state = {
    keyName: "install-root-key-v1" as const,
    store: {
      requestedBackend: "macos-keychain" as const,
      backend: "macos-keychain" as const,
      available: true,
      secure: true,
      detail: "test-keychain",
      writeExposure: "process-argv" as const,
    },
    present: true,
    valid: true,
  };
  const dependencies = {
    ensureInstallRootKey: vi.fn(async () => ({ ...state, created: true })),
    inspectInstallRootKey: vi.fn(async () => state),
    markSecretFileEncryptionRequired: vi.fn(async () => {}),
    markStorageEncryptionRequired: vi.fn(async () => {}),
  };
  const options = {
    mode: "home" as const,
    totalMemoryBytes: 8 * 1024 ** 3,
    signal: controller.signal,
  };
  return { home, profile, controller, dependencies, options };
}

describe("encrypted desktop bootstrap", () => {
  it.each([
    ["home", "joined", true],
    ["home", "joined", false],
    ["joined", "home", true],
  ] as const)("resets %s and reconfigures as %s (collect %s)", async (from, to, collect) => {
    const { home, profile, dependencies, options } = await fixture();
    const { signal } = options;
    await prepareDesktopInstall(profile, { ...options, mode: from }, dependencies);
    const erase = { eraseData: true, signal };
    const preview = await previewDesktopRemoval(profile, erase);
    expect(preview.available).toBe(true);
    const result = await removeDesktopInstall(
      profile,
      { ...erase, confirmationId: preview.confirmationId! },
      {
        stopDaemon: async () => false,
        authorize: () => {},
        purge: async () => ({ markersCleared: true, rootKey: "deleted", keptFor: [], notes: [] }),
        executeErase: finishDesktopErase,
      },
    );
    expect(result).toEqual({ status: "retired", data: "erased", keyring: "cleared" });

    const service = new DesktopFreshInstallService(profile, { keysAbsent: async () => true });
    const fresh = await service.preview(signal);
    expect(fresh.available).toBe(true);
    await service.commit(fresh.confirmationId!, signal);
    const next = desktopProfile(home);
    expect(next.instance).not.toBe(profile.instance);
    expect(next.secretService).not.toBe(profile.secretService);
    expect(await readDesktopInstall(next)).toBeNull();
    const install = await prepareDesktopInstall(
      next,
      { ...options, mode: to, collect },
      dependencies,
    );
    expect(install).toMatchObject({ mode: to, phase: "configured" });
    expect(desktopInstallCollects(install)).toBe(collect);
    expect(await readDesktopInstall(next)).toEqual(install);
  });

  it("arms both protections before writing configuration and preserves edits on retry", async () => {
    const { profile, options, dependencies } = await fixture();
    dependencies.markStorageEncryptionRequired.mockImplementation(async () => {
      await expect(stat(join(profile.configDir, "omnesis.json"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    });
    const install = await prepareDesktopInstall(profile, options, dependencies);
    expect(install.phase).toBe("configured");
    expect(dependencies.ensureInstallRootKey).toHaveBeenCalledWith(
      expect.objectContaining({ service: profile.secretService }),
    );
    expect(dependencies.markStorageEncryptionRequired.mock.invocationCallOrder[0]).toBeGreaterThan(
      dependencies.markSecretFileEncryptionRequired.mock.invocationCallOrder[0]!,
    );
    const path = join(profile.configDir, "omnesis.json");
    const config = JSON.parse(await readFile(path, "utf8"));
    expect(config.inference.allowRemoteInference).toBe(true);
    expect(config.inference.assignments.embedder).toBe(install.embedder);
    // A Mac that is 96% full with gigabytes free must still index.
    expect(config.gateway.storage.maxDiskUsedPercent).toBe(99);
    expect(config.gateway.minFreeDiskMb).toBe(DESKTOP_MIN_FREE_DISK_MB);
    config.inference.assignments.agent = "example-model";
    await writeFile(path, JSON.stringify(config));
    dependencies.markStorageEncryptionRequired.mockResolvedValue();
    await prepareDesktopInstall(profile, options, dependencies);
    expect(JSON.parse(await readFile(path, "utf8")).inference.assignments.agent).toBe(
      "example-model",
    );
    expect(dependencies.ensureInstallRootKey).toHaveBeenCalledTimes(1);
    expect(dependencies.inspectInstallRootKey).toHaveBeenCalledTimes(1);
    expect((await stat(path)).mode & 0o077).toBe(0);
  });

  it("resumes interrupted protection without configuring an unprotected library", async () => {
    const { profile, options, dependencies } = await fixture();
    dependencies.markStorageEncryptionRequired.mockRejectedValueOnce(new Error("Keychain locked"));
    await expect(prepareDesktopInstall(profile, options, dependencies)).rejects.toThrow(
      "Keychain locked",
    );
    expect((await readDesktopInstall(profile))?.phase).toBe("claimed");
    await expect(stat(join(profile.configDir, "omnesis.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect((await prepareDesktopInstall(profile, options, dependencies)).phase).toBe("configured");
  });

  it("requires recovery when a completed installation loses its key", async () => {
    const { profile, options, dependencies } = await fixture();
    await prepareDesktopInstall(profile, options, dependencies);
    dependencies.inspectInstallRootKey.mockResolvedValueOnce({
      ...(await dependencies.inspectInstallRootKey()),
      present: false,
      valid: false,
    });
    await expect(prepareDesktopInstall(profile, options, dependencies)).rejects.toThrow(/Keychain/);
    expect(dependencies.ensureInstallRootKey).toHaveBeenCalledTimes(1);
  });

  it("refuses unrelated existing files and leaves them intact", async () => {
    const { profile, options, dependencies } = await fixture();
    await mkdir(profile.configDir, { recursive: true, mode: 0o700 });
    await writeFile(join(profile.configDir, "existing-data"), "unrelated");
    await expect(prepareDesktopInstall(profile, options, dependencies)).rejects.toThrow(
      /another installation/,
    );
    expect(await readFile(join(profile.configDir, "existing-data"), "utf8")).toBe("unrelated");
    expect(dependencies.ensureInstallRootKey).not.toHaveBeenCalled();
  });

  it("refuses a symbolic-link data root before writing keys or configuration", async () => {
    const { profile, options, dependencies } = await fixture();
    const target = join(roots.at(-1)!, "unrelated");
    await mkdir(target, { mode: 0o700 });
    await mkdir(join(profile.configDir, ".."), { recursive: true });
    await symlink(target, profile.configDir);
    await expect(prepareDesktopInstall(profile, options, dependencies)).rejects.toThrow(
      /symbolic link/,
    );
    expect(dependencies.ensureInstallRootKey).not.toHaveBeenCalled();
  });

  it.each(["started", "configured", "released"])(
    "refuses a mixed %s CLI profile before inspecting keys",
    async (phase) => {
      const { profile, options, dependencies } = await fixture();
      await prepareDesktopInstall(profile, options, dependencies);
      const path = desktopJournalPath(profile);
      const identity = await readFile(path);
      const other = join(profile.configDir, "headless-setup.json");
      const record = JSON.stringify({
        format: 1,
        phase,
        role: "both",
        method: "brew",
        launcher: "/example/bin/omnesis",
        releasedVersion: "1.2.3",
      });
      await writeFile(other, record);
      vi.clearAllMocks();
      await expect(prepareDesktopInstall(profile, options, dependencies)).rejects.toThrow(
        /command-line/,
      );
      expect(dependencies.ensureInstallRootKey).not.toHaveBeenCalled();
      expect(dependencies.inspectInstallRootKey).not.toHaveBeenCalled();
      expect(await readFile(path)).toEqual(identity);
      expect(await readFile(other, "utf8")).toBe(record);
    },
  );

  it("refuses a linked management record even if it points to a Desktop declaration", async () => {
    const { profile, options, dependencies } = await fixture();
    await prepareDesktopInstall(profile, options, dependencies);
    const other = join(roots.at(-1)!, "other-manager");
    const record = JSON.stringify({
      version: 1,
      managerId: "omnesis-desktop",
      by: "Example",
      owns: [{ kind: "runtime" }],
    });
    await writeFile(other, record);
    await symlink(other, join(profile.configDir, "managed-installation.json"));
    await expect(prepareDesktopInstall(profile, options, dependencies)).rejects.toThrow(
      /ownership/,
    );
    expect(dependencies.inspectInstallRootKey).not.toHaveBeenCalled();
    expect(await readFile(other, "utf8")).toBe(record);
  });

  it("does not change a home into a joining installation", async () => {
    const { profile, options, dependencies } = await fixture();
    await prepareDesktopInstall(profile, options, dependencies);
    await expect(
      prepareDesktopInstall(profile, { ...options, mode: "joined" }, dependencies),
    ).rejects.toThrow(/different role/);
  });

  it("does not mint keys after cancellation", async () => {
    const { profile, options, dependencies, controller } = await fixture();
    controller.abort();
    await expect(prepareDesktopInstall(profile, options, dependencies)).rejects.toThrow();
    expect(dependencies.ensureInstallRootKey).not.toHaveBeenCalled();
    expect(await readDesktopInstall(profile)).toBeNull();
  });

  it("rejects an identity record copied from a different installation", async () => {
    const { profile, options, dependencies } = await fixture();
    await prepareDesktopInstall(profile, options, dependencies);
    const record = JSON.parse(await readFile(desktopJournalPath(profile), "utf8"));
    record.secretService = "dev.omnesis";
    await writeFile(desktopJournalPath(profile), JSON.stringify(record));
    await expect(readDesktopInstall(profile)).rejects.toThrow(/identity/);
  });
});

it("a stale setup cannot recreate data or protection keys after retirement", async () => {
  const f = await fixture();
  await withDesktopInstallLease(f.profile, f.options.signal, async () => {
    await writeDesktopRetirement(f.profile, {
      version: 1,
      owner: "omnesis-desktop",
      instance: f.profile.instance,
      secretService: f.profile.secretService,
      operationId: randomUUID(),
      mode: "erase-data",
      phase: "complete",
      root: { device: "1", inode: "2" },
    });
  });
  await expect(prepareDesktopInstall(f.profile, f.options, f.dependencies)).rejects.toThrow(
    "retired",
  );
  await expect(prepareDesktopRuntime(f.profile, f.options.signal)).rejects.toThrow("retired");
  expect(f.dependencies.ensureInstallRootKey).not.toHaveBeenCalled();
  await expect(stat(f.profile.configDir)).rejects.toMatchObject({ code: "ENOENT" });
});

it("pending update quiescence also refuses ordinary setup before touching data", async () => {
  const f = await fixture();
  await withDesktopInstallLease(f.profile, f.options.signal, async () => {
    await writeDesktopUpdateState(f.profile, {
      format: 1,
      owner: "omnesis-desktop",
      instance: f.profile.instance,
      secretService: f.profile.secretService,
      operationId: randomUUID(),
      phase: "stopping",
      mode: "home",
      oldEpoch: "a".repeat(64),
      candidateEpoch: "b".repeat(64),
      oldVersion: "1.2.2",
      candidateVersion: "1.2.3",
      artifactSha256: "c".repeat(64),
      root: { device: "1", inode: "2" },
      backup: null,
    });
  });
  await expect(prepareDesktopInstall(f.profile, f.options, f.dependencies)).rejects.toThrow(
    "pending desktop update",
  );
  await expect(prepareDesktopRuntime(f.profile, f.options.signal)).rejects.toThrow(
    "pending desktop update",
  );
  expect(f.dependencies.ensureInstallRootKey).not.toHaveBeenCalled();
  await expect(stat(f.profile.configDir)).rejects.toMatchObject({ code: "ENOENT" });
});
