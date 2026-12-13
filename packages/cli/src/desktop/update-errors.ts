// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const messages = {
  UPDATE_SETUP_REQUIRED: "Finish setting up this library before updating Omnesis.",
  UPDATE_NOT_PACKAGED: "Updates need the complete Omnesis app from the Applications folder.",
  UPDATE_NOT_STARTED: "Open your library once with this Omnesis before updating it.",
  UPDATE_ALREADY_ACTIVE: "This Omnesis is already the version your library uses.",
  UPDATE_LIBRARY_UNPROTECTED:
    "Omnesis updates only an encrypted library. Let Omnesis finish protecting this library, then update again.",
  UPDATE_LIBRARY_UNMEASURABLE:
    "Omnesis could not measure this library for its backup. Nothing was changed. Try again.",
  UPDATE_DISK_SPACE:
    "Free up disk space for the new version and a backup of your library, then update again.",
  UPDATE_OLDER_APPLICATION:
    "The Omnesis in Applications is older than the version your library uses. Install that version or a newer one to keep using your library.",
  UPDATE_NOT_NEWER: "This release isn't newer than the Omnesis you have.",
  UPDATE_DATA_NEWER:
    "This version of Omnesis can't read your library, which a newer version already updated. Install the newer Omnesis.",
  UPDATE_CONNECTED_MAC:
    "Update Omnesis on the computer that keeps your library first, then update this Mac.",
  UPDATE_HOME_UNREACHABLE:
    "Omnesis needs to reach the computer that keeps your library to update this Mac. Check that it's on, then try again.",
  UPDATE_UNVERIFIED:
    "Omnesis could not verify the new version. Nothing was changed. Keep using this version and try again.",
  UPDATE_REVIEW_AGAIN: "The update changed since Omnesis showed it. Check for updates again.",
  UPDATE_LIBRARY_CHANGED:
    "Your library changed while Omnesis prepared the update. Nothing was changed. Try again.",
  UPDATE_REMOVAL_OR_RESTORE: "Finish the pending restore or removal before updating Omnesis.",
  UPDATE_RECOVERY_PENDING:
    "An earlier update didn't finish. Finish it, or go back to the previous version in Settings › Updates.",
  UPDATE_NOT_READY:
    "The new version hasn't opened your protected library yet. Wait a moment, then try again.",
  UPDATE_FAILED:
    "Omnesis couldn't finish this update step. Your library and any recovery copy are kept. Try again, or go back to the previous version in Settings › Updates.",
} as const;
export type DesktopUpdateFailureCode = keyof typeof messages;

/** Only these fixed messages reach the app; the cause of an unexpected failure goes to the log. */
export class DesktopUpdateFailure extends Error {
  constructor(readonly code: DesktopUpdateFailureCode) {
    super(messages[code]);
  }
}
