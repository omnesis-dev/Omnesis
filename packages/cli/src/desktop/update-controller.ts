// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createLogger } from "@omnesis/core";
import { z } from "zod";
import { assessUpdate } from "../update/detect.js";
import { DesktopCodeCleanup, type DesktopCodeCleanupSummary } from "./code-cleanup.js";
import { readDesktopInstall, withDesktopInstallLease } from "./bootstrap.js";
import { desktopRootIdentity, readDesktopRetirement, sameDesktopRoot } from "./retirement.js";
import { desktopRestoreBlocked } from "./restore-intent.js";
import { assertDesktopMutationAllowed } from "./update-admission.js";
import { readCurrentDesktopMetadata, readDesktopActiveRuntime } from "./update-active.js";
import { desktopUpdateConfirmation, handoffDesktopUpdate } from "./update-handoff.js";
import {
  desktopInstallerAction,
  requestDesktopInstallerReceipt,
  type DesktopInstallerReceipt,
} from "./update-native.js";
import { DesktopUpdateFailure } from "./update-errors.js";
import { observeDesktopUpdate } from "./update-observation.js";
import {
  planDesktopCurrentApplicationReplacement,
  planDesktopUpdate,
  type DesktopUpdateMetadata,
} from "./update-plan.js";
import {
  retainDesktopUpdateBeforeReplacement,
  registerVerifiedDesktopSnapshot,
} from "./snapshot-retention.js";
import { recoverDesktopUpdate } from "./update-recovery.js";
import { runDesktopUpdateDataOperation } from "./update-data-operation.js";
import {
  discoverDesktopUpdate,
  downloadDesktopUpdate,
  type DesktopUpdateRelease,
} from "./update-release.js";
import {
  desktopRuntimeEpoch,
  desktopUpdateRecovery,
  readDesktopUpdateState,
  writeDesktopUpdateState,
  type DesktopUpdateState,
} from "./update-state.js";
import { ProtocolFailure, type DesktopProtocolContext } from "./protocol.js";
import { DesktopProcessAuthorityFailure } from "./process-authority-errors.js";
import { DesktopRestoreFailure } from "./restore-errors.js";
import { DesktopSnapshotRetentionFailure } from "./snapshot-retention-errors.js";
import type { DesktopProfile } from "./environment.js";

const log = createLogger("cli:desktop:update");

export type DesktopUpdateCommand =
  | "updateStatus"
  | "updateCheck"
  | "updateApply"
  | "updateApplyCurrent"
  | "updateResume"
  | "updateRestore"
  | "updateFinish"
  | "updateCleanupPreview"
  | "updateCleanup";
/**
 * `application-replaced`: the app in Applications has a different, same-version or newer runtime,
 * and `updateApplyCurrent` moves the library to it. `application-older`: it is older, which an
 * update never does, so nothing is offered. `application-relaunch`: an installer replaced the files
 * of this open app with `currentVersion`, which takes over once the app is opened again.
 */
export interface DesktopUpdateResult {
  kind: "desktopUpdate";
  phase:
    | "idle"
    | "available"
    | "application-replaced"
    | "application-older"
    | "application-relaunch"
    | DesktopUpdateState["phase"];
  currentVersion: string;
  targetVersion?: string;
  message: string;
  confirmationId?: string;
  recovery?: ReturnType<typeof desktopUpdateRecovery>;
  codeCleanup?: DesktopCodeCleanupSummary;
  /** A downloaded installer for the app to open, where installers replace the application. */
  installerPath?: string;
}
/** Steps the app names while one update action runs from start to finish. */
export type DesktopUpdateStage =
  "download" | "verify" | "prepare" | "pause" | "switch" | "start" | "finish";
interface UpdateOperations {
  dataOperation: typeof runDesktopUpdateDataOperation;
  metadata: typeof readCurrentDesktopMetadata;
  epoch: typeof desktopRuntimeEpoch;
  discover: typeof discoverDesktopUpdate;
  download: typeof downloadDesktopUpdate;
  observe: typeof observeDesktopUpdate;
  closeTransport(): Promise<void>;
  startCurrent(signal: AbortSignal): Promise<void>;
  ready(signal: AbortSignal): Promise<{ phase: string; encrypted?: boolean }>;
}
const confirmation = z.object({ confirmationId: z.string().regex(/^[a-f0-9]{64}$/) }).strict();

