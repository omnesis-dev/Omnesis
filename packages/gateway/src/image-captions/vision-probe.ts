// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Asks a model whether it sees pictures, by showing it two and asking the same
 * question about each.
 *
 * A model list rarely says which chat models read pictures, and a server can
 * accept a picture and drop it before the model, which then answers from
 * nothing. The words sent are identical both times, so a model that sees
 * nothing has no way to name both colours.
 */

import { rateLimitRetryDelayMs, type CompleteCapability } from "@omnesis/core";
import { isBackendFault, probeImage } from "../image-search/dialects.js";

const QUESTION =
  "What colour is this picture? Answer with one English word: red, green, blue or yellow.";
const COLOURS = ["red", "green", "blue", "yellow"] as const;
const SHOWN = [
  { name: "blue", rgb: [30, 60, 210] },
  { name: "yellow", rgb: [240, 210, 30] },
] as const;
/** Room for a model that thinks before its one word. */
const ANSWER_TOKENS = 1_024;

export type VisionVerdict =
  | { sees: true }
  | { sees: false; detail: string; /** The refusal, where it was one. */ error?: unknown };

export const CANNOT_SEE =
  "it did not see the test pictures. Choose a chat model that reads pictures.";

/**
 * Whether `completer`'s model sees pictures. Rejects when the backend failed
 * in a way that says nothing about the model: down, busy or starting.
 */
export async function probeVision(
  completer: CompleteCapability,
  signal?: AbortSignal,
): Promise<VisionVerdict> {
  for (const { name, rgb } of SHOWN) {
    let answer: string;
    try {
      answer = await completer.complete(QUESTION, {
        images: [probeImage(rgb)],
        maxTokens: ANSWER_TOKENS,
        temperature: 0,
        withoutThinking: true,
        signal,
      });
    } catch (error) {
      const status = httpStatus(error);
      if (status === 401 || status === 403) {
        return { sees: false, detail: `HTTP ${status}: the backend refused the key`, error };
      }
      if (status === undefined || isBackendFault(status)) throw error;
      return {
        sees: false,
        detail: `it does not accept pictures here (HTTP ${status}). Choose a chat model that reads pictures.`,
        error,
      };
    }
    const named = COLOURS.filter((colour) => new RegExp(`\\b${colour}\\b`, "i").test(answer));
    if (named.length !== 1 || named[0] !== name) return { sees: false, detail: CANNOT_SEE };
  }
  return { sees: true };
}

/** How long the service asked to be left alone, when the error says. */
export function retryAfterMs(error: unknown): number | undefined {
  const known = error as { retryAfterMs?: unknown; headers?: unknown } | null;
  if (typeof known?.retryAfterMs === "number") return known.retryAfterMs;
  return known?.headers instanceof Headers ? rateLimitRetryDelayMs(known.headers) : undefined;
}

/** The HTTP status an API error carries, whichever client raised it. */
export function httpStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : undefined;
}
