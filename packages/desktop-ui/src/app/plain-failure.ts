// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { LibraryRefusal } from "../library/api.js";
import { PasskeyError } from "../library/step-up.js";

/** An error whose message is written for the owner. */
export class OwnerError extends Error {}

const UNREACHABLE = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
]);

let record: (error: unknown) => void = () => {};

/** Keeps what the owner’s words leave out, for whoever investigates a failure. */
export function recordUnexplained(to: (error: unknown) => void): void {
  record = to;
}

/**
 * What went wrong in the owner's words. The library's own sentences are written for developers, so
 * a refusal is explained by what it means here, and anything else by the page's own sentence.
 */
export function plainFailure(error: unknown, fallback: string): string {
  if (error instanceof OwnerError || error instanceof PasskeyError) return error.message;
  if (error instanceof LibraryRefusal) {
    if (error.status === 401) return "This computer is no longer signed in to your library.";
    if (error.status === 403) return "This computer does not have permission to do that.";
    if (error.status === 429) return "Too many requests. Wait a little before trying again.";
    record(error);
    return fallback;
  }
  const code = (error as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && UNREACHABLE.has(code)) {
    return "Your library can’t be reached right now.";
  }
  record(error);
  return fallback;
}

export const isRefusal = (error: unknown, status: number, code?: string): boolean =>
  error instanceof LibraryRefusal &&
  error.status === status &&
  (code === undefined || error.code === code);

/** Whether asking again later may succeed: the library was out of reach or busy. */
export const isTransient = (error: unknown): boolean =>
  !(error instanceof OwnerError) &&
  (!(error instanceof LibraryRefusal) || error.status >= 500 || error.status === 429);
