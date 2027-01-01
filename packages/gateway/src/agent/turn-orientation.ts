// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { hostTimeZone, normalizeTimeZone } from "@omnesis/core";
import type {
  HighlightContext,
  OwnerOrientationRequest,
  OwnerOrientationSnapshot,
} from "../brain/knowledge/orientation-types.js";
import type { OriginalFence } from "./returning-store.js";

export const orientationBudget = () => ({ reads: 0, samples: 0, exhausted: false });
export type OrientationBudget = ReturnType<typeof orientationBudget>;

export interface FirstReadRecovery {
  contended?: () => boolean;
  read?: (stop: AbortSignal, budget: OrientationBudget) => ReturnType<typeof prepareOrientation>;
}

type OrientationResult = string | HighlightContext | OwnerOrientationSnapshot;
type SelectedText = {
  section: string;
  directoryRefs: readonly string[];
  excerpts?: HighlightContext;
};

export interface OwnerOrientation {
  originalFence?: OriginalFence;
  /** Calendar candidates are hints. The actual originals are validated
   * inside the versioned store snapshot. */
  schedule?: (
    request: OwnerOrientationRequest,
    signal: AbortSignal,
  ) => Promise<OwnerOrientationRequest["schedule"]>;
  read: (request: OwnerOrientationRequest, signal: AbortSignal) => Promise<OrientationResult>;
  /** The retained root and directory only, without active Brain highlights. */
  retained?: (request: OwnerOrientationRequest, signal: AbortSignal) => Promise<OrientationResult>;
  /** Always sampled on the same gateway reader, outside the worker transaction. */
  dataVersion: () => number;
  /** Exact comparison for an already bound transport. */
  dispatchStamp?: () => string | undefined;
  settings: () => Pick<OwnerOrientationRequest, "rootMaxChars" | "excludedSources">;
}

export function dispatchStamp(source: OwnerOrientation) {
  try {
    return source.dispatchStamp?.() || undefined;
  } catch {
    // A partial store has no precise stamp. Keep its stronger
    // connection-wide check rather than rejecting a bare request.
    return;
  }
}

/** Return a getter so a pending profile, hint or separate note cannot outlive
 * our check. A retry is for ordinary writes only, never for a privacy change. */
