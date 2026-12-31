// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  GatewayLockHeldError,
  ManagedDesktopNearbyCleanupError,
  SecretStoreUnavailableError,
  assertNever,
  createLogger,
  type StartFailure,
} from "@omnesis/core";
import { desktopNearbyCleanupRetry } from "./nearby-hints.js";
import { readDesktopRolePair, persistDesktopRolePair } from "./coordinator-credentials.js";
import { DesktopProcessAuthorityFailure } from "./process-authority-errors.js";
import {
  desktopFailureReason,
  desktopFolderProblem,
  desktopLibraryFailureReason,
  desktopObstacle,
} from "./failure-reason.js";
import { DesktopFreshInstallFailure } from "./fresh-install-errors.js";
import { DesktopFreshInstallService } from "./fresh-install.js";
import {
  handleDesktopFreshInstall,
  isDesktopFreshInstallCommand,
} from "./coordinator-fresh-install.js";
import { assertDesktopProfileGeneration } from "./generation.js";
import { DesktopRestoreFailure } from "./restore-errors.js";
import { openDesktopPortal } from "./coordinator-portal.js";
import { desktopSetupProgress } from "./setup-progress.js";
import { startCommittedDesktopRestore } from "./restore-start.js";
import { DesktopBackupRestoreService } from "./restore-service.js";
import { handleDesktopRestore, isDesktopRestoreCommand } from "./coordinator-restore.js";
import { handleDesktopRetention, isDesktopRetentionCommand } from "./coordinator-retention.js";
import { DesktopUpdateController } from "./update-controller.js";
import { DesktopInstallerUpdates } from "./update-installer.js";
import { desktopStorageAdmission } from "./desktop-state.js";
import { desktopRemoteRoute } from "./remote-route.js";
import {
  desktopInteractiveGrantRejected,
  desktopInteractiveRepairState,
  repairDesktopInteractivePair,
} from "./interactive-repair.js";
import type {
  DesktopState,
  DesktopStateCommand,
  DesktopCoordinatorResult,
} from "./desktop-state.js";
export type {
  DesktopState,
  DesktopStateCommand,
  DesktopCoordinatorResult,
} from "./desktop-state.js";
import { restartDesktopHome } from "./restart.js";
import { join } from "node:path";
import { z } from "zod";
import { handleDesktopRecovery } from "./coordinator-recovery.js";
import { sameDesktopLibrary as sameLibrary } from "./enrollment.js";
import {
  readDesktopLifecycleBlock,
  resumeKeptDesktopLibrary,
  desktopStorageProtectionFailure,
} from "./coordinator-lifecycle.js";
import { DesktopRecoveryService } from "./recovery.js";
import {
  DesktopAccountFailure,
  DesktopSignupClosed,
  desktopAccountSchema,
  desktopSignupPolicy,
  safeBrowserUrl,
  desktopEnrollmentUI,
  chooseDesktopHome,
} from "./account-connect.js";
import {
  desktopCoordinatorDefaults as defaults,
  type CoordinatorDependencies,
  type DesktopSessionTransport,
} from "./coordinator-runtime.js";
import type { DesktopRemovalPlan, DesktopRemovalResult } from "./removal.js";
import {
  ProtocolFailure,
  type DesktopProtocolContext,
  type DesktopProtocolRequest,
} from "./protocol.js";
import type { PreparedAccountSignIn } from "@omnesis/cloud-relay";
import type { DesktopProfile } from "./environment.js";
import type {
  DesktopEnrollmentRole,
  DesktopEnrollmentUI,
  DesktopGatewayChoice,
  DesktopPairing,
} from "./enrollment.js";
import {
  DESKTOP_MIN_FREE_DISK_MB,
  desktopInstallCollects,
  type DesktopInstall,
} from "./bootstrap.js";

import {
  removalParams,
  removeParams,
  prepareParams,
  collectingParams,
  discoveryParams,
  healthSchema,
  desktopSecretOptions,
} from "./coordinator-input.js";
import { desktopPlatform, desktopText } from "./platform/index.js";

const log = createLogger("cli:desktop");
/** How soon the app's device is looked at again while this Mac's collector is still pairing. */
const APP_DEVICE_COLLECTOR_WAIT_MS = 10_000;
/** The first and longest waits after an adoption pass the gateway refused or could not take. */
const APP_DEVICE_FIRST_BACKOFF_MS = 30_000;
const APP_DEVICE_MAX_BACKOFF_MS = 30 * 60_000;
/** Whether a command answered with the state of Omnesis here, not with an outcome of its own. */
const isDesktopState = (result: DesktopCoordinatorResult): result is DesktopState =>
  result !== null && "phase" in result && !("kind" in result);
/** What an app that does not know `startFailure` shows. */
const startFailureMessages: Readonly<Record<StartFailure, string>> = {
  damaged: "Your library's database is damaged. Restore a backup to use your library again.",
  settings: "Your library's settings file is damaged. Repair omnesis.json, or restore a backup.",
  forbidden: "Omnesis is not allowed to save in your library's folder. Check its permissions.",
  full: "There is not enough free space to start your library. Free up some space.",
  newer: "A newer version of Omnesis has used your library. Install the latest version of Omnesis.",
};
/** A library the owner stopped from Settings. */
const desktopStoppedState = (install: DesktopInstall): DesktopState => ({
  phase: "waiting",
  mode: install.mode,
  collecting: desktopInstallCollects(install),
  stopped: true,
  message: desktopText("Omnesis is stopped on this Mac."),
});
/**
 * What a join that found no library needs from the computer that keeps it, which may run the app,
 * the command-line install or a container.
 */
