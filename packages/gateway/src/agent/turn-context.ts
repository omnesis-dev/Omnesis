// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import type { SendOptions, ToolCaller } from "@omnesis/agent";

const log = createLogger("gateway").child("agent:turn-context");
const TURN_CONTEXT_MS = 200;

export interface TurnContextReads {
  /** A model-only reminder to open any maintained pages the message names. */
  namedPagesNote?: (message: string, suggest: boolean) => string | Promise<string>;
  /** An unscoped profile is for the operator alone, independently of Brain or Tasks. */
  profileSection?: (message: string, signal: AbortSignal) => Promise<string>;
}

/**
 * Let the two optional reads share one deadline. A miss discards only its
 * own section. No text or error from a read belongs in diagnostics.
 */
export function prepareTurnContext(
  reads: TurnContextReads,
  caller: ToolCaller | undefined,
  text: string,
  maySuggest: () => boolean = () => false,
): SendOptions["prepareContext"] {
  const owner = caller?.kind === "operator";
  const profile = owner ? reads.profileSection : undefined;
  const pages = reads.namedPagesNote;
  if (!profile && !pages) return undefined;
  return async (signal) => {
    signal.throwIfAborted();
    const timeout = new AbortController();
    const stop = AbortSignal.any([signal, timeout.signal]);
    const expired = new Promise<string>((resolve) => {
      stop.addEventListener("abort", () => resolve(""), { once: true });
    });
    const timer = setTimeout(() => timeout.abort(), TURN_CONTEXT_MS);
    const read = async (run: () => string | Promise<string>) => {
      try {
        return await Promise.race([run(), expired]);
      } catch {
        log.warn("Optional turn context unavailable");
        return "";
      }
    };
    try {
      const suggest = !!pages && owner && maySuggest();
      const [systemPromptSection, modelNote] = await Promise.all([
        profile ? read(() => profile(text.slice(0, 4096), stop)) : "",
        pages ? read(() => pages(text, suggest)) : "",
      ]);
      signal.throwIfAborted();
      // A page read can finish before the profile. Do the final scope
      // check after both settle, including when the slower read times out.
      return { systemPromptSection, modelNote: suggest && !maySuggest() ? "" : modelNote };
    } finally {
      clearTimeout(timer);
    }
  };
}
