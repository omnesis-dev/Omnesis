// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DeviceSignInEnded, GatewayTlsIdentityRefused } from "@omnesis/cloud-relay";
import { tlsErrorCode } from "@omnesis/core";
import { DesktopGatewayRefusal } from "./gateway-access.js";
import { DesktopLibraryFolderError, type DesktopFolderProblem } from "./generation.js";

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
/** What a firewall makes of a connection carries the same codes as a file that is out of bounds. */
const CONNECTING = new Set(["connect", "bind", "listen", "send", "sendmsg"]);

/** How the library's own computer reads when it is off, asleep or out of reach. */
const UNANSWERED = new Set(["ABORT_ERR", "ECONNREFUSED", "ECONNRESET", "EPIPE"]);
const UNANSWERED_NAMES = new Set(["TimeoutError", "AbortError"]);

/** A certificate that is good reads so when this computer's date is wrong. */
const WRONG_DATE = new Set(["CERT_NOT_YET_VALID", "CERT_HAS_EXPIRED"]);

/** What a server that does not speak TLS, or not this server's, makes of the attempt. */
const NOT_TLS = new Set(["EPROTO", "ERR_SSL_WRONG_VERSION_NUMBER"]);

/** Somebody else answered: the sign-in page of a public network, or a filter in between. */
const isImpostor = (error: Error, code: unknown): boolean =>
  error instanceof GatewayTlsIdentityRefused ||
  // The code of this error alone: a cause further down is looked at in its turn.
  tlsErrorCode({ code }) !== null ||
  (typeof code === "string" && NOT_TLS.has(code));

/** A reason outside Omnesis why a step could not finish. */
export type DesktopObstacle =
  "offline" | "impostor" | "full" | "forbidden" | DeviceSignInEnded["reason"];

const reasons: Readonly<Record<DesktopObstacle, string>> = {
  offline: "Omnesis could not connect. Check your internet connection and try again.",
  impostor:
    "Something on this network answered in place of Omnesis, so it did not connect. If the network has a sign-in page, as hotels do, open a website in your browser and sign in there, then try again.",
  full: "There is not enough free space on this computer. Free up some space, then try again.",
  forbidden:
    "Omnesis is not allowed to save files in its own folder. Check the folder's permissions, then try again.",
  clock:
    "Omnesis could not connect securely. Check the date and time on this computer. If they are right, try again later.",
  expired: "The sign-in took too long, so nothing was changed. Sign in again.",
  denied: "The request was declined on another device, so nothing was changed.",
};

const LIBRARY_AWAY =
  "Omnesis could not reach your library. Check your internet connection, and that the computer that keeps your library is on.";

/** How far a failure is followed through the errors that caused it. */
const MAX_DEPTH = 8;

/** The errors behind a failure, the failure first. */
function* causes(failure: unknown): Generator<Error> {
  const seen = new Set<unknown>();
  const queue: unknown[] = [failure];
  while (queue.length > 0 && seen.size < MAX_DEPTH) {
    const error = queue.shift();
    if (!(error instanceof Error) || seen.has(error)) continue;
    seen.add(error);
    yield error;
    queue.push(error.cause);
    if (error instanceof AggregateError) queue.push(...error.errors.slice(0, MAX_DEPTH));
  }
}

export function desktopObstacle(failure: unknown): DesktopObstacle | undefined {
  for (const error of causes(failure)) {
    if (error instanceof DeviceSignInEnded) return error.reason;
    if (error instanceof DesktopGatewayRefusal) {
      if (error.code === "relay-unreachable") return "offline";
      if (error.status === 507) return "full";
      return undefined;
    }
    const { code, syscall } = error as NodeJS.ErrnoException;
    if (typeof code === "string") {
      if (FULL.has(code)) return "full";
      if (FORBIDDEN.has(code))
        return syscall !== undefined && CONNECTING.has(syscall) ? "offline" : "forbidden";
      if (WRONG_DATE.has(code)) return "clock";
      if (OFFLINE.has(code)) return "offline";
    }
    if (isImpostor(error, code)) return "impostor";
  }
  return undefined;
}

/** What the application's state says when the library's own folder is the problem. */
export function desktopFolderProblem(failure: unknown): DesktopFolderProblem | undefined {
  for (const error of causes(failure))
    if (error instanceof DesktopLibraryFolderError) return error.state;
  return undefined;
}

/** What the owner can do about that. Undefined for every other failure, whose words stay in the log. */
export function desktopFailureReason(failure: unknown): string | undefined {
  const folder = desktopFolderProblem(failure);
  if (folder) return folder.message;
  const obstacle = desktopObstacle(failure);
  return obstacle && reasons[obstacle];
}

/**
 * The same for a step that needs a library on another computer. A refused or silent connection names
 * that computer there, and nothing the owner knows of anywhere else. Ask only once the owner's own
 * cancellation is ruled out: it reads like silence.
 */
export function desktopLibraryFailureReason(failure: unknown): string | undefined {
  const obstacle = desktopObstacle(failure);
  if (obstacle !== undefined && obstacle !== "offline") return reasons[obstacle];
  if (obstacle === "offline") return LIBRARY_AWAY;
  for (const { name, code } of causes(failure) as Iterable<NodeJS.ErrnoException>)
    if (UNANSWERED_NAMES.has(name) || (code !== undefined && UNANSWERED.has(code)))
      return LIBRARY_AWAY;
  return undefined;
}