/** Portable update policy and durable transitions; native callbacks assess/open sealed applications. */
export class DesktopUpdateController {
  private available:
    { release: DesktopUpdateRelease; epoch: string; confirmationId: string } | undefined;
  private receipt: { operationId: string; receipt: DesktopInstallerReceipt } | undefined;
  private readonly deps: UpdateOperations;
  constructor(
    private readonly profile: DesktopProfile,
    operations: Pick<UpdateOperations, "closeTransport" | "startCurrent" | "ready"> &
      Partial<UpdateOperations>,
  ) {
    this.deps = {
      dataOperation: runDesktopUpdateDataOperation,
      metadata: readCurrentDesktopMetadata,
      epoch: desktopRuntimeEpoch,
      discover: discoverDesktopUpdate,
      download: downloadDesktopUpdate,
      observe: observeDesktopUpdate,
      ...operations,
    };
  }
  close(): void {
    this.available = undefined;
    this.receipt = undefined;
  }

  async handle(
    command: DesktopUpdateCommand,
    params: unknown,
    context: DesktopProtocolContext,
  ): Promise<DesktopUpdateResult> {
    try {
      return await this.dispatch(command, params, context);
    } catch (error) {
      if (
        context.signal.aborted ||
        error instanceof DesktopUpdateFailure ||
        error instanceof ProtocolFailure ||
        error instanceof DesktopRestoreFailure ||
        error instanceof DesktopProcessAuthorityFailure ||
        error instanceof DesktopSnapshotRetentionFailure
      )
        throw error;
      log.warn(`Desktop ${command} failed: ${(error as Error).message}`);
      throw Object.assign(new DesktopUpdateFailure("UPDATE_FAILED"), { cause: error });
    }
  }

  private async dispatch(
    command: DesktopUpdateCommand,
    params: unknown,
    context: DesktopProtocolContext,
  ): Promise<DesktopUpdateResult> {
    context.signal.throwIfAborted();
    if (command === "updateCleanupPreview" || command === "updateCleanup") {
      return new DesktopCodeCleanup(this.profile, {
        ready: this.deps.ready,
        epoch: this.deps.epoch,
      }).handle(command, params, context.signal);
    }
    if (["updateStatus", "updateCheck", "updateApplyCurrent"].includes(command))
      z.object({})
        .strict()
        .parse(params ?? {});
    if (command === "updateStatus") return this.status();
    if (command === "updateCheck") return this.check(context.signal);
    if (command === "updateApplyCurrent") return this.applyCurrent(context);
    const input = confirmation.parse(params);
    if (command === "updateApply") return this.apply(input.confirmationId, context);
    if (command === "updateResume" || command === "updateRestore") {
      const current = await readDesktopUpdateState(this.profile);
      if (current && desktopUpdateRecovery(current) === "none")
        throw new DesktopUpdateFailure("UPDATE_ROLLBACK_UNAVAILABLE");
      await this.deps.closeTransport();
      const state = await recoverDesktopUpdate(
        this.profile,
        { ...input, signal: context.signal },
        {
          executeRollback: (profile, id, signal) =>
            this.deps.dataOperation(profile, id, "update-rollback", signal),
          verifyPrevious: (state) =>
            desktopInstallerAction(
              context,
              "verifyPreviousDesktopApplication",
              this.previousPayload(state),
              "verified",
            ),
          openPrevious: (state) =>
            desktopInstallerAction(
              context,
              "openPreviousDesktopApplication",
              this.previousPayload(state),
              "opened",
            ),
        },
      );
      return this.result(state);
    }
    return this.finish(input.confirmationId, context.signal);
  }