export const desktopLibraryNotFoundMessage =
  "If you already have a library, check that it’s encrypted and the computer that keeps it is signed in to the same Omnesis account.";
const searchModelStorageMessage = desktopText(
  `Your library is ready, but this Mac is too full to download its search model safely. Omnesis keeps at least ${Math.round(DESKTOP_MIN_FREE_DISK_MB / 1024)} GB free so your library stays safe. Free up some space, then choose Install search.`,
);

/** Native views receive verified state; credentials stay on the private bridge and scoped files. */
export class DesktopCoordinator {
  private readonly fresh: DesktopFreshInstallService;
  private readonly restore: DesktopBackupRestoreService;
  private readonly recovery: DesktopRecoveryService;
  private readonly update: Pick<DesktopUpdateController, "handle" | "close">;
  private readonly deps: CoordinatorDependencies;
  private transport: DesktopSessionTransport | undefined;
  private transportStartupCleanup?: () => Promise<void>;
  private transportIdentity: string | undefined;
  private homeChoice?: DesktopState;
  /** The app's own device on this home library, as soon as its credential is verified. */
  private appDeviceId: string | undefined;
  /** Whether the app's device needs no more work; see `adoptDesktopAppDevice`. */
  private appDeviceSettled = false;
  /** When the next adoption pass may run, and how long the last failure waited. */
  private appDeviceRetryAt = 0;
  private appDeviceBackoffMs = 0;
  /** The owner stopped Omnesis on this Mac; nothing starts it again until they ask. */
  private ownerStopped = false;
  /** Whether the last status found the library open, so one outage is recorded once. */
  private wasReady = false;
  /** Whether this app session already started a background service it found not running. */
  private startTried = false;
  /** The background service was stopped because the library it collects for is not encrypted. */
  private stoppedUnprotected = false;
  /**
   * Opening the app starts a background service that is not running: once per app session, so one
   * the owner stopped is started again by opening Omnesis, never by a later status check.
   */
  private async startOnce(signal: AbortSignal): Promise<void> {
    if (this.startTried) return;
    this.startTried = true;
    try {
      await this.deps.backgroundHandoff(this.profile, signal);
      await this.deps.startDaemon(this.profile, undefined, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      log.warn(`The background service could not be started: ${(error as Error).message}`);
    }
  }

  /** Once both are known, the gateway keeps the app's device and this Mac's collector paired. */
  private async declareManagedDevices(collectorDeviceId: string | undefined): Promise<void> {
    if (!this.appDeviceId || !collectorDeviceId) return;
    try {
      await this.deps.declareManagedDevices(this.profile, {
        appDeviceId: this.appDeviceId,
        collectorDeviceId,
      });
    } catch (error) {
      // The library works either way; the next status pass writes it again.
      log.warn(`The app's devices are not protected yet: ${(error as Error).message}`);
    }
  }

  /**
   * One adoption pass when one is due. The app's credential keeps working whatever happens here,
   * so a failure only delays the next pass: soon while the collector is still pairing, and with a
   * growing wait when the gateway refused or could not be reached.
   */
  private async adoptAppDevice(
    collectorDeviceId: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.appDeviceSettled || Date.now() < this.appDeviceRetryAt) return;
    try {
      const outcome = await this.deps.appDevice(this.profile, collectorDeviceId, signal);
      // The app can already read its roster while the collector is pairing. Identify its own
      // credential immediately, but keep declaration and bootstrap retirement gated on both.
      if (outcome.deviceId) this.appDeviceId = outcome.deviceId;
      if (outcome.settled) {
        this.appDeviceSettled = true;
        this.appDeviceBackoffMs = 0;
        return;
      }
      if (!collectorDeviceId) {
        this.appDeviceRetryAt = Date.now() + APP_DEVICE_COLLECTOR_WAIT_MS;
        return;
      }
    } catch (error) {
      if (signal.aborted) throw error;
      log.warn(`The app's own device is not ready yet: ${(error as Error).message}`);
    }
    this.appDeviceBackoffMs = Math.min(
      APP_DEVICE_MAX_BACKOFF_MS,
      this.appDeviceBackoffMs ? this.appDeviceBackoffMs * 2 : APP_DEVICE_FIRST_BACKOFF_MS,
    );
    this.appDeviceRetryAt = Date.now() + this.appDeviceBackoffMs;
  }
  constructor(
    private readonly profile: DesktopProfile,
    dependencies: Partial<CoordinatorDependencies> = {},
  ) {
    this.deps = { ...defaults, ...dependencies };
    this.fresh = new DesktopFreshInstallService(profile);
    this.restore = new DesktopBackupRestoreService(profile);
    this.recovery = new DesktopRecoveryService(profile);
    this.update =
      desktopPlatform.codeOwner === "installer"
        ? new DesktopInstallerUpdates(profile, (signal) => this.adoptInstalledRuntime(signal))
        : new DesktopUpdateController(profile, {
            dataOperation: (...args) => this.deps.updateDataOperation(...args),
            closeTransport: () => this.closeTransport(),
            startCurrent: async (signal) => {
              await this.deps.backgroundHandoff(profile, signal);
              await this.deps.startDaemon(profile, undefined, signal);
              if ((await this.deps.readInstall(profile))?.mode === "home")
                await this.waitForHome(signal);
            },
            ready: (signal) => this.status(signal),
          });
  }

