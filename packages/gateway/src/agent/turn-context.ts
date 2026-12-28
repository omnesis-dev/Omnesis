// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, hostTimeZone, normalizeTimeZone } from "@omnesis/core";
import { renderCallerZoneBlock } from "./system-prompt.js";
import type {
  HighlightContext,
  OwnerOrientationRequest,
} from "../brain/knowledge/orientation-types.js";
import type { ReturningTurn } from "./returning-evidence.js";
import type { OriginalFence } from "./returning-store.js";
import type { LabEnabled } from "./lab-tools.js";
import type { SendOptions, ToolCaller } from "@omnesis/agent";

const log = createLogger("gateway").child("agent:turn-context");
const TURN_CONTEXT_MS = 200;

interface OwnerOrientation {
  originalFence?: OriginalFence;
  /** Calendar candidates are hints. The actual originals are validated
   * inside the versioned store snapshot. */
  schedule?: (
    request: OwnerOrientationRequest,
    signal: AbortSignal,
  ) => Promise<OwnerOrientationRequest["schedule"]>;
  read: (
    request: OwnerOrientationRequest,
    signal: AbortSignal,
  ) => Promise<string | HighlightContext>;
  /** The retained root and directory only, without active Brain highlights. */
  retained?: (
    request: OwnerOrientationRequest,
    signal: AbortSignal,
  ) => Promise<string | HighlightContext>;
  /** Always sampled on the same gateway reader, outside the worker transaction. */
  dataVersion: () => number;
  settings: () => Pick<OwnerOrientationRequest, "rootMaxChars" | "excludedSources">;
}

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
  /** Only attended owner prompts with this clock defer their date to dispatch. */
  ownerClock?: () => number;
  ownerOrientation?: OwnerOrientation;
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

/** Return a getter so a pending profile, hint or separate note cannot outlive
 * our check. A retry is for ordinary writes only, never for a privacy change. */
async function prepareOrientation(
  source: OwnerOrientation,
  request: OwnerOrientationRequest,
  signal: AbortSignal,
  lifetime: AbortSignal,
  brain: boolean,
  allowed: () => boolean,
) {
  const calendar = new Intl.DateTimeFormat("en-CA", { timeZone: request.timeZone });
  const day = calendar.format(request.now);
  const permitted = () => {
    if (!allowed()) return false;
    const { rootMaxChars, excludedSources } = source.settings();
    return (
      rootMaxChars === request.rootMaxChars &&
      excludedSources.length === request.excludedSources.length &&
      excludedSources.every((id, i) => id === request.excludedSources[i])
    );
  };
  // Resolve optional schedule candidates once, before sampling SQLite.
  // The two stores cannot share a transaction. A matching live copy is
  // still required on every retry so the leads cannot resurrect an edit.
  if (signal.aborted || !permitted()) return;
  const schedule = brain && source.schedule ? await source.schedule(request, signal) : undefined;
  const capture = (at: number, stop: AbortSignal) =>
    brain
      ? source.read({ ...request, now: at, ...(schedule ? { schedule } : {}) }, stop)
      : source.retained?.({ ...request, now: at }, stop);
  // Usage, history and task projections can commit in a short burst.
  // The first retry is immediate. After two collisions, sample the cheap
  // version counter for a quiet interval before reloading the entire view.
  // Both paths keep the same deadline and require a stable version across
  // the full worker read, even if the returned text is byte-identical.
  const stable = async (at: number, stop: AbortSignal, expected?: string) => {
    if (stop.aborted) return;
    const expired = new Promise<undefined>((resolve) =>
      stop.addEventListener("abort", () => resolve(undefined), { once: true }),
    );
    // At most 128 ms of settling across both remaining reads. The outer
    // deadline also counts worker time and cancellation wins every race.
    let samplesLeft = 16;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (stop.aborted || !permitted()) return;
      let version = source.dataVersion();
      if (!Number.isSafeInteger(version) || version < 0) return;
      if (attempt >= 2) {
        for (;;) {
          if (samplesLeft === 0) return;
          samplesLeft--;
          await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, 8)), expired]);
          if (stop.aborted || !permitted()) return;
          const current = source.dataVersion();
          if (!Number.isSafeInteger(current) || current < 0) return;
          if (current === version) break;
          version = current;
        }
      }
      const snapshot = await Promise.race([capture(at, stop), expired]);
      const section = typeof snapshot === "string" ? snapshot : snapshot?.text;
      if (stop.aborted || !permitted() || (expected !== undefined && section !== expected)) return;
      if (version !== source.dataVersion()) continue;
      if (section)
        return { version, section, excerpts: typeof snapshot === "object" ? snapshot : undefined };
      return;
    }
    return;
  };
  const initial = await stable(request.now, signal);
  if (!initial) return;
  const { section, excerpts } = initial;
  let version = initial.version;
  let withdrawn = false;
  return {
    excerpts,
    read(now: number) {
      try {
        return !withdrawn &&
          !lifetime.aborted &&
          calendar.format(now) === day &&
          permitted() &&
          version === source.dataVersion()
          ? section
          : "";
      } catch {
        return "";
      }
    },
    async refresh(now: number) {
      // Only the originally admitted text may return. Once a recheck
      // fails, keep this private section out of every later dispatch.
      try {
        if (withdrawn || lifetime.aborted) return;
        if (!permitted() || calendar.format(now) !== day) {
          withdrawn = true;
          return;
        }
        if (version === source.dataVersion()) return;
        withdrawn = true;
        const stop = AbortSignal.any([lifetime, AbortSignal.timeout(TURN_CONTEXT_MS)]);
        const verified = await stable(now, stop, section);
        if (verified) {
          version = verified.version;
          withdrawn = false;
        }
      } catch {
        withdrawn = true;
      }
    },
  };
}