  private async current() {
    const metadata = await this.deps.metadata(),
      epoch = this.deps.epoch();
    if (!epoch) throw new DesktopUpdateFailure("UPDATE_NOT_PACKAGED");
    const active = await readDesktopActiveRuntime(this.profile);
    if (!active) throw new DesktopUpdateFailure("UPDATE_NOT_STARTED");
    return { metadata, epoch, active };
  }
  private async status(): Promise<DesktopUpdateResult> {
    const metadata = await this.deps.metadata(),
      epoch = this.deps.epoch(),
      active = await readDesktopActiveRuntime(this.profile);
    // A source build, or a library this app never started, has no application update to show.
    if (!epoch || !active)
      return {
        kind: "desktopUpdate",
        phase: "idle",
        currentVersion: metadata.productVersion,
        message: "Application updates need the packaged Omnesis app and a started library.",
      };
    const state = await readDesktopUpdateState(this.profile);
    const settled = !state || ["complete", "resumed"].includes(state.phase);
    // A verified download has not stopped collection or changed the library.
    // If Finder has since replaced the sender, review the installed app instead.
    if (
      state?.phase === "verified" &&
      active.epoch !== epoch &&
      (state.source !== "current-application" || state.candidateEpoch !== epoch)
    )
      return this.replaced(active.productVersion, metadata.productVersion);
    if (!settled && state) return this.result(state);
    if (active.epoch !== epoch)
      return this.replaced(active.productVersion, metadata.productVersion);
    if (state && !this.available) return this.result(state);
    if (this.available)
      return {
        kind: "desktopUpdate",
        phase: "available",
        currentVersion: metadata.productVersion,
        targetVersion: this.available.release.version,
        confirmationId: this.available.confirmationId,
        message: "A newer verified-release installer is available to download.",
      };
    return {
      kind: "desktopUpdate",
      phase: "idle",
      currentVersion: metadata.productVersion,
      message: "Check for an Omnesis application update.",
    };
  }
  private replaced(activeVersion: string, applicationVersion: string): DesktopUpdateResult {
    const older = assessUpdate(activeVersion, applicationVersion).direction === "downgrade";
    return {
      kind: "desktopUpdate",
      phase: older ? "application-older" : "application-replaced",
      currentVersion: activeVersion,
      targetVersion: applicationVersion,
      message: older
        ? new DesktopUpdateFailure("UPDATE_OLDER_APPLICATION").message
        : activeVersion === applicationVersion
          ? `A different copy of Omnesis ${applicationVersion} is installed. Verify it before switching.`
          : `Omnesis was updated to ${applicationVersion}. Finish the update to keep using your library.`,
    };
  }
  private async check(signal: AbortSignal): Promise<DesktopUpdateResult> {
    const { metadata, epoch, active } = await this.current();
    if (active.epoch !== epoch) return this.status();
    await assertDesktopMutationAllowed(this.profile, epoch);
    const previous = await readDesktopUpdateState(this.profile);
    if (previous && !["complete", "resumed"].includes(previous.phase)) return this.result(previous);
    const release = await this.deps.discover(
      metadata.productVersion,
      metadata.architecture,
      signal,
    );
    this.available = release
      ? {
          release,
          epoch,
          confirmationId: createHash("sha256")
            .update(JSON.stringify({ release, epoch }))
            .digest("hex"),
        }
      : undefined;
    return this.status();
  }

  /**
   * One deliberate action carries an update to its end: a release is downloaded, verified and
   * prepared, then installed; an update already prepared is installed. Collection pauses before the switch.
   */
  private async apply(id: string, context: DesktopProtocolContext): Promise<DesktopUpdateResult> {
    const state = await readDesktopUpdateState(this.profile);
    if (state?.phase === "verified" && desktopUpdateConfirmation(state) === id)
      return this.install(state, context);
    const prepared = await this.download(id, context);
    if (prepared.phase !== "verified") throw new DesktopUpdateFailure("UPDATE_REVIEW_AGAIN");
    return this.install(prepared, context);
  }

  /** Moves the library to the app now in Applications: verify, prepare, pause, switch, finish. */
  private async applyCurrent(context: DesktopProtocolContext): Promise<DesktopUpdateResult> {
    const pending = await readDesktopUpdateState(this.profile);
    if (
      pending?.phase === "verified" &&
      pending.source === "current-application" &&
      pending.candidateEpoch === this.deps.epoch()
    )
      return this.install(pending, context);
    return this.install(await this.prepareCurrent(context), context);
  }

