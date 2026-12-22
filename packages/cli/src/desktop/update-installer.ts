// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createLogger } from "@omnesis/core";
import { z } from "zod";
import { withDesktopInstallLease } from "./bootstrap.js";
import { stopDesktopDaemon } from "./daemon-control.js";
import { desktopRuntimeReplaced } from "./installed-runtime.js";
import { desktopPlatform } from "./platform/index.js";
import { ProtocolFailure, type DesktopProtocolContext } from "./protocol.js";
import { desktopRootIdentity } from "./retirement.js";
import { acquireDesktopRuntimeLeases } from "./runtime-leases.js";
import {
  desktopRuntimeMayFollow,
  readCurrentDesktopMetadata,
  readDesktopActiveRuntime,
  writeDesktopActiveRuntime,
} from "./update-active.js";
import { DesktopUpdateFailure } from "./update-errors.js";
import {
  discoverDesktopUpdate,
  downloadDesktopUpdate,
  type DesktopUpdateRelease,
} from "./update-release.js";
import { desktopRuntimeEpoch } from "./update-state.js";
import type { DesktopProfile } from "./environment.js";
import type { DesktopCodeCleanupSummary } from "./code-cleanup.js";
import type { DesktopUpdateCommand, DesktopUpdateResult } from "./update-controller.js";

const log = createLogger("cli:desktop:update");

interface InstallerOperations {
  epoch: typeof desktopRuntimeEpoch;
  replaced: typeof desktopRuntimeReplaced;
  metadata: typeof readCurrentDesktopMetadata;
  mayFollow: typeof desktopRuntimeMayFollow;
  stop: typeof stopDesktopDaemon;
  discover: typeof discoverDesktopUpdate;
  download: typeof downloadDesktopUpdate;
}
const defaults: InstallerOperations = {
  epoch: desktopRuntimeEpoch,
  replaced: desktopRuntimeReplaced,
  metadata: readCurrentDesktopMetadata,
  mayFollow: desktopRuntimeMayFollow,
  stop: stopDesktopDaemon,
  discover: discoverDesktopUpdate,
  download: downloadDesktopUpdate,
};

/**
 * Makes the code an installer put in place the library's own: whatever still runs from the replaced
 * code stops first. "adopted" leaves the library stopped, for the caller to start.
 */
export async function adoptInstalledDesktopRuntime(
  profile: DesktopProfile,
  signal: AbortSignal,
  overrides: Partial<InstallerOperations> = {},
): Promise<"current" | "adopted" | "older"> {
  const deps = { ...defaults, ...overrides };
  const epoch = deps.epoch();
  const follows = async (): Promise<"current" | "older" | "newer"> => {
    const active = await readDesktopActiveRuntime(profile);
    if (!active || epoch === null || active.epoch === epoch) return "current";
    return (await deps.mayFollow(active, epoch)) ? "newer" : "older";
  };
  if (desktopPlatform.codeOwner === "application") return "current";
  const relation = await follows();
  if (relation !== "newer") return relation;
  return withDesktopInstallLease(profile, signal, async () => {
    // A background service that noticed the new code itself may have come first.
    const now = await follows();
    if (now !== "newer") return now;
    const stopped = await deps.stop(profile, signal);
    const expectedRoot = await desktopRootIdentity(profile);
    const leases = expectedRoot
      ? await acquireDesktopRuntimeLeases(profile, {
          signal,
          expectedRoot,
          runtimeWaitMs: stopped ? 5_000 : 0,
        })
      : undefined;
    try {
      const { productVersion } = await deps.metadata();
      await writeDesktopActiveRuntime(profile, epoch!, productVersion);
      log.info(`The library now uses the installed Omnesis ${productVersion}`);
      return "adopted";
    } finally {
      leases?.release();
    }
  });
}

const confirmation = z.object({ confirmationId: z.string().regex(/^[a-f0-9]{64}$/) }).strict();

/**
 * Application updates where an installer owns the code. This finds a release, downloads its
 * installer and checks it against the release's digest; the app then opens it. The new code takes
 * the library over when it first runs, so there is no prepared, paused or resumable update.
 */
export class DesktopInstallerUpdates {
  private available:
    { release: DesktopUpdateRelease; confirmationId: string; installerPath?: string } | undefined;
  private readonly deps: InstallerOperations;
  constructor(
    private readonly profile: DesktopProfile,
    private readonly adopt: (signal: AbortSignal) => Promise<unknown>,
    overrides: Partial<InstallerOperations> = {},
  ) {
    this.deps = { ...defaults, ...overrides };
  }
  close(): void {
    this.available = undefined;
  }

