// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { classifyPairingHost, pairingHost } from "@omnesis/core";

/** Names reserved for, or by habit used on, a home or company network. */
const LOCAL_SUFFIXES = [".internal", ".lan", ".home.arpa"];

/**
 * Whether an address is on this device or a private network: a router's page, a
 * development server, a machine at home. Such a page is not on the web.
 */
export function isPrivateAddress(url: string): boolean {
  let host: string;
  try {
    host = pairingHost(new URL(url));
  } catch {
    return false;
  }
  // A development server's "every interface" address, opened as a page.
  if (host === "0.0.0.0") return true;
  if (LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  return !classifyPairingHost(host).startsWith("public-");
}