export async function prepareOrientation(
  source: OwnerOrientation,
  {
    clock,
    timeZone,
    ...options
  }: Pick<OwnerOrientationRequest, "query" | "tasks" | "preview" | "proposeExcerpts"> & {
    clock?: () => number;
    timeZone?: string;
  },
  signal: AbortSignal,
  lifetime: AbortSignal,
  brain: boolean,
  allowed: () => boolean,
  recovery?: FirstReadRecovery,
) {
  const { rootMaxChars, excludedSources } = source.settings();
  const request: OwnerOrientationRequest = {
    ...options,
    now: (clock ?? Date.now)(),
    timeZone: normalizeTimeZone(timeZone) ?? hostTimeZone(),
    rootMaxChars,
    excludedSources: [...excludedSources],
  };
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
  const capture = (at: number, stop: AbortSignal, expected?: SelectedText) => {
    const input = {
      ...request,
      now: at,
      ...(schedule ? { schedule } : {}),
      ...(expected ? { recheckRefs: expected.directoryRefs } : {}),
    };
    return brain ? source.read(input, stop) : source.retained?.(input, stop);
  };
  // Task, document and knowledge changes can commit in a short burst.
  // After a collision, a read in the gap between writes can qualify and
  // then lose the entire view at binding. Sample before each retry. A
  // refresh against a live journal already signals a competing write.
  // Every worker read still needs a stable version from start to finish.
  const stable = async (
    at: number,
    stop: AbortSignal,
    expected?: SelectedText,
    mode?: "dispatch",
    budget = orientationBudget(),
  ) => {
    if (stop.aborted) return;
    const expired = new Promise<undefined>((resolve) =>
      stop.addEventListener("abort", () => resolve(undefined), { once: true }),
    );
    // An inspector can wait out a burst of commits without holding up a
    // message. Chat still gets four reads and at most 128 ms of settling.
    // Both paths require an uninterrupted read within their outer deadline.
    const maxReads = request.preview ? 8 : 4;
    const maxSamples = request.preview ? 48 : 16;
    while (budget.reads < maxReads) {
      if (stop.aborted || !permitted()) return;
      let version = source.dataVersion();
      if (!Number.isSafeInteger(version) || version < 0) return;
      if (mode === "dispatch" || budget.reads > 0) {
        // One short gap between commits can fool the first sample.
        let quiet = 0;
        while (quiet < (budget.reads === maxReads - 1 ? 2 : 1)) {
          if (budget.samples >= maxSamples) {
            budget.exhausted = true;
            return;
          }
          budget.samples++;
          await Promise.race([new Promise<void>((resolve) => setTimeout(resolve, 8)), expired]);
          if (stop.aborted || !permitted()) return;
          const current = source.dataVersion();
          if (!Number.isSafeInteger(current) || current < 0) return;
          quiet = current === version ? quiet + 1 : 0;
          version = current;
        }
      }
      budget.reads++;
      // A commit can interrupt a slow first read before it returns anything.
      // Keep just its starting generation to decide if recovery needs longer.
      if (recovery && !recovery.contended) {
        const first = version;
        recovery.contended = () => {
          try {
            const current = source.dataVersion();
            return (
              Number.isSafeInteger(current) && current >= 0 && current !== first && permitted()
            );
          } catch {
            return false;
          }
        };
      }
      const result = await Promise.race([capture(at, stop, expected), expired]);
      const { content: snapshot, directoryRefs } =
        typeof result === "object" && "directoryRefs" in result
          ? result
          : { content: result, directoryRefs: [] };
      const section = typeof snapshot === "string" ? snapshot : snapshot?.text;
      if (stop.aborted || !permitted()) return;
      // An unchanged sentence can have lost a witness or its expiry.
      // Even a read interrupted by a commit can disqualify that selection.
      // A later identical view must not restore a withdrawn passage.
      const excerpts = typeof snapshot === "object" ? snapshot : undefined;
      if (
        expected &&
        (section !== expected.section || !isDeepStrictEqual(excerpts, expected.excerpts))
      )
        return;
      // Bind the transport's comparison token *inside* the stable
      // read. Sampling it later could miss a change before the first send.
      const dispatch = section ? dispatchStamp(source) : undefined;
      if (version !== source.dataVersion()) continue;
      // An empty, stable preview is distinct from a canceled or failed read.
      if (section || (request.preview && section === "")) {
        return {
          version,
          dispatch,
          section,
          directoryRefs,
          excerpts,
        };
      }
      return;
    }
    budget.exhausted = true;
    return;
  };
  // When the worker misses the initial window there is no selection to
  // refresh. Keep only a way to start a new read under the same settings,
  // day and schedule. Never consume a result from the canceled operation.
  const budget = orientationBudget();
  if (recovery)
    recovery.read = async (stop, nextBudget) => {
      const now = (clock ?? Date.now)();
      if (lifetime.aborted || calendar.format(now) !== day || !permitted()) return;
      const fresh = await stable(now, stop, undefined, undefined, nextBudget);
      return fresh && admit(fresh);
    };
  try {
    const initial = await stable(request.now, signal, undefined, undefined, budget);
    return initial && admit(initial);
  } finally {
    if (recovery && !signal.aborted && !budget.exhausted) recovery.read = undefined;
  }

  function admit(initial: NonNullable<Awaited<ReturnType<typeof stable>>>) {
    const { section, excerpts } = initial;
    const inTime = (now: number) => excerpts?.validUntil === undefined || now < excerpts.validUntil;
    let { version, dispatch } = initial;
    let withdrawn = false;
    function active(now: number, delivered: boolean, scope?: "inherited") {
      try {
        return (
          !withdrawn &&
          !lifetime.aborted &&
          inTime(now) &&
          calendar.format(now) === day &&
          permitted() &&
          // Inherited responses may continue with fresh tools after
          // unrelated ingest. Permission, the day, expiry and all exact
          // selected revisions are still checked. This cannot grant a quote.
          (scope === "inherited" ||
            (delivered && dispatch !== undefined
              ? dispatch === dispatchStamp(source)
              : version === source.dataVersion()))
        );
      } catch {
        return false;
      }
    }
    return {
      excerpts,
      get withdrawn() {
        return withdrawn;
      },
      read: (now: number, bound = false) => (active(now, bound) ? section : ""),
      // A receipt may be confirmed much later than the bind. Do not
      // revoke it on token accounting. Reopening still checks the exact
      // selected source revisions as well as this generation.
      selected: (now: number, scope?: "inherited") => active(now, true, scope),
      async refresh(stop: AbortSignal, budget: OrientationBudget, bound = false) {
        // Only the originally admitted text may return. Once a recheck
        // fails, keep this private section out of every later dispatch.
        try {
          // A writer can commit just after stable's last sample. A fresh
          // prompt still needs a current snapshot. For a comparison with
          // already serialized text the exact dispatch stamp is sufficient.
          while (!withdrawn && !lifetime.aborted) {
            const now = (clock ?? Date.now)();
            if (!permitted() || !inTime(now) || calendar.format(now) !== day) {
              withdrawn = true;
              return;
            }
            if (version === source.dataVersion()) return;
            if (bound && dispatch !== undefined && dispatch === dispatchStamp(source)) return;
            withdrawn = true;
            const verified = await stable(
              now,
              stop,
              initial,
              dispatch !== undefined ? "dispatch" : undefined,
              budget,
            );
            if (!verified) return;
            version = verified.version;
            dispatch = verified.dispatch;
            withdrawn = false;
          }
        } catch {
          withdrawn = true;
        }
      },
    };
  }
}
