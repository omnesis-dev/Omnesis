// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { desktopText } from "./platform/index.js";

const messages = {
  RESTORE_CAPACITY_REQUIRED: desktopText(
    "Free more storage on this Mac before restoring. Keep enough space for the backup, a recovery copy and the library's configured free-space reserve.",
  ),
  RESTORE_TARGET_SECRETS_UNPROTECTED:
    "Before making a recovery copy, open Models settings and save the existing model connection key using its protected credential field. Then preview the backup again.",
  RESTORE_CLEANUP_PENDING:
    "Some temporary restore data remains. Choose Erase local data again to finish removal. Its protection key has been kept.",
  RESTORE_FOLDER_REFUSED:
    "Omnesis is not allowed to save files in its own folder. Check the folder's permissions, then try again.",
  RESTORE_BUSY: "Cancel the active backup restore before removing or changing this library.",
  RESTORE_PREPARE_REQUIRED: desktopText(
    "Unlock this Mac's Keychain and prepare its managed library before importing a backup.",
  ),
  RESTORE_SELECTION_REFUSED:
    "That file is not a complete Omnesis backup, or it changed while it was read. Choose the backup you saved.",
  RESTORE_LIBRARY_DAMAGED: desktopText(
    "The library on this Mac is damaged. Choose the backup again to see what restoring it changes.",
  ),
  RESTORE_LIBRARY_DAMAGED_ELSEWHERE: desktopText(
    "The library on this Mac is damaged, and this backup comes from another one. Remove Omnesis and its data in Settings, set it up again, then restore this backup.",
  ),
  RESTORE_BACKUP_DAMAGED:
    "Omnesis cannot read that file as a backup. It may be damaged, incomplete or made by a newer version. Choose another copy.",
  RESTORE_PREVIEW_REFUSED:
    "The backup could not be opened with that recovery code. Check that the code was saved with this backup, then try again.",
  RESTORE_ROLLED_BACK: "The backup was not applied. Your previous library was kept.",
  RESTORE_RECOVERY_REQUIRED:
    "This library needs recovery before it can start. Keep the recovery copy and recover the previous library in the app.",
  RESTORE_OPERATION_REFUSED: desktopText(
    "The restore step could not finish. Keep your backup and recovery copy, unlock this Mac, and try again.",
  ),
} as const;
/** Only fixed public messages can cross the private bridge; exception text never does. */
export class DesktopRestoreFailure extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
  }
}
export function desktopRestoreFailureFromCode(code: unknown): DesktopRestoreFailure | undefined {
  if (typeof code !== "string") return undefined;
  for (const name of Object.keys(messages) as Array<keyof typeof messages>)
    if (code === name) return new DesktopRestoreFailure(name);
  return undefined;
}
