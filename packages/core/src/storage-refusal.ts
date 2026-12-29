// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** `sync.status` error code of a sync the gateway refused to protect its storage. */
export const STORAGE_REFUSED_ERROR_CODE = "insufficient-storage";

/**
 * What a person reads on a source whose sync the gateway refused to protect
 * its storage. The gateway also stores this sentence as the source's last
 * error and recognises it there after a restart, so a rewording must keep
 * recognising the sentences already stored.
 */
export const STORAGE_REFUSED_MESSAGE =
  "The gateway paused syncing to protect its storage. Open Settings → Storage to see why; syncing resumes on its own.";

/**
 * Whether a sync error says the gateway refused the sync to protect its
 * storage: the sentence above, or the gateway's 507 answer quoted as is, which
 * is what a collector that sends no error code reports.
 */
export function isStorageRefusalMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  return (
    message === STORAGE_REFUSED_MESSAGE ||
    (message.includes("Gateway error 507:") && message.includes('"INSUFFICIENT_STORAGE"'))
  );
}