  private async download(id: string, context: DesktopProtocolContext): Promise<DesktopUpdateState> {
    const selected = this.available;
    if (!selected || selected.confirmationId !== id)
      throw new DesktopUpdateFailure("UPDATE_REVIEW_AGAIN");
    await withDesktopInstallLease(this.profile, context.signal, async () => {
      await assertDesktopMutationAllowed(this.profile, this.deps.epoch());
      const current = await this.current();
      if (current.epoch !== selected.epoch || current.active.epoch !== selected.epoch)
        throw new DesktopUpdateFailure("UPDATE_REVIEW_AGAIN");
      try {
        await mkdir(join(`${this.profile.configDir}.bootstrap`, "updates"), { mode: 0o700 });
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      }
    });
    await this.progress(context, "download");
    let notified = 0,
      time = 0;
    const artifactPath = await this.deps.download(
      selected.release,
      join(`${this.profile.configDir}.bootstrap`, "updates"),
      context.signal,
      {
        progress: async (bytes, totalBytes) => {
          if (bytes !== totalBytes && bytes - notified < 16 * 1024 ** 2 && Date.now() - time < 500)
            return;
          notified = bytes;
          time = Date.now();
          await this.progress(context, "download", { bytes, totalBytes });
        },
      },
    );
    await this.progress(context, "verify");
    const receipt = await requestDesktopInstallerReceipt(context, "verifyDesktopInstaller", {
      artifactPath,
      artifactSha256: selected.release.sha256,
      version: selected.release.version,
      architecture: selected.release.architecture,
      oldEpoch: selected.epoch,
    });
    return this.prepare(receipt, selected.release, context);
  }

  private async prepareCurrent(context: DesktopProtocolContext): Promise<DesktopUpdateState> {
    const current = await this.current();
    if (current.active.epoch === current.epoch)
      throw new DesktopUpdateFailure("UPDATE_ALREADY_ACTIVE");
    // Reject an older replacement before requesting native staging or observing a remote home.
    if (
      assessUpdate(current.active.productVersion, current.metadata.productVersion).direction ===
      "downgrade"
    )
      throw new DesktopUpdateFailure("UPDATE_OLDER_APPLICATION");
    // A replacement app is not a profile migration. Check ownership before
    // asking native code to verify it and again under the install lease in prepare.
    if (!(await readDesktopInstall(this.profile)))
      throw new DesktopUpdateFailure("UPDATE_LIBRARY_CHANGED");
    await this.progress(context, "verify");
    const receipt = await requestDesktopInstallerReceipt(
      context,
      "verifyCurrentDesktopApplication",
      {},
    );
    if (
      !receipt.previousMetadata ||
      receipt.oldEpoch !== current.active.epoch ||
      receipt.candidateEpoch !== current.epoch ||
      receipt.metadata.productVersion !== current.metadata.productVersion ||
      receipt.previousMetadata.productVersion !== current.active.productVersion
    )
      throw new DesktopUpdateFailure("UPDATE_UNVERIFIED");
    return this.prepare(receipt, null, context);
  }