  /** The first command after an installer replaced the app moves a running library to it. */
  private async adoptInstalledRuntime(signal: AbortSignal): Promise<void> {
    if ((await this.deps.adoptInstalled(this.profile, signal)) !== "adopted") return;
    // A library the owner removed Omnesis from stays stopped until they bring it back.
    if (await this.deps.readRetirement(this.profile)) return;
    if ((await this.deps.readInstall(this.profile))?.phase === "configured")
      await this.deps.startDaemon(this.profile, undefined, signal);
  }

  handle(
    request: DesktopProtocolRequest & { command: "removePreview" },
    context: DesktopProtocolContext,
  ): Promise<DesktopRemovalPlan>;
  handle(
    request: DesktopProtocolRequest & { command: "remove" },
    context: DesktopProtocolContext,
  ): Promise<DesktopRemovalResult>;
  handle(
    request: DesktopProtocolRequest & { command: DesktopStateCommand },
    context: DesktopProtocolContext,
  ): Promise<DesktopState>;
  handle(
    request: DesktopProtocolRequest,
    context: DesktopProtocolContext,
  ): Promise<DesktopCoordinatorResult>;
  async handle(
    request: DesktopProtocolRequest,
    context: DesktopProtocolContext,
  ): Promise<DesktopCoordinatorResult> {
    const result = await this.perform(request, context);
    // Whatever keeps an installed library from opening, the app still knows which one it is.
    return isDesktopState(result) && result.mode !== undefined
      ? { ...result, installationId: this.profile.instance }
      : result;
  }

