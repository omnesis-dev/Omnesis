// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { managedDesktopSnapshotGcInvocation } from "@omnesis/core";
import { z } from "zod";
import { assertDesktopProcessAuthority } from "./process-authority.js";
import { runDesktopSnapshotReservation } from "./snapshot-retention-native.js";
import { withDesktopInstallLease } from "./bootstrap.js";
import { desktopEnvironment, type DesktopProfile } from "./environment.js";
import { DesktopInteractionBroker } from "./protocol.js";
import { desktopPlatform } from "./platform/index.js";
import {
  finishDesktopSnapshotCleanup,
  type DesktopSnapshotDeletionResult,
} from "./snapshot-retention-delete.js";
import { desktopRuntimeEpoch } from "./update-state.js";
import {
  prepareDesktopSnapshotCleanupLocked,
  resumeDesktopSnapshotCleanupLocked,
  stageDesktopSnapshotCleanupLocked,
} from "./snapshot-retention-prepare.js";
import {
  desktopSnapshotGcRequestSchema,
  desktopSnapshotCleanupBinding,
} from "./snapshot-retention-request.js";

interface PhaseOneOperations {
  ready(profile: DesktopProfile, signal: AbortSignal): Promise<void>;
  epoch(): string | null;
  invocation: typeof managedDesktopSnapshotGcInvocation;
  reserve(profile: DesktopProfile, operationId: string, signal: AbortSignal): Promise<void>;
  execve: NonNullable<NodeJS.Process["execve"]> | undefined;
}
export async function assertDesktopSnapshotCleanupReady(
  profile: DesktopProfile,
  signal: AbortSignal,
): Promise<void> {
  const { DesktopCoordinator } = await import("./coordinator.js");
  const coordinator = new DesktopCoordinator(profile);
  const interactions = new DesktopInteractionBroker(() =>
    Promise.reject(new Error("Cleanup cannot request enrollment")),
  );
  try {
    const state = await coordinator.handle(
      { version: 1, id: randomUUID(), command: "status" },
      { signal, interactions },
    );
    if (
      !state ||
      typeof state !== "object" ||
      !("phase" in state) ||
      state.phase !== "ready" ||
      !("encrypted" in state) ||
      state.encrypted !== true
    )
      throw new Error("Recovery cleanup requires the current protected library to be ready");
  } finally {
    interactions.close();
    await coordinator.close();
  }
}
/** Production host has no executable override. Explicit source tests substitute only the OS transition. */
export async function runDesktopSnapshotGcPhaseOne(
  operationId: string,
  raw: unknown,
  signal: AbortSignal,
  overrides: Partial<PhaseOneOperations> = {},
): Promise<DesktopSnapshotDeletionResult> {
  signal.throwIfAborted();
  z.string().uuid().parse(operationId);
  const request = desktopSnapshotGcRequestSchema.parse(raw);
  const operations: PhaseOneOperations = {
    ready: assertDesktopSnapshotCleanupReady,
    epoch: desktopRuntimeEpoch,
    invocation: managedDesktopSnapshotGcInvocation,
    reserve: runDesktopSnapshotReservation,
    execve: process.execve,
    ...overrides,
  };
  const currentEpoch = operations.epoch();
  if (!currentEpoch || !/^[a-f0-9]{64}$/u.test(currentEpoch))
    throw new Error("Recovery cleanup requires the installed application runtime");
  await assertDesktopProcessAuthority(request.profile);
  await operations.ready(request.profile, signal);
  return withDesktopInstallLease(request.profile, signal, async () => {
    let prepared: Awaited<ReturnType<typeof prepareDesktopSnapshotCleanupLocked>>;
    if (request.retry) {
      if (
        request.snapshotId !== undefined ||
        request.expectedBinding !== undefined ||
        request.incompleteStaging !== undefined
      )
        throw new Error("A recovery cleanup retry cannot select another snapshot");
      prepared = await resumeDesktopSnapshotCleanupLocked(
        request.profile,
        operationId,
        currentEpoch,
        signal,
      );
    } else {
      if (!request.snapshotId || !request.expectedBinding)
        throw new Error("Review and confirm the recovery cleanup first");
      prepared = await prepareDesktopSnapshotCleanupLocked(
        request.profile,
        {
          snapshotId: request.snapshotId,
          currentEpoch,
          incompleteStaging: request.incompleteStaging,
        },
        signal,
      );
      if (desktopSnapshotCleanupBinding(request.profile, prepared) !== request.expectedBinding)
        throw new Error("The recovery cleanup changed after confirmation");
      prepared.receipt.operationId = operationId;
    }
    signal.throwIfAborted();
    const transition =
      desktopPlatform.codeOwner === "application"
        ? { execve: operations.execve, ...operations.invocation(request.profile, operationId) }
        : undefined;
    if (transition && !transition.execve)
      throw new Error("Recovery cleanup requires a supported native process transition");
    if (!request.retry) await stageDesktopSnapshotCleanupLocked(request.profile, prepared, signal);
    if (!transition?.execve)
      // The installer keeps one version of the code, and this process holds the installation
      // lease that every start and restore of this library needs.
      return finishDesktopSnapshotCleanup(request.profile, operationId, signal, {
        assert: (_profile, receipt) => {
          if (receipt.operationId !== operationId)
            throw new Error("The reviewed recovery cleanup is unavailable");
        },
      });
    await operations.reserve(request.profile, operationId, signal);
    signal.throwIfAborted();
    // The install owner is this PID, not the controlling bridge. execve preserves
    // its birth identity but drops FD>2; native must reacquire all kernel authority.
    return transition.execve(
      transition.command,
      [transition.command, ...transition.args],
      desktopEnvironment(request.profile),
    );
  });
}
