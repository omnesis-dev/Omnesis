// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { App } from "./app.js";

const BLOCKED = new Set([
  "about:",
  "blob:",
  "data:",
  "file:",
  "javascript:",
  "ldap:",
  "res:",
  "search:",
  "search-ms:",
  "shell:",
  "smb:",
  "vbscript:",
]);
/** Commands to Windows itself and to Office, of which only opening a message is harmless. */
const WINDOWS_COMMAND = /^ms-(?!outlook:)/;
const FOLLOWED = new Set(["https:", "http:", "mailto:", "tel:"]);

/**
 * True for an address a source gave for one of its items: a site, a mail address or the item in
 * its own application.
 */
export function canOpen(address: string | null | undefined): address is string {
  const url = address ? URL.parse(address) : null;
  return (
    url !== null &&
    !BLOCKED.has(url.protocol) &&
    !WINDOWS_COMMAND.test(url.protocol) &&
    !url.username &&
    !url.password
  );
}

/** True for a link in the text of an item, which anyone may have written: never another app. */
export const canFollow = (address: string | null | undefined): address is string =>
  canOpen(address) && FOLLOWED.has(new URL(address).protocol);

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