  private async perform(
    request: DesktopProtocolRequest,
    context: DesktopProtocolContext,
  ): Promise<DesktopCoordinatorResult> {
    try {
      context.signal.throwIfAborted();
      assertDesktopProfileGeneration(this.profile);
      await this.adoptInstalledRuntime(context.signal);
      await this.deps.unlockKeyring(this.profile, request.command, context.signal);
      if (isDesktopFreshInstallCommand(request.command))
        return handleDesktopFreshInstall(
          this.fresh,
          this.profile,
          request.command,
          request.params,
          context.signal,
          () => this.close(false),
        );
      if (isDesktopRestoreCommand(request.command))
        return handleDesktopRestore(
          this.restore,
          request.command,
          request.params,
          context.signal,
          () => this.closeTransport(),
        );
      if (isDesktopRetentionCommand(request.command))
        return handleDesktopRetention(
          this.profile,
          request.command,
          request.params,
          context.signal,
        );
      switch (request.command) {
        case "updateStatus":
        case "updateCheck":
        case "updateApply":
        case "updateApplyCurrent":
        case "updateResume":
        case "updateRestore":
        case "updateFinish":
        case "updateCleanupPreview":
        case "updateCleanup":
          return this.update.handle(request.command, request.params, context);
        case "recoveryImport":
        case "recoveryStatus":
        case "recoveryPrepare":
        case "recoveryCommit":
        case "recoveryCancel":
          return handleDesktopRecovery(
            this.recovery,
            request.command,
            request.params,
            context.signal,
          );
        case "removePreview": {
          const params = removalParams.parse(request.params ?? {});
          return this.deps.removalPreview(this.profile, { ...params, signal: context.signal });
        }
        case "remove": {
          const params = removeParams.parse(request.params);
          await this.closeTransport();
          context.signal.throwIfAborted();
          return this.deps.removeInstall(this.profile, { ...params, signal: context.signal });
        }
        case "dismissHomeChoice":
          this.homeChoice = undefined;
          return await this.status(context.signal);
        // The keyring prompt every owner-started command opens has been answered by now.
        case "unlock":
        case "status":
          return await this.status(context.signal);
        case "prepare":
          this.ownerStopped = false;
          return await this.prepare(request.params, context);
        case "connect":
          this.ownerStopped = false;
          return await this.connect(request.params, context);
        case "openPortal":
          return await this.openPortal(context);
        case "setCollecting":
          return await this.setCollecting(request.params, context);
        case "restartCollector": {
          z.object({})
            .strict()
            .parse(request.params ?? {});
          const blocked = await this.currentLifecycleBlock();
          if (blocked)
            throw new Error("Finish the pending library operation before restarting collection");
          const install = await this.deps.readInstall(this.profile);
          if (!install || install.phase !== "configured")
            throw new Error(desktopText("Configure this Mac before restarting collection"));
          return await this.deps.restartCollector(this.profile, context.signal);
        }
        case "restart": {
          z.object({})
            .strict()
            .parse(request.params ?? {});
          this.ownerStopped = false;
          return await restartDesktopHome(this.profile, context.signal, {
            ...this.deps,
            blocked: () => this.currentLifecycleBlock(),
            close: () => this.closeTransport(),
            waitForHome: (signal) => this.waitForHome(signal),
            status: (signal) => this.status(signal),
          });
        }
        case "stop": {
          const install = await this.deps.readInstall(this.profile);
          if (!install) return await this.setupChoice();
          if (!(await this.deps.stopDaemon(this.profile, context.signal)))
            return {
              phase: "error",
              mode: install.mode,
              message: "Omnesis could not confirm that background collection stopped. Try again.",
            };
          await this.closeTransport();
          this.ownerStopped = true;
          return desktopStoppedState(install);
        }
        case "respond":
        case "cancel":
          throw new Error("Interactions are handled by the desktop connection");
        default:
          return assertNever(request.command);
      }
    } catch (error) {
      // The app shows a short message; the cause stays in the bridge's private log.
      if (!context.signal.aborted)
        log.error(
          `Desktop command ${request.command} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
        );
      if (
        error instanceof DesktopFreshInstallFailure ||
        error instanceof DesktopProcessAuthorityFailure
      )
        throw error;
      if (
        context.signal.aborted ||
        request.command === "restartCollector" ||
        request.command === "remove" ||
        request.command === "removePreview" ||
        request.command.startsWith("fresh") ||
        request.command.startsWith("restore") ||
        request.command.startsWith("recovery") ||
        request.command.startsWith("update")
      )
        throw error;
      // Declining a question, such as whether two codes match, is the owner's answer and no failure.
      if (error instanceof ProtocolFailure && error.code === "CANCELLED") throw error;
      if (request.command === "setCollecting") {
        // The app reports a failed change where it was asked for; the library stays usable as it was.
        const reason =
          error instanceof DesktopAccountFailure ? error.message : desktopFailureReason(error);
        throw reason === undefined ? error : new ProtocolFailure("EXPLAINED", reason);
      }
      const protectionFailure = desktopStorageProtectionFailure(error);
      if (protectionFailure) return protectionFailure;
      if (error instanceof SecretStoreUnavailableError && desktopPlatform.secretRecovery)
        return { phase: "error", message: desktopPlatform.secretRecovery };
      if (error instanceof DesktopRestoreFailure) return { phase: "error", message: error.message };
      if (error instanceof DesktopAccountFailure) return { phase: "error", message: error.message };
      const retainedNearbyCleanup =
        this.transportStartupCleanup !== undefined ||
        (this.transport !== undefined && this.transportIdentity === undefined);
      if (
        error instanceof ManagedDesktopNearbyCleanupError ||
        (retainedNearbyCleanup && desktopNearbyCleanupRetry(error) !== undefined)
      )
        return {
          phase: "error",
          message:
            "Omnesis could not finish checking your connection. Try again to check its status.",
        };
      return {
        phase: "error",
        message:
          desktopFailureReason(error) ??
          "Omnesis could not finish this step. Try again to check the current status.",
        ...desktopFolderProblem(error),
      };
    }
  }

  async close(discardFresh = true): Promise<void> {
    if (discardFresh) this.fresh.close();
    await this.restore.close();
    this.recovery.close();
    this.update.close();
    await this.closeTransport();
    if (this.transportStartupCleanup) {
      await this.transportStartupCleanup();
      this.transportStartupCleanup = undefined;
    }
  }

  private async closeTransport(): Promise<void> {
    const transport = this.transport;
    // An undefined identity marks this exact retained transport as draining.
    this.transportIdentity = undefined;
    await transport?.close();
    if (this.transport === transport) this.transport = undefined;
  }

  private async setupChoice(): Promise<DesktopState> {
    const choice: DesktopState = this.homeChoice ?? { phase: "welcome" };
    return (await this.deps.hasCommandLineSetup()) ? { ...choice, commandLineSetup: true } : choice;
  }

  private async status(signal: AbortSignal): Promise<DesktopState> {
    const retirement = await this.currentLifecycleBlock();
    if (retirement) return retirement;
    const install = await this.deps.readInstall(this.profile);
    if (!install) return this.setupChoice();
    if (install.phase !== "configured" || !(await this.deps.protected(this.profile))) {
      if (install.phase === "configured" && (await this.deps.keyMissing(this.profile)))
        return {
          phase: "error",
          mode: install.mode,
          keyMissing: true,
          message: desktopText("Your library's key is no longer in your Mac's Keychain."),
        };
      return {
        phase: "error",
        mode: install.mode,
        ...((await this.deps.keyringLocked(this.profile)) ? { locked: true } : {}),
        // A keyring made now cannot open a library an earlier one protects.
        message:
          (install.phase === "configured" ? undefined : desktopPlatform.secretRecovery) ??
          desktopText("Unlock your Mac's Keychain to protect your Omnesis library."),
      };
    }
    signal.throwIfAborted();
    if (this.ownerStopped) return desktopStoppedState(install);
    if (install.mode === "joined") {
      if (!(await this.deps.daemonListening(this.profile))) await this.startOnce(signal);
      return this.joinedState(signal);
    }
    try {
      healthSchema.parse(await this.deps.request(this.profile, "/health", { signal }));
      let account = desktopAccountSchema.parse(
        await this.deps.request(this.profile, "/admin/cloud-relay", { signal }),
      );
      if (!account.account?.linked) {
        account = desktopAccountSchema.parse(
          await this.deps.request(this.profile, "/admin/cloud-relay?signup=1", { signal }),
        );
        return {
          phase: "accountRequired",
          mode: "home",
          encrypted: true,
          signup: {
            policy: desktopSignupPolicy(account.signup),
            ...(account.config?.acmeTermsUrl
              ? { acmeTermsUrl: safeBrowserUrl(account.config.acmeTermsUrl) }
              : {}),
          },
        };
      }
      const searchModel = await this.deps.searchModel(this.profile, { signal });
      if (searchModel.state === "downloading")
        return {
          phase: "preparing",
          mode: "home",
          encrypted: true,
          searchModel,
          message: "Your local search model is downloading.",
        };
      if (searchModel.state === "needs-download")
        return {
          phase: "error",
          mode: "home",
          encrypted: true,
          searchModel,
          message:
            "Local search isn't installed yet. Choose Install search to finish setting it up.",
        };
      const collectorDeviceId = await this.deps.localCollectorDeviceId(this.profile);
      await this.adoptAppDevice(collectorDeviceId, signal);
      await this.declareManagedDevices(collectorDeviceId);
      const connection = await this.deps.connection(this.profile);
      const storageAdmission = await this.deps.request(this.profile, "/status", { signal }).then(
        (value) => desktopStorageAdmission(value),
        (error: unknown) => {
          if (signal.aborted) throw error;
          return desktopStorageAdmission(undefined);
        },
      );
      const removed = await this.currentLifecycleBlock();
      if (removed) return removed;
      signal.throwIfAborted();
      this.wasReady = true;
      return {
        phase: "ready",
        mode: "home",
        encrypted: true,
        collecting: true,
        storageAdmission,
        remoteRoute: desktopRemoteRoute(account),
        connection: {
          ...connection,
          ...(this.appDeviceId ? { deviceId: this.appDeviceId } : {}),
          collectorDeviceId,
        },
      };
    } catch (error) {
      if (signal.aborted) throw error;
      if (this.wasReady) {
        this.wasReady = false;
        log.warn(`The open library did not answer as expected: ${(error as Error).message}`);
      }
      const startFailure = await this.deps.libraryStartFailure(this.profile, signal);
      if (startFailure !== "forbidden") await this.startOnce(signal);
      return {
        phase: "waiting",
        mode: "home",
        ...(startFailure ? { startFailure } : {}),
        message: startFailure
          ? startFailureMessages[startFailure]
          : "Your private library is starting. Try again in a moment.",
      };
    }
  }

  private async prepare(params: unknown, context: DesktopProtocolContext): Promise<DesktopState> {
    const input = prepareParams.parse(params);
    const blocked = await this.resumeKeptLibrary(context.signal, input.mode);
    if (blocked) return blocked;
    const existing = await this.deps.readInstall(this.profile);
    if (input.mode === "joined" && !existing)
      return {
        phase: "waiting",
        message: desktopLibraryNotFoundMessage,
      };
    const progress = desktopSetupProgress(context, input.mode);
    try {
      progress.step("install");
      await this.deps.prepareInstall(this.profile, {
        mode: input.mode,
        totalMemoryBytes: this.deps.memoryBytes(),
        signal: context.signal,
      });
      progress.step("background");
      await this.deps.prepareRuntime(this.profile, context.signal);
      await this.deps.backgroundHandoff(this.profile, context.signal);
      progress.step("start");
      await this.deps.startDaemon(this.profile, undefined, context.signal);
      if (input.mode === "home") {
        // The supervisor keeps retrying after setup. Hand a slow first boot back to the
        // app's status polling instead of making the owner retry an already installed library.
        const deadline = AbortSignal.timeout(180_000);
        try {
          await this.waitForHome(context.signal, deadline);
        } catch (error) {
          if (!deadline.aborted || context.signal.aborted) throw error;
          this.startTried = true;
          log.warn("The local library is still starting after initial setup");
          return { phase: "waiting", mode: "home" };
        }
        progress.step("search");
        return await this.homeState(context.signal);
      }
      return await this.status(context.signal);
    } finally {
      progress.end();
    }
  }

  /** A home library's state, after starting its search model's download if it still needs one. */
  private async homeState(signal: AbortSignal): Promise<DesktopState> {
    const model = await this.deps.searchModel(this.profile, { start: true, signal });
    const state = await this.status(signal);
    if (model.state === "needs-download" && model.reason === "storage" && state.phase === "error")
      return { ...state, message: searchModelStorageMessage };
    return state;
  }

  private async waitForHome(
    parentSignal: AbortSignal,
    deadline = AbortSignal.timeout(180_000),
  ): Promise<void> {
    const signal = AbortSignal.any([parentSignal, deadline]);
    for (;;) {
      signal.throwIfAborted();
      try {
        healthSchema.parse(await this.deps.request(this.profile, "/health", { signal }));
        return;
      } catch {
        signal.throwIfAborted();
        await this.deps.sleep(signal);
      }
    }
  }

  private async connect(params: unknown, context: DesktopProtocolContext): Promise<DesktopState> {
    const { collect, intent } = discoveryParams.parse(params ?? {});
    if ((await this.deps.readInstall(this.profile))?.phase === "configured") {
      const handoff = await this.deps.backgroundHandoff(this.profile, context.signal);
      if (handoff) {
        await this.deps.startDaemon(this.profile, undefined, context.signal);
        if (handoff.mode === "home") await this.waitForHome(context.signal);
        return this.status(context.signal);
      }
    }
    if (await startCommittedDesktopRestore(this.profile, context.signal, this.deps))
      return this.status(context.signal);
    const blocked = await this.resumeKeptLibrary(context.signal);
    if (blocked) return blocked;
    const install = await this.deps.readInstall(this.profile);
    if (install?.mode === "home") {
      if (!(await this.deps.protected(this.profile)))
        return {
          phase: "error",
          mode: "home",
          message: desktopText("Unlock your Mac's Keychain before connecting your account."),
        };
      await this.deps.startDaemon(this.profile, undefined, context.signal);
      await this.waitForHome(context.signal);
      const state = await this.status(context.signal);
      if (state.phase !== "accountRequired" || params === undefined) return state;
      try {
        await this.deps.connectAccount(this.profile, params, context, {
          request: this.deps.request,
        });
      } catch (error) {
        if (!(error instanceof DesktopSignupClosed)) throw error;
        // The view was older than the relay's choice: show the closed screen, not an error.
        const current = await this.status(context.signal);
        return current.phase === "accountRequired"
          ? { ...current, signup: { ...current.signup, policy: "closed" } }
          : current;
      }
      // Search is installed once the library is connected: until then status stops at the account.
      return this.homeState(context.signal);
    }
    if (install) {
      await this.deps.prepareInstall(this.profile, {
        mode: "joined",
        totalMemoryBytes: this.deps.memoryBytes(),
        signal: context.signal,
      });
      if (!(await this.deps.protected(this.profile)))
        return {
          phase: "error",
          mode: "joined",
          message: desktopText("Unlock your Mac's Keychain before connecting this Mac."),
        };
    }
    const relayUrl = this.deps.relayUrl();
    if (!relayUrl) throw new Error("Account sign-in is not configured");
    const ui = desktopEnrollmentUI(context);
    try {
      if (install?.mode === "joined" && intent === "existing") {
        const previous = await this.savedPair("interactive");
        const checked = await this.joinedState(context.signal);
        if (checked.pairingRepairRequired) {
          if (!previous) return checked;
          await repairDesktopInteractivePair(
            this.profile,
            previous,
            { relayUrl, ui, signal: context.signal },
            this.deps,
          );
          const repaired = await this.joinedState(context.signal);
          if (repaired.phase !== "ready") return repaired;
          await this.deps.startDaemon(this.profile, undefined, context.signal);
          return this.joinedState(context.signal);
        }
      }
      return await this.findAndJoin(install, relayUrl, ui, context, collect);
    } finally {
      ui.finish();
    }
  }

  /**
   * Signs in to find the library this Mac joins, then pairs the app with it and, unless the person
   * chose only to use the library here, this Mac's collector too.
   */
  private async findAndJoin(
    install: DesktopInstall | null,
    relayUrl: string,
    ui: ReturnType<typeof desktopEnrollmentUI>,
    context: DesktopProtocolContext,
    collect: boolean | undefined,
  ): Promise<DesktopState> {
    let selectedHome: DesktopGatewayChoice | undefined;
    let signIn: PreparedAccountSignIn | undefined;
    if (!install) {
      this.homeChoice = undefined;
      const homes = await this.deps
        .discover({
          relayUrl,
          name: this.deps.name(),
          signal: context.signal,
          ui,
        })
        .catch((error: unknown) => {
          context.signal.throwIfAborted();
          log.warn(
            `Finding the account's libraries failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          throw new DesktopAccountFailure(undefined, desktopFailureReason(error));
        });
      ui.finish();
      if (homes.kind === "no-home") {
        this.homeChoice = { phase: "chooseHome", message: desktopLibraryNotFoundMessage };
        return this.setupChoice();
      }
      const selected = await chooseDesktopHome(context, homes.homes, context.signal, true);
      context.signal.throwIfAborted();
      if (selected === "createSeparate") {
        this.homeChoice = { phase: "chooseHome", separateLibrary: true };
        return this.setupChoice();
      }
      if (!selected.online)
        return {
          phase: "error",
          message: "That library is offline. Wake the computer that keeps it and sign in again.",
        };
      selectedHome = selected;
      signIn = homes.signIn;
      install = await this.deps.prepareInstall(this.profile, {
        mode: "joined",
        totalMemoryBytes: this.deps.memoryBytes(),
        signal: context.signal,
        ...(collect === false ? { collect } : {}),
      });
      await this.deps.prepareRuntime(this.profile, context.signal);
      await this.deps.backgroundHandoff(this.profile, context.signal);
    }
    let interactive = await this.savedPair("interactive");
    // Until the app first joins, a new choice replaces the one an unfinished join recorded.
    if (!interactive && collect !== undefined && desktopInstallCollects(install) !== collect)
      install = await this.deps.setCollecting(this.profile, collect, context.signal);
    if (!interactive)
      interactive = await this.reachingLibrary(
        context,
        this.enrollInteractive(
          relayUrl,
          ui,
          context,
          desktopInstallCollects(install) && !(await this.savedPair("collector")),
          selectedHome,
          signIn,
        ),
      );
    if (desktopInstallCollects(install))
      await this.reachingLibrary(context, this.pairCollector(interactive, relayUrl, ui, context));
    else await this.persist("interactive", interactive, context.signal);
    const admitted = await this.joinedState(context.signal);
    if (admitted.phase !== "ready") return admitted;
    await this.deps.startDaemon(this.profile, undefined, context.signal);
    return this.joinedState(context.signal);
  }

  /** Names what stood in the way of a step that needs the library elsewhere, when it is known. */
  private async reachingLibrary<T>(context: DesktopProtocolContext, step: Promise<T>): Promise<T> {
    try {
      return await step;
    } catch (error) {
      context.signal.throwIfAborted();
      const reason = desktopLibraryFailureReason(error);
      if (reason === undefined) throw error;
      log.warn(`Joining the library failed: ${error instanceof Error ? error.message : "unknown"}`);
      throw new DesktopAccountFailure(undefined, reason);
    }
  }

  /**
   * Pairs this Mac's collector with the library the app already joined, unless it already is.
   * With `again` it signs in once more under the same device key, so the library gives the
   * collector its earlier identity back, with its sources.
   */
  private async pairCollector(
    interactive: DesktopPairing,
    relayUrl: string,
    ui: DesktopEnrollmentUI,
    context: DesktopProtocolContext,
    again = false,
  ): Promise<void> {
    let collector = again ? null : await this.savedPair("collector");
    if (!collector) {
      collector = await this.deps.enroll({
        role: "collector",
        expectedGateway: {
          gatewayUrl: interactive.gatewayUrl,
          gatewayFingerprint: interactive.gatewayFingerprint,
          ...(interactive.tlsSpkiFingerprint === undefined
            ? {}
            : { tlsSpkiFingerprint: interactive.tlsSpkiFingerprint }),
        },
        relayUrl,
        name: this.deps.name(),
        deviceKeyFile: join(this.profile.configDir, "cloud-relay", "collector.key"),
        signal: context.signal,
        deviceKeySecretOptions: desktopSecretOptions(this.profile),
        deviceKeyPublication: (work) => this.deps.publish(this.profile, context.signal, work),
        ui,
        onEvent: () => {},
      });
      if (!sameLibrary(collector, interactive))
        throw new Error(desktopText("Choose the same library for this Mac's two permissions"));
      await this.persist("collector", collector, context.signal);
    }
    if (!sameLibrary(collector, interactive)) throw new Error("The paired library changed");
    await this.persist("interactive", interactive, context.signal);
    await this.persist("collector", collector, context.signal);
  }

  /**
   * Turns collecting on or off for a Mac joined to a library elsewhere. Turning it on signs this
   * Mac's collector in first and records the choice only once it is paired. Turning it off expects
   * the app to have already settled the library's record of this Mac's collector, with the person's
   * choice about the sources it hosted; it then discards the local collector identity. Either way
   * the background service restarts so it runs, or stops running, the collector.
   */
  private async setCollecting(
    params: unknown,
    context: DesktopProtocolContext,
  ): Promise<DesktopState> {
    const { collect, reconnect } = collectingParams.parse(params);
    const again = collect && reconnect === true;
    const blocked = await this.currentLifecycleBlock();
    if (blocked) return blocked;
    const install = await this.deps.readInstall(this.profile);
    if (!install || install.phase !== "configured" || install.mode !== "joined")
      throw new Error(
        desktopText("Only a Mac connected to a library elsewhere can change whether it collects"),
      );
    // The library learns of the change from the app, which reaches it only while Omnesis runs.
    if (this.ownerStopped) throw new Error(desktopText("Start Omnesis on this Mac first."));
    if (desktopInstallCollects(install) === collect && !again)
      return this.joinedState(context.signal);
    if (collect) {
      const interactive = await this.savedPair("interactive");
      if (!interactive)
        throw new Error(desktopText("Connect this Mac to its library before collecting"));
      const relayUrl = this.deps.relayUrl();
      if (!relayUrl) throw new Error("Account sign-in is not configured");
      const ui = desktopEnrollmentUI(context);
      try {
        await this.reachingLibrary(
          context,
          this.pairCollector(interactive, relayUrl, ui, context, again),
        );
      } finally {
        ui.finish();
      }
    }
    for (let attempt = 1; ; attempt++) {
      // A service the library refuses exits by itself and is started again later, so there can be
      // nothing to stop, or one that starts right after. The change is refused while one runs.
      await this.deps.stopDaemon(this.profile, context.signal);
      try {
        await this.deps.setCollecting(this.profile, collect, context.signal);
        break;
      } catch (error) {
        if (!(error instanceof GatewayLockHeldError) || attempt === 3) throw error;
      }
    }
    await this.deps.startDaemon(this.profile, undefined, context.signal);
    return this.joinedState(context.signal);
  }

  private async savedPair(role: DesktopEnrollmentRole): Promise<DesktopPairing | null> {
    return readDesktopRolePair(this.profile, role, this.deps);
  }

  /**
   * Pairs the app, and with `collect` this Mac's collector in the same sign-in and approval. A
   * library too old for that pairs only the app, and `pairCollector` then signs the collector in.
   */
  private async enrollInteractive(
    relayUrl: string,
    ui: DesktopEnrollmentUI,
    context: DesktopProtocolContext,
    collect: boolean,
    selectedHome?: DesktopGatewayChoice,
    signIn?: PreparedAccountSignIn,
  ): Promise<DesktopPairing> {
    const keyFile = (name: string) => join(this.profile.configDir, "cloud-relay", `${name}.key`);
    const { companion, ...pairing } = await this.deps.enroll({
      role: "interactive",
      selectedHome,
      ...(signIn ? { signIn } : {}),
      ...(collect ? { collector: { deviceKeyFile: keyFile("collector") } } : {}),
      relayUrl,
      name: this.deps.name(),
      deviceKeyFile: keyFile("cli"),
      signal: context.signal,
      deviceKeySecretOptions: desktopSecretOptions(this.profile),
      deviceKeyPublication: (work) => this.deps.publish(this.profile, context.signal, work),
      ui,
      onEvent: () => {},
    });
    await this.persist("interactive", pairing, context.signal);
    if (companion) await this.persist("collector", companion, context.signal);
    return pairing;
  }

  private async persist(
    role: DesktopEnrollmentRole,
    pairing: DesktopPairing,
    signal: AbortSignal,
  ): Promise<void> {
    return persistDesktopRolePair(this.profile, role, pairing, signal, this.deps);
  }

  private async joinedState(signal: AbortSignal): Promise<DesktopState> {
    if (!(await this.deps.protected(this.profile)))
      return {
        phase: "error",
        mode: "joined",
        message: desktopText("Unlock your Mac's Keychain to protect this Mac's information."),
      };
    const install = await this.deps.readInstall(this.profile);
    const collecting = install ? desktopInstallCollects(install) : true;
    const pairing = await this.savedPair("interactive"),
      collector = collecting ? await this.savedPair("collector") : null;
    if (!pairing || (collecting && (!collector || !sameLibrary(pairing, collector))))
      return {
        phase: "waiting",
        mode: "joined",
        pendingSignIn: pairing ? "collector" : "interactive",
        ...(pairing?.homeName ? { homeName: pairing.homeName } : {}),
        message: desktopText("Sign in to finish connecting this Mac to your library."),
      };
    if (!pairing.scopes.includes("admin") || !pairing.scopes.includes("read"))
      throw new Error("Interactive permissions are incomplete");
    if (collector && (!collector.scopes.includes("read") || !collector.scopes.includes("write:*")))
      throw new Error("Collection permissions are incomplete");
    const token = await this.deps.readToken(
      join(this.profile.configDir, "token"),
      desktopSecretOptions(this.profile),
    );
    if (token?.trim() !== pairing.token) throw new Error("The interactive credential needs repair");
    const identity = `${pairing.deviceId}:${pairing.token}`;
    if (this.transportIdentity !== identity) {
      if (this.transportStartupCleanup) {
        await this.transportStartupCleanup();
        this.transportStartupCleanup = undefined;
      }
      await this.closeTransport();
      try {
        this.transport = await this.deps.startTransport(this.profile);
        this.transportIdentity = identity;
      } catch (error) {
        this.transportStartupCleanup = desktopNearbyCleanupRetry(error);
        signal.throwIfAborted();
        if (!this.transportStartupCleanup && desktopInteractiveGrantRejected(error))
          return desktopInteractiveRepairState;
        if (desktopObstacle(error) !== "impostor") throw error;
        log.warn(`The library's address is answered by somebody else: ${String(error)}`);
        return {
          phase: "error",
          mode: "joined",
          collecting,
          ...(pairing.homeName ? { homeName: pairing.homeName } : {}),
          message: desktopFailureReason(error)!,
        };
      }
    }
    try {
      await this.transport?.refreshNearby?.(signal);
    } catch (error) {
      if (error instanceof ManagedDesktopNearbyCleanupError) {
        // The exact transport remains retained, but cannot be treated as reusable or replaced.
        this.transportIdentity = undefined;
        throw error;
      }
      signal.throwIfAborted();
    }
    const nearby = this.transport?.nearbyState?.();
    try {
      await this.deps.verifyTransport(this.transport!, pairing, signal);
    } catch (error) {
      await this.closeTransport();
      if (signal.aborted) throw error;
      log.warn(
        `The connection to the library on the other computer was dropped: ${(error as Error).message}`,
      );
      if (desktopInteractiveGrantRejected(error)) return desktopInteractiveRepairState;
      return this.unreached(pairing, collecting, nearby);
    }
    let protection = await this.deps.remoteProtection(this.transport!, pairing, signal);
    // One request lost on the way must not close a library that is open.
    if (protection === "silent")
      protection = await this.deps.remoteProtection(this.transport!, pairing, signal);
    if (protection === "silent") {
      // No answer says nothing about how the library is stored. Without proof it stays closed until
      // the next check; its collector asks for proof of its own.
      await this.closeTransport();
      signal.throwIfAborted();
      log.warn("The library on the other computer did not say how it is stored");
      return this.unreached(pairing, collecting, nearby);
    }
    if (protection !== "encrypted") {
      await this.closeTransport();
      await this.deps.stopDaemon(this.profile, signal);
      this.startTried = true;
      this.stoppedUnprotected = true;
      return {
        phase: "error",
        mode: "joined",
        ...(pairing.homeName ? { homeName: pairing.homeName } : {}),
        encrypted: false,
        message:
          protection === "unprotected"
            ? desktopText(
                "The library on the computer that keeps it isn't encrypted. Turn on encrypted storage there, then connect this Mac.",
              )
            : "The computer that keeps your library couldn't confirm its storage is encrypted. Update Omnesis on that computer, then try again.",
      };
    }
    if (this.stoppedUnprotected) {
      // Its owner encrypted that library since, so the next check may start collecting for it.
      this.stoppedUnprotected = false;
      this.startTried = false;
    }
    const removed = await this.currentLifecycleBlock();
    if (removed) return { ...removed, ...(pairing.homeName ? { homeName: pairing.homeName } : {}) };
    signal.throwIfAborted();
    return {
      phase: "ready",
      mode: "joined",
      ...(nearby ? { nearby } : {}),
      ...(pairing.homeName ? { homeName: pairing.homeName } : {}),
      encrypted: true,
      collecting,
      connection: {
        url: this.transport!.url,
        token: pairing.token,
        deviceId: pairing.deviceId,
        ...(collector ? { collectorDeviceId: collector.deviceId } : {}),
        certificatePEM: pairing.gatewayCertificate,
        capture: {
          url: pairing.gatewayUrl,
          fingerprint: pairing.gatewayFingerprint,
          ...(pairing.tlsSpkiFingerprint ? { spkiFingerprint: pairing.tlsSpkiFingerprint } : {}),
          ...(pairing.directCandidates ? { directCandidates: pairing.directCandidates } : {}),
        },
      },
    };
  }
  /** The library on the other computer cannot be asked at the moment. */
  private unreached(
    pairing: DesktopPairing,
    collecting: boolean,
    nearby: DesktopState["nearby"],
  ): DesktopState {
    return {
      phase: "waiting",
      mode: "joined",
      collecting,
      ...(nearby ? { nearby } : {}),
      ...(pairing.homeName ? { homeName: pairing.homeName } : {}),
      message:
        "Make sure the computer that keeps your library is on and connected to the internet. Omnesis reconnects by itself.",
    };
  }
  private currentLifecycleBlock(): Promise<DesktopState | null> {
    return readDesktopLifecycleBlock(this.profile, this.deps, () => this.closeTransport());
  }
  private resumeKeptLibrary(
    signal: AbortSignal,
    expectedMode?: "home" | "joined",
  ): Promise<DesktopState | null> {
    return resumeKeptDesktopLibrary(this.profile, { signal, expectedMode }, this.deps, () =>
      this.closeTransport(),
    );
  }

  private async openPortal(context: DesktopProtocolContext): Promise<DesktopState> {
    await openDesktopPortal(this.profile, context, {
      ...this.deps,
      readPair: () => this.savedPair("interactive"),
    });
    return this.status(context.signal);
  }
}
