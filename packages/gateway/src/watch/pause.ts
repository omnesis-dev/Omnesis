// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Pausing and resuming a watch on purpose, by its owner or by the agent that
 * keeps it.
 *
 * A pause is held on the watch's definition, which is what the runtime reads:
 * a paused watch evaluates nothing, so it neither matches nor fires, and every
 * surface that reads the definition — the owner's list and page, the agent's
 * `get_watch` — reads the same state. Who paused it is the note it carries.
 *
 * Resuming continues from now. What arrived while the watch was paused is
 * passed over, as a pause means "stop watching for now", not "hold everything
 * for later". The owner may resume a watch its agent paused; an agent may not
 * resume one its owner paused.
 *
 * Only a deliberate pause is resumed here. A watch Omnesis stopped for a fault
 * — a node that threw, data that changed shape, a record it could not mint —
 * keeps its own recovery.
 */

import { HELD_BY_OPERATOR } from "./health.js";
import type { WatchDefinitionStore, WatchStatus } from "./definitions.js";
import type { WriteLease } from "./write-lease.js";

/** The note a watch carries when the agent that keeps it paused it. */
export const PAUSED_BY_AGENT = "paused by the agent that keeps it";

/** The note a watch carries when its owner paused it. */
export const PAUSED_BY_OWNER = HELD_BY_OPERATOR;

/** Who paused a watch on purpose. */
export type WatchPausedBy = "owner" | "agent";

/** Who paused this watch, or null when it runs or Omnesis stopped it. */
export function pausedBy(watch: {
  readonly status: WatchStatus;
  readonly note: string | null;
}): WatchPausedBy | null {
  if (watch.status !== "paused") return null;
  if (watch.note === PAUSED_BY_OWNER) return "owner";
  if (watch.note === PAUSED_BY_AGENT) return "agent";
  return null;
}

export interface WatchPauseDeps {
  readonly definitions: Pick<WatchDefinitionStore, "get" | "setStatus">;
  /** The turn every writer of the watch runtime takes. */
  readonly writes: Pick<WriteLease, "run">;
  /** Let the runtime run the watch again. */
  readonly reactivate: (watchId: string) => void;
  /** Move the watch's cursor to the journal's head. */
  readonly skipToHead: (watchId: string) => void;
}

export type WatchPauseOutcome =
  /** It was running, and now is paused. */
  | "paused"
  /** Someone had already paused it; nothing changed. */
  | "already"
  /** It is not running for another reason, which a pause does not replace. */
  | "stopped"
  | "no-watch";

export type WatchResumeOutcome =
  /** It was paused on purpose, and now runs from now on. */
  | "resumed"
  /** It was already running; nothing changed. */
  | "running"
  /** Its owner paused it, and an agent asked to resume it. */
  | "owner-paused"
  /** Omnesis stopped it for a fault; resuming is that fault's to recover. */
  | "stopped"
  | "no-watch";

/**
 * Pause a running watch. The owner pausing a watch its agent paused takes the
 * pause over, so the agent can no longer resume it.
 */
export function pauseWatch(
  deps: WatchPauseDeps,
  watchId: string,
  by: WatchPausedBy,
): Promise<WatchPauseOutcome> {
  return deps.writes.run(() => {
    const watch = deps.definitions.get(watchId);
    if (!watch) return Promise.resolve("no-watch" as const);
    const current = pausedBy(watch);
    if (current !== null) {
      if (by === "owner" && current === "agent") {
        deps.definitions.setStatus(watchId, "paused", PAUSED_BY_OWNER);
        return Promise.resolve("paused" as const);
      }
      return Promise.resolve("already" as const);
    }
    if (watch.status !== "active") return Promise.resolve("stopped" as const);
    deps.definitions.setStatus(
      watchId,
      "paused",
      by === "owner" ? PAUSED_BY_OWNER : PAUSED_BY_AGENT,
    );
    return Promise.resolve("paused" as const);
  });
}

/** Resume a watch paused on purpose, from the journal's head, in one turn. */
export function resumeWatch(
  deps: WatchPauseDeps,
  watchId: string,
  by: WatchPausedBy,
): Promise<WatchResumeOutcome> {
  return deps.writes.run(() => {
    const watch = deps.definitions.get(watchId);
    if (!watch) return Promise.resolve("no-watch" as const);
    if (watch.status === "active") return Promise.resolve("running" as const);
    const current = pausedBy(watch);
    if (current === null) return Promise.resolve("stopped" as const);
    if (current === "owner" && by === "agent") return Promise.resolve("owner-paused" as const);
    // One turn for all three, or a watch could come back with its definition
    // active and its runtime flag down, or start reading what arrived while it
    // was paused.
    deps.skipToHead(watchId);
    deps.reactivate(watchId);
    deps.definitions.setStatus(watchId, "active", null);
    return Promise.resolve("resumed" as const);
  });
}

/** Pausing and resuming watches, bound to the runtime that runs them. */
export interface WatchPauses {
  pause(watchId: string, by: WatchPausedBy): Promise<WatchPauseOutcome>;
  resume(watchId: string, by: WatchPausedBy): Promise<WatchResumeOutcome>;
}

/** {@link pauseWatch} and {@link resumeWatch} over one runtime. */
export function watchPauses(deps: WatchPauseDeps): WatchPauses {
  return {
    pause: (watchId, by) => pauseWatch(deps, watchId, by),
    resume: (watchId, by) => resumeWatch(deps, watchId, by),
  };
}
