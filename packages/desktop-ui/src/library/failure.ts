// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { LibraryRefusal } from "./api.js";

/** An error whose message is written for the owner. */
export class OwnerError extends Error {}

/** Words the library itself uses for its parts and the owner never met. */
const INTERNAL = /\b(gateway|collector|token|descriptor|HTTP \d|deviceId|sourceId|epoch|cursor)\b/i;

/**
 * What to tell the owner about a failure: the library's own sentence when it is written for a
 * person, and otherwise the fallback, which says what to do.
 */
export function plainFailure(error: unknown, fallback: string): string {
  if (error instanceof OwnerError) return error.message;
  if (error instanceof LibraryRefusal && error.status < 500) {
    const { message } = error;
    const spoken = message.length <= 300 && !INTERNAL.test(message) && !message.startsWith("{");
    if (spoken && !/^Omnesis could not complete this request/.test(message)) {
      const sentence = message[0]!.toUpperCase() + message.slice(1);
      return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
    }
  }
  return fallback;
}

/** True when asking again later may succeed: the library was out of reach or busy. */
export const isTransient = (error: unknown): boolean =>
  !(error instanceof OwnerError) &&
  (!(error instanceof LibraryRefusal) || error.status >= 500 || error.status === 429);
