// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { App } from "./app.js";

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

/** The same choice as every address worth trying, the best one first. */
export const originalAddresses = (
  appUrl: string | null | undefined,
  sourceUrl: string | null | undefined,
): string[] => [...new Set([appUrl, sourceUrl].filter(canOpen))];

/**
 * Opens the first of the addresses that something on this computer can open. An item from another
 * system may only have an address that nothing here understands, and the owner is told so.
 */
export async function openAddress(app: App, ...addresses: readonly string[]): Promise<void> {
  for (const url of addresses) {
    try {
      return await app.call("openUrl", { url });
    } catch {
      // The next address may still open.
    }
  }
  await app.call("toast", { text: `Nothing on ${app.words.thisComputer} can open this item.` });
}