  private async prepare(
    receipt: DesktopInstallerReceipt,
    release: DesktopUpdateRelease | null,
    context: DesktopProtocolContext,
  ): Promise<DesktopUpdateState> {
    await this.progress(context, "prepare");
    const reviewed = await this.current();
    const measuredRoot = await desktopRootIdentity(this.profile);
    if (!measuredRoot) throw new DesktopUpdateFailure("UPDATE_LIBRARY_CHANGED");
    const oldMetadata: DesktopUpdateMetadata = release
      ? reviewed.metadata
      : receipt.previousMetadata!;
    const observed = await this.deps.observe(this.profile, oldMetadata, context.signal);
    return withDesktopInstallLease(this.profile, context.signal, async () => {
      if (
        (await readDesktopRetirement(this.profile)) ||
        (await desktopRestoreBlocked(this.profile))
      )
        throw new DesktopUpdateFailure("UPDATE_REMOVAL_OR_RESTORE");
      const current = await this.current();
      const prior = await readDesktopUpdateState(this.profile);
      if (prior && !["verified", "complete", "resumed"].includes(prior.phase))
        throw new DesktopUpdateFailure("UPDATE_RECOVERY_PENDING");
      await retainDesktopUpdateBeforeReplacement(this.profile, prior, context.signal);
      if (release && current.active.epoch !== current.epoch)
        throw new DesktopUpdateFailure("UPDATE_REVIEW_AGAIN");
      if (
        current.active.epoch !== reviewed.active.epoch ||
        current.epoch !== reviewed.epoch ||
        !sameDesktopRoot(await desktopRootIdentity(this.profile), measuredRoot)
      )
        throw new DesktopUpdateFailure("UPDATE_LIBRARY_CHANGED");
      const measures = {
        current: oldMetadata,
        candidate: receipt.metadata,
        ...observed,
        payloadBytes: receipt.payloadBytes,
        applicationBytes: receipt.applicationBytes,
        oldApplicationBytes: receipt.oldApplicationBytes,
      };
      if (release) planDesktopUpdate({ ...measures, release });
      else
        planDesktopCurrentApplicationReplacement({
          ...measures,
          oldEpoch: current.active.epoch,
          candidateEpoch: receipt.candidateEpoch,
        });
      const install = await readDesktopInstall(this.profile),
        root = await desktopRootIdentity(this.profile);
      if (!install || !root) throw new DesktopUpdateFailure("UPDATE_LIBRARY_CHANGED");
      const state: DesktopUpdateState = {
        format: 1,
        owner: "omnesis-desktop",
        instance: this.profile.instance,
        secretService: this.profile.secretService,
        operationId: randomUUID(),
        phase: "verified",
        mode: install.mode,
        source: release ? "official-release" : "current-application",
        oldEpoch: current.active.epoch,
        candidateEpoch: receipt.candidateEpoch,
        oldVersion: oldMetadata.productVersion,
        candidateVersion: receipt.metadata.productVersion,
        artifactSha256: release?.sha256 ?? receipt.candidateEpoch,
        root,
        backup: null,
      };
      await desktopInstallerAction(
        context,
        release ? "stageDesktopInstaller" : "stageCurrentDesktopApplication",
        this.receiptPayload(state, receipt),
        "ready",
      );
      context.signal.throwIfAborted();
      if (!sameDesktopRoot(await desktopRootIdentity(this.profile), root))
        throw new DesktopUpdateFailure("UPDATE_LIBRARY_CHANGED");
      await writeDesktopUpdateState(this.profile, state);
      this.receipt = { operationId: state.operationId, receipt };
      return state;
    });
  }

