// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

const BLOCKED = new Set(["file:", "data:", "javascript:", "vbscript:", "about:", "blob:"]);

/** True for an address that may be handed to the system: a site, a mail address or another app. */
export function canOpen(address: string | null | undefined): address is string {
  if (!address) return false;
  try {
    return !BLOCKED.has(new URL(address).protocol);
  } catch {
    return false;
  }
}

/** Where an item opens outside Omnesis: in its own application, else at its web address. */
export const originalAddress = (
  appUrl: string | null | undefined,
  sourceUrl: string | null | undefined,
): string | undefined => [appUrl, sourceUrl].find(canOpen);
