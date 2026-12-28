// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import type { LabEnabled } from "./lab-tools.js";
import type { SendOptions, ToolCaller } from "@omnesis/agent";

const log = createLogger("gateway").child("agent:turn-context");
const TURN_CONTEXT_MS = 200;

export interface TurnContextReads {
  /** Changes on a source removal, deletion or purge, even if later undone. */
  contextErasureGeneration?: () => number;
  /** A model-only reminder to open any maintained pages the message names. */
  namedPagesNote?: (
    message: string,
    suggest: boolean,
    signal: AbortSignal,
  ) => string | Promise<string>;
  /** An unscoped profile is for the operator alone, independently of Brain or Tasks. */
  profileSection?: (message: string, signal: AbortSignal) => Promise<string>;
}

// Standalone hosts without a store have no generation. A gateway whose
// privacy state cannot be checked still answers without optional context.
function erasureGeneration(reads: TurnContextReads): number {
  try {
    return reads.contextErasureGeneration?.() ?? 0;
  } catch {
    return -1;
  }
}

/**
 * Let the two optional reads share one deadline. A miss discards only its
 * own section. No text or error from a read belongs in diagnostics.
 */
export function prepareTurnContext(
  reads: TurnContextReads,
  caller: ToolCaller | undefined,
  text: string,
  enabled: LabEnabled = () => false,
): SendOptions["prepareContext"] {
  const owner = caller?.kind === "operator";
  const profile = owner ? reads.profileSection : undefined;
  const pages = reads.namedPagesNote;
  if (!profile && !pages) return undefined;
  return async (signal) => {
    signal.throwIfAborted();
    const generation = erasureGeneration(reads);
    if (generation < 0) return {};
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
      const suggest = !!pages && owner && enabled("brain");
      const tasks = !!pages && enabled("tasks");
      const [systemPromptSection, modelNote] = await Promise.all([
        profile ? read(() => profile(text.slice(0, 4096), stop)) : "",
        pages ? read(() => pages(text, suggest, stop)) : "",
      ]);
      signal.throwIfAborted();
      // The session can still be waiting for a separate model note. Recheck
      // when the backend input or voice snapshot consumes each section.
      const current = () => !signal.aborted && generation === erasureGeneration(reads);
      return {
        get systemPromptSection() {
          return systemPromptSection && current() ? systemPromptSection : "";
        },
        get modelNote() {
          if (!modelNote || !current()) return "";
          return tasks === enabled("tasks") && (!suggest || enabled("brain")) ? modelNote : "";
        },
      };
    } finally {
      clearTimeout(timer);
    }
  };
}