  private async install(
    state: DesktopUpdateState,
    context: DesktopProtocolContext,
  ): Promise<DesktopUpdateResult> {
    const id = desktopUpdateConfirmation(state);
    let receipt =
      this.receipt?.operationId === state.operationId ? this.receipt.receipt : undefined;
    if (!receipt) {
      receipt = await requestDesktopInstallerReceipt(
        context,
        state.source === "current-application"
          ? "verifyCurrentDesktopApplication"
          : "verifyDesktopInstaller",
        state.source === "current-application"
          ? {}
          : {
              artifactPath: join(
                `${this.profile.configDir}.bootstrap`,
                "updates",
                `${state.artifactSha256}.dmg`,
              ),
              artifactSha256: state.artifactSha256,
              oldEpoch: state.oldEpoch,
              version: state.candidateVersion,
              architecture: (await this.deps.metadata()).architecture,
            },
      );
      if (receipt.candidateEpoch !== state.candidateEpoch)
        throw new DesktopUpdateFailure("UPDATE_REVIEW_AGAIN");
    }
    // A verified download may have been staged by an earlier sender.
    if (state.source !== "current-application" && receipt.metadata.handoffVersion !== 2)
      throw new DesktopUpdateFailure("UPDATE_HANDOFF_INCOMPATIBLE");
    // Last unattended readiness check before the daemon stops.
    await this.progress(context, "pause");
    await this.deps.closeTransport();
    const prepared = receipt;
    const result = await handoffDesktopUpdate(
      this.profile,
      { confirmationId: id, currentEpoch: state.oldEpoch, signal: context.signal },
      {
        executeSnapshot: (profile, id, signal) =>
          this.deps.dataOperation(profile, id, "update-snapshot", signal),
        openInstaller: (record) =>
          this.progress(context, "switch").then(() =>
            desktopInstallerAction(
              context,
              state.source === "current-application"
                ? "activateCurrentDesktopApplication"
                : "openDesktopInstaller",
              this.receiptPayload(record, prepared),
              "opened",
            ),
          ),
      },
    );
    if (state.source !== "current-application") return this.result(result);
    await this.progress(context, "start");
    await this.deps.startCurrent(context.signal);
    const started = await readDesktopUpdateState(this.profile);
    if (started?.operationId !== state.operationId || started.phase !== "candidate-started")
      return this.result(started ?? result);
    await this.progress(context, "finish");
    try {
      return await this.finish(desktopUpdateConfirmation(started), context.signal);
    } catch (error) {
      // A library still starting finishes from the app once it is ready; nothing is lost waiting.
      if (error instanceof DesktopUpdateFailure && error.code === "UPDATE_NOT_READY")
        return this.result(started);
      throw error;
    }
  }
  private async finish(id: string, signal: AbortSignal): Promise<DesktopUpdateResult> {
    await this.deps.observe(this.profile, await this.deps.metadata(), signal);
    const ready = await this.deps.ready(signal);
    if (ready.phase !== "ready" || ready.encrypted !== true)
      throw new DesktopUpdateFailure("UPDATE_NOT_READY");
    return withDesktopInstallLease(this.profile, signal, async () => {
      if (
        (await readDesktopRetirement(this.profile)) ||
        (await desktopRestoreBlocked(this.profile))
      )
        throw new DesktopUpdateFailure("UPDATE_REMOVAL_OR_RESTORE");
      const state = await readDesktopUpdateState(this.profile),
        active = await readDesktopActiveRuntime(this.profile);
      if (
        !state ||
        desktopUpdateConfirmation(state) !== id ||
        state.phase !== "candidate-started" ||
        this.deps.epoch() !== state.candidateEpoch ||
        active?.epoch !== state.candidateEpoch
      )
        throw new DesktopUpdateFailure("UPDATE_REVIEW_AGAIN");
      if (!sameDesktopRoot(await desktopRootIdentity(this.profile), state.root))
        throw new DesktopUpdateFailure("UPDATE_LIBRARY_CHANGED");
      const complete = { ...state, phase: "complete" as const };
      if (state.backup) await registerVerifiedDesktopSnapshot(this.profile, complete, signal);
      signal.throwIfAborted();
      await writeDesktopUpdateState(this.profile, complete);
      return this.result(complete);
    });
  }
  private async progress(
    context: DesktopProtocolContext,
    stage: DesktopUpdateStage,
    measured: { bytes: number; totalBytes: number } | Record<string, never> = {},
  ): Promise<void> {
    await context.interactions.ask(
      "desktopUpdateProgress",
      { stage, ...measured },
      (value) => z.literal("continue").parse(value),
      context.signal,
    );
  }
  private receiptPayload(state: DesktopUpdateState, receipt: DesktopInstallerReceipt) {
    return {
      receiptId: receipt.receiptId,
      oldEpoch: state.oldEpoch,
      candidateEpoch: state.candidateEpoch,
      artifactSha256: state.artifactSha256,
    };
  }
  private previousPayload(state: DesktopUpdateState) {
    return { oldEpoch: state.oldEpoch, expectedVersion: state.oldVersion };
  }
  private result(state: DesktopUpdateState): DesktopUpdateResult {
    return {
      kind: "desktopUpdate",
      phase: state.phase === "quiesced" ? "recovery-required" : state.phase,
      recovery: desktopUpdateRecovery(state),
      currentVersion: state.oldVersion,
      targetVersion: state.candidateVersion,
      confirmationId: desktopUpdateConfirmation(state),
      message:
        state.phase === "complete"
          ? state.backup
            ? "The new application opened your protected library. Its verified recovery snapshot is retained."
            : "The new application opened your protected library."
          : state.phase === "verified"
            ? "The application is verified. Installing pauses collection. Make a backup first if you need a copy of your current library."
            : state.phase === "resumed"
              ? "The previous application can use its recovered library."
              : "This update has reserved the library. Finish installing the new version.",
    };
  }
}
