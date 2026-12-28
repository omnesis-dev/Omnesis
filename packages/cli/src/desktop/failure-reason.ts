// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DesktopGatewayRefusal } from "./gateway-access.js";

const OFFLINE = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "EHOSTDOWN",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
]);
const FULL = new Set(["ENOSPC", "EDQUOT", "SQLITE_FULL"]);
const FORBIDDEN = new Set(["EACCES", "EPERM", "EROFS"]);

const NO_CONNECTION = "Omnesis could not connect. Check your internet connection and try again.";
const NO_ROOM =
  "There is not enough free space on this computer. Free up some space, then try again.";
const NOT_WRITABLE =
  "Omnesis is not allowed to save files in its own folder. Check the folder's permissions, then try again.";

/** How far a failure is followed through the errors that caused it. */
const MAX_DEPTH = 8;

/**
 * What the owner can do about a step that failed for a reason outside Omnesis: no network, no room,
 * or a folder it may not write to. Undefined for every other failure, whose words stay in the log.
 */
export function desktopFailureReason(failure: unknown): string | undefined {
  const seen = new Set<unknown>();
  const queue: unknown[] = [failure];
  while (queue.length > 0 && seen.size < MAX_DEPTH) {
    const error = queue.shift();
    if (!(error instanceof Error) || seen.has(error)) continue;
    seen.add(error);
    if (error instanceof DesktopGatewayRefusal) {
      if (error.code === "relay-unreachable") return NO_CONNECTION;
      if (error.status === 507) return NO_ROOM;
      continue;
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (typeof code === "string") {
      if (FULL.has(code)) return NO_ROOM;
      if (FORBIDDEN.has(code)) return NOT_WRITABLE;
      if (OFFLINE.has(code)) return NO_CONNECTION;
    }
    queue.push(error.cause);
    if (error instanceof AggregateError) queue.push(...error.errors.slice(0, MAX_DEPTH));
  }
  return undefined;
}
