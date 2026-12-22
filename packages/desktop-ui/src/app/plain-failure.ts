// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { LibraryRefusal } from "../library/api.js";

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

/**
 * What went wrong in the owner's words. The library's own sentences are written for developers, so
 * a refusal is explained by what it means here, and anything else by the page's own sentence.
 */
export function plainFailure(error: unknown, fallback: string): string {
  if (error instanceof LibraryRefusal) {
    if (error.status === 401) return "This computer is no longer signed in to your library.";
    if (error.status === 403) return "This computer does not have permission to do that.";
    if (error.status === 429) return "Too many requests. Wait a little before trying again.";
    return fallback;
  }
  const code = (error as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && UNREACHABLE.has(code)) {
    return "Your library can’t be reached right now.";
  }
  return fallback;
}

export const isRefusal = (error: unknown, status: number, code?: string): boolean =>
  error instanceof LibraryRefusal &&
  error.status === status &&
  (code === undefined || error.code === code);