  async handle(
    command: DesktopUpdateCommand,
    params: unknown,
    context: DesktopProtocolContext,
  ): Promise<DesktopUpdateResult> {
    try {
      context.signal.throwIfAborted();
      if (this.deps.replaced(this.deps.epoch())) return await this.status();
      switch (command) {
        case "updateStatus":
        case "updateCheck":
        case "updateApplyCurrent":
          z.object({})
            .strict()
            .parse(params ?? {});
          if (command === "updateCheck") await this.check(context.signal);
          if (command === "updateApplyCurrent") await this.adopt(context.signal);
          return await this.status();
        case "updateApply":
          return await this.download(confirmation.parse(params).confirmationId, context);
        case "updateCleanupPreview": {
          // Installers replace code in place, so no earlier application is kept to remove.
          const codeCleanup: DesktopCodeCleanupSummary = {
            phase: "preview",
            reclaimableBytes: 0,
            removedBytes: 0,
            removedEpochs: 0,
            retainedEpochs: 0,
          };
          return { ...(await this.status()), codeCleanup };
        }
        case "updateResume":
        case "updateRestore":
        case "updateFinish":
        case "updateCleanup":
          throw new DesktopUpdateFailure("UPDATE_INSTALLER_MANAGED");
      }
    } catch (error) {
      if (
        context.signal.aborted ||
        error instanceof DesktopUpdateFailure ||
        error instanceof ProtocolFailure
      )
        throw error;
      log.warn(`Desktop ${command} failed: ${(error as Error).message}`);
      throw Object.assign(new DesktopUpdateFailure("UPDATE_FAILED"), { cause: error });
    }
  }

  private async status(): Promise<DesktopUpdateResult> {
    const metadata = await this.metadata();
    const active = await readDesktopActiveRuntime(this.profile);
    if (this.deps.replaced(this.deps.epoch()))
      return {
        kind: "desktopUpdate",
        phase: "application-relaunch",
        currentVersion: metadata.productVersion,
        message: new DesktopUpdateFailure("UPDATE_RELAUNCH").message,
      };
    if (active && !(await this.deps.mayFollow(active, this.deps.epoch())))
      return {
        kind: "desktopUpdate",
        phase: "application-older",
        currentVersion: active.productVersion,
        targetVersion: metadata.productVersion,
        message: new DesktopUpdateFailure("UPDATE_OLDER_APPLICATION").message,
      };
    if (this.available) {
      const { release, confirmationId, installerPath } = this.available;
      return {
        kind: "desktopUpdate",
        phase: installerPath ? "verified" : "available",
        currentVersion: metadata.productVersion,
        targetVersion: release.version,
        confirmationId,
        ...(installerPath
          ? {
              installerPath,
              message: `Omnesis ${release.version} is downloaded. Open its installer to finish the update.`,
            }
          : { message: "A newer version of Omnesis is available to download." }),
      };
    }
    return {
      kind: "desktopUpdate",
      phase: "idle",
      currentVersion: metadata.productVersion,
      message: "Check for an Omnesis application update.",
    };
  }

  private async metadata() {
    if (!this.deps.epoch()) throw new DesktopUpdateFailure("UPDATE_NOT_PACKAGED");
    return this.deps.metadata();
  }

  private async check(signal: AbortSignal): Promise<void> {
    const metadata = await this.metadata();
    const release = await this.deps.discover(
      metadata.productVersion,
      metadata.architecture,
      signal,
    );
    const confirmationId = createHash("sha256").update(JSON.stringify(release)).digest("hex");
    if (!release) this.available = undefined;
    // Finding the same release again keeps the installer already downloaded for it.
    else if (this.available?.confirmationId !== confirmationId)
      this.available = { release, confirmationId };
    // The installer that brought this version here is no longer needed.
    if (!release) await rm(this.downloads(), { recursive: true, force: true });
  }

  private downloads(): string {
    return join(`${this.profile.configDir}.bootstrap`, "updates");
  }

  private async download(
    id: string,
    context: DesktopProtocolContext,
  ): Promise<DesktopUpdateResult> {
    const selected = this.available;
    if (!selected || selected.confirmationId !== id)
      throw new DesktopUpdateFailure("UPDATE_REVIEW_AGAIN");
    if (selected.installerPath && existsSync(selected.installerPath)) return this.status();
    const directory = this.downloads();
    await withDesktopInstallLease(this.profile, context.signal, async () => {
      await rm(directory, { recursive: true, force: true });
      await mkdir(directory, { mode: 0o700 });
    });
    const progress = (measured: { bytes?: number; totalBytes?: number } = {}) =>
      context.interactions.ask(
        "desktopUpdateProgress",
        { stage: "download", ...measured },
        (value) => z.literal("continue").parse(value),
        context.signal,
      );
    await progress();
    let notified = 0;
    let time = 0;
    const downloaded = await this.deps.download(selected.release, directory, context.signal, {
      progress: async (bytes, totalBytes) => {
        if (bytes !== totalBytes && bytes - notified < 16 * 1024 ** 2 && Date.now() - time < 500)
          return;
        notified = bytes;
        time = Date.now();
        await progress({ bytes, totalBytes });
      },
    });
    // An installer is opened by its type, and its name is what the system shows the owner.
    const installerPath = join(
      dirname(downloaded),
      desktopPlatform.releaseArtifact(selected.release.version, selected.release.architecture),
    );
    await rename(downloaded, installerPath);
    selected.installerPath = installerPath;
    return this.status();
  }
}