/**
 * Let optional reads share one deadline. A miss discards only its
 * own section. No text or error from a read belongs in diagnostics.
 */
export function prepareTurnContext(
  reads: TurnContextReads,
  caller: ToolCaller | undefined,
  text: string,
  enabled: LabEnabled = () => false,
  timeZone?: string,
  returning?: ReturningTurn,
): SendOptions["prepareContext"] {
  const owner = caller?.kind === "operator";
  const profile = owner ? reads.profileSection : undefined;
  const pages = reads.namedPagesNote;
  const clock = owner ? reads.ownerClock : undefined;
  const orientation = owner ? reads.ownerOrientation : undefined;
  if (!profile && !pages && !clock && !orientation) return undefined;
  return async (signal, turn) => {
    signal.throwIfAborted();
    const generation = erasureGeneration(reads);
    if (generation < 0)
      return {
        get systemPromptSection() {
          return clock ? renderCallerZoneBlock(timeZone, new Date(clock())) : "";
        },
      };
    let withheld = false;
    const current = () => !withheld && !signal.aborted && generation === erasureGeneration(reads);
    const timeout = new AbortController();
    const stop = AbortSignal.any([signal, timeout.signal]);
    const expired = new Promise<undefined>((resolve) => {
      stop.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    const timer = setTimeout(() => timeout.abort(), TURN_CONTEXT_MS);
    const read = async <T>(run: () => T | Promise<T>) => {
      try {
        return await Promise.race([run(), expired]);
      } catch {
        log.warn("Optional turn context unavailable");
        return undefined;
      }
    };
    try {
      const brain = owner && !!(pages || orientation) && enabled("brain");
      const tasks = !!(pages || orientation) && enabled("tasks");
      const suggest = !!pages && brain;
      const query = text.slice(0, 4096);
      // An unrelated slow profile must not consume the time available to
      // open an already selected row. Race each read against the common
      // admission deadline, then use the turn's own signal for delivery.
      const overviewRead =
        orientation && (brain || orientation.retained)
          ? read(() => {
              const { rootMaxChars, excludedSources } = orientation.settings();
              return prepareOrientation(
                orientation,
                {
                  query,
                  tasks,
                  ...(brain && turn && returning?.excerpts ? { proposeExcerpts: true } : {}),
                  now: (clock ?? Date.now)(),
                  timeZone: normalizeTimeZone(timeZone) ?? hostTimeZone(),
                  rootMaxChars,
                  excludedSources: [...excludedSources],
                },
                stop,
                signal,
                brain,
                () => current() && brain === enabled("brain") && tasks === enabled("tasks"),
              );
            })
          : undefined;
      const [facts, modelNote, originals, overview] = await Promise.all([
        profile ? read(() => profile(query, stop)) : "",
        pages ? read(() => pages(text, suggest, stop)) : "",
        brain && orientation && turn && returning
          ? returning.prepare
            ? read(() => returning.prepare!(turn, signal))
            : overviewRead?.then((view) =>
                !stop.aborted && view?.excerpts && returning.excerpts
                  ? read(() => returning.excerpts!(turn, signal, view.excerpts!))
                  : undefined,
              )
          : undefined,
        overviewRead,
      ]);
      signal.throwIfAborted();
      // A CLI handshake, HTTP redirect or provider-side continuation can
      // reuse an already bound prompt. Revoke it on a privacy or date change,
      // without canceling the turn on unrelated writes.
      const day = new Intl.DateTimeFormat("en-CA", {
        timeZone: normalizeTimeZone(timeZone) ?? hostTimeZone(),
      });
      const permission = (scope?: "inherited") => {
        try {
          const revision = erasureGeneration(reads);
          // An unavailable erasure stamp at admission permits a bare prompt
          // only. Never reintroduce optional content later in this turn.
          if (revision < 0) withheld = true;
          return JSON.stringify([
            revision,
            withheld,
            enabled("brain"),
            enabled("tasks"),
            orientation?.settings(),
            scope === "inherited" ? originals?.canContinue() : originals?.valid(),
            day.format((clock ?? Date.now)()),
          ]);
        } catch {
          return undefined;
        }
      };
      return {
        sourcePassages: originals
          ? () => (current() && enabled("brain") ? originals.packet() : undefined)
          : undefined,
        refresh: overview ? () => overview.refresh((clock ?? Date.now)()) : undefined,
        guardStart(scope) {
          const admitted = permission(scope);
          return () => !signal.aborted && admitted !== undefined && admitted === permission(scope);
        },
        get systemPromptSection() {
          const now = (clock ?? Date.now)();
          return [
            facts && current() ? facts : "",
            overview?.read(now),
            clock ? renderCallerZoneBlock(timeZone, new Date(now)) : "",
          ]
            .filter(Boolean)
            .join("\n\n");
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
