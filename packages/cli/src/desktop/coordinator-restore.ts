// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNever, createLogger } from "@omnesis/core";
import { z } from "zod";
import { desktopObstacle } from "./failure-reason.js";
import { DesktopRestoreFailure } from "./restore-errors.js";
import { DesktopRestoreTransactionError } from "./restore-transaction.js";
import {
  desktopRestoreApplySchema,
  desktopRestoreCancelSchema,
  desktopRestoreImportSchema,
  desktopRestorePreviewSchema,
  desktopRestoreRecoverSchema,
  type DesktopRestoreCommand,
  type DesktopRestoreReply,
} from "./restore-contract.js";
import type { DesktopBackupRestoreService } from "./restore-service.js";

const log = createLogger("cli:desktop:restore");

export function isDesktopRestoreCommand(command: string): command is DesktopRestoreCommand {
  return [
    "restorePrepareImport",
    "restoreImport",
    "restorePreview",
    "restoreApply",
    "restoreImportCancel",
    "restoreStatus",
    "restoreRecover",
  ].includes(command);
}
export async function handleDesktopRestore(
  service: DesktopBackupRestoreService,
  command: DesktopRestoreCommand,
  params: unknown,
  signal: AbortSignal,
  closeTransport: () => Promise<void>,
): Promise<DesktopRestoreReply> {
  try {
    switch (command) {
      case "restorePrepareImport":
        z.object({})
          .strict()
          .parse(params ?? {});
        return await service.prepare(signal);
      case "restoreImport": {
        const input = desktopRestoreImportSchema.parse(params);
        return await service.ingest(input.importId, input.selection, signal);
      }
      case "restorePreview": {
        const input = desktopRestorePreviewSchema.parse(params);
        return await service.preview(input.importId, input, signal);
      }
      case "restoreApply": {
        const input = desktopRestoreApplySchema.parse(params);
        await closeTransport();
        signal.throwIfAborted();
        return await service.apply(input.confirmationId, signal);
      }
      case "restoreImportCancel":
        return await service.cancel(desktopRestoreCancelSchema.parse(params).importId);
      case "restoreStatus":
        z.object({})
          .strict()
          .parse(params ?? {});
        return await service.status();
      case "restoreRecover": {
        const input = desktopRestoreRecoverSchema.parse(params);
        await closeTransport();
        signal.throwIfAborted();
        return await service.recover(input.operationId, signal);
      }
      default:
        return assertNever(command);
    }
  } catch (error) {
    if (signal.aborted) signal.throwIfAborted();
    if (error instanceof DesktopRestoreFailure) throw error;
    if (error instanceof DesktopRestoreTransactionError)
      throw new DesktopRestoreFailure(error.code);
    const reason = error instanceof Error && error.cause ? error.cause : error;
    log.warn(
      `Desktop ${command} failed: ${reason instanceof Error ? reason.message : String(reason)}`,
    );
    const obstacle = desktopObstacle(error);
    throw new DesktopRestoreFailure(
      obstacle === "full"
        ? "RESTORE_CAPACITY_REQUIRED"
        : // The chosen backup lies elsewhere, so its folder is not the one to put right.
          obstacle === "forbidden" && command !== "restoreImport"
          ? "RESTORE_FOLDER_REFUSED"
          : command === "restorePrepareImport"
            ? "RESTORE_PREPARE_REQUIRED"
            : command === "restoreImport"
              ? "RESTORE_SELECTION_REFUSED"
              : command === "restorePreview"
                ? unlocking(params)
                  ? "RESTORE_PREVIEW_REFUSED"
                  : "RESTORE_BACKUP_DAMAGED"
                : "RESTORE_OPERATION_REFUSED",
    );
  }
}

/** Whether the owner gave something to open the backup with, which may be what is wrong. */
function unlocking(params: unknown): boolean {
  const { recoveryCode, recoveryEnvelope } = (params ?? {}) as Record<string, unknown>;
  return Boolean(recoveryCode) || recoveryEnvelope !== undefined;
}
