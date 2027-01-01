// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { createLogger, hostTimeZone, normalizeTimeZone } from "@omnesis/core";
import { withoutOwnerContext } from "./optional-context.js";
import { renderCallerZoneBlock } from "./system-prompt.js";
import type {
  HighlightContext,
  OwnerOrientationRequest,
} from "../brain/knowledge/orientation-types.js";
import type { ReturningTurn } from "./returning-evidence.js";
import type { OriginalFence } from "./returning-store.js";
import type { LabEnabled } from "./lab-tools.js";
import type { TurnInspection } from "./brain-turn-inspection.js";
import type { DispatchGuard, SendOptions, ToolCaller } from "@omnesis/agent";

const log = createLogger("gateway").child("agent:turn-context");
const TURN_CONTEXT_MS = 200;
const orientationBudget = () => ({ reads: 0, samples: 0 });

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
  /** Optional narrower generation for an already bound transport. */
  dispatchStamp?: () => string | undefined;
  settings: () => Pick<OwnerOrientationRequest, "rootMaxChars" | "excludedSources">;
}

function dispatchStamp(source: OwnerOrientation) {
  try {
    return source.dispatchStamp?.() || undefined;
  } catch {
    // A partial store has no precise stamp. Keep its stronger
    // connection-wide check rather than rejecting a bare request.
    return;
  }
}

type TimedSection = { text: string; validFrom?: number; validUntil?: number };
type SectionRead = (stop: AbortSignal) => string | TimedSection | Promise<string | TimedSection>;

// Profile and page leads are independent of the overview. In particular,
// turning the Brain off cannot freeze a profile or defeat its expiry.
// Capture a dispatch stamp across the read, not after waiting for peers.
async function prepareSection(
  read: SectionRead,
  stamp: (() => string | undefined) | undefined,
  clock: () => number,
  allowed: () => boolean,
  signal: AbortSignal,
  lifetime: AbortSignal,
) {
  const generation = () => (stamp ? stamp() : "");
  const capture = async (stop: AbortSignal) => {
    if (stop.aborted || !allowed()) return;
    const revision = generation();
    if (revision === undefined) return;
    const result = await read(stop);
    const section = typeof result === "string" ? { text: result } : result;
    if (!section.text || stop.aborted || !allowed() || revision !== generation()) return;
    return { ...section, revision };
  };
  const initial = await capture(signal);
  if (!initial) return;
  let snapshot: typeof initial | undefined = initial;
  const inTime = (now: number) =>
    (initial.validFrom === undefined || now >= initial.validFrom) &&
    (initial.validUntil === undefined || now < initial.validUntil);
  const visible = () => {
    try {
      return !!snapshot && allowed() && inTime(clock()) && snapshot.revision === generation();
    } catch {
      return false;
    }
  };
  return {
    read: () => (visible() ? initial.text : ""),
    guard(inherited: boolean) {
      if (!visible()) return;
      const bound = snapshot;
      // A provider may already hold this text. For that chain alone,
      // revalidating the identical section and deadlines is sufficient.
      return () => (inherited || bound === snapshot) && visible();
    },
    async refresh(deadline?: AbortSignal) {
      if (!snapshot || visible()) return;
      snapshot = undefined;
      try {
        if (!allowed() || !inTime(clock())) return;
        const stop = deadline ?? AbortSignal.any([lifetime, AbortSignal.timeout(TURN_CONTEXT_MS)]);
        const same = await Promise.race([
          capture(stop),
          new Promise<undefined>((resolve) =>
            stop.addEventListener("abort", () => resolve(undefined), { once: true }),
          ),
        ]);
        if (
          same &&
          same.text === initial.text &&
          same.validFrom === initial.validFrom &&
          same.validUntil === initial.validUntil
        )
          snapshot = same;
      } catch {
        // An inconclusive refresh permanently drops just this section.
      }
    },
  };
}

export interface TurnContextReads {
  /** Brackets live profile and page reads, including sessions with no overview. */
  contextDispatchStamp?: () => string | undefined;
  /** Changes on a source removal, deletion or purge, even if later undone. */
  contextErasureGeneration?: () => number;
  /** A model-only reminder to open any maintained pages the message names. */
  namedPagesNote?: (
    message: string,
    suggest: boolean,
    signal: AbortSignal,
  ) => string | Promise<string>;
  /** An unscoped profile is for the operator alone, independently of Brain or Tasks. */
  profileSection?: (message: string, signal: AbortSignal) => Promise<string | TimedSection>;
  /** Only attended owner prompts with this clock defer their date to dispatch. */
  ownerClock?: () => number;
  ownerOrientation?: OwnerOrientation;
}

// Standalone hosts without a store have no generation. A gateway whose
// privacy state cannot be checked still answers without optional context.
export function erasureGeneration(reads: TurnContextReads): number {
  try {
    return reads.contextErasureGeneration?.() ?? 0;
  } catch {
    return -1;
  }
}

export function turnDeadline(signal: AbortSignal, timeoutMs = TURN_CONTEXT_MS) {
  const timeout = new AbortController();
  const stop = AbortSignal.any([signal, timeout.signal]);
  const expired = new Promise<undefined>((resolve) => {
    stop.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  return { stop, expired, clear: () => clearTimeout(timer) };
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
  const capture = (at: number, stop: AbortSignal, expected?: string) => {
    const input = {
      ...request,
      now: at,
      ...(schedule ? { schedule } : {}),
      ...(expected === undefined ? {} : { recheckChars: expected.length }),
    };
    return brain ? source.read(input, stop) : source.retained?.(input, stop);
  };
  // Usage, history and task projections can commit in a short burst.
  // After a collision, a read in the gap between writes can qualify and
  // then lose the entire view at binding. Sample before each retry. A
  // refresh against a live journal already signals a competing write.
  // Every worker read still needs a stable version from start to finish.
  const stable = async (
    at: number,
    stop: AbortSignal,
    expected?: string,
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
        // One short gap between commits can fool the first sample. Save
        // the last worker read for two consecutive quiet intervals, still
        // inside the original sample, read and wall-clock budgets.
        let quiet = 0;
        while (quiet < (budget.reads === maxReads - 1 ? 2 : 1)) {
          if (budget.samples >= maxSamples) return;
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
      const snapshot = await Promise.race([capture(at, stop, expected), expired]);
      const section = typeof snapshot === "string" ? snapshot : snapshot?.text;
      if (stop.aborted || !permitted() || (expected !== undefined && section !== expected)) return;
      // Bind the narrower post-delivery generation *inside* the stable
      // read. Sampling it later could miss a change before the first send.
      const dispatch = section ? dispatchStamp(source) : undefined;
      if (version !== source.dataVersion()) continue;
      // An empty, stable preview is distinct from a canceled or failed read.
      if (section || (request.preview && section === ""))
        return {
          version,
          dispatch,
          section,
          excerpts: typeof snapshot === "object" ? snapshot : undefined,
        };
      return;
    }
    return;
  };
  const initial = await stable(request.now, signal);
  if (!initial) return;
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
    read: (now: number, bound = false) => (active(now, bound) ? section : ""),
    // A receipt may be confirmed much later than the bind. Do not
    // revoke it on token accounting. Reopening still checks the exact
    // selected source revisions as well as this generation.
    selected: (now: number, scope?: "inherited") => active(now, true, scope),
    async refresh(now: number, stop: AbortSignal, budget = orientationBudget()) {
      // Only the originally admitted text may return. Once a recheck
      // fails, keep this private section out of every later dispatch.
      try {
        if (withdrawn || lifetime.aborted) return;
        if (!permitted() || !inTime(now) || calendar.format(now) !== day) {
          withdrawn = true;
          return;
        }
        if (version === source.dataVersion()) return;
        withdrawn = true;
        const verified = await stable(
          now,
          stop,
          section,
          dispatch !== undefined ? "dispatch" : undefined,
          budget,
        );
        // A review can withdraw a whole proof or one optional body
        // without changing any of the words in the brief. Recheck
        // the complete selection before restoring its authority.
        if (verified && isDeepStrictEqual(verified.excerpts, excerpts)) {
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
  inspection?: TurnInspection,
): SendOptions["prepareContext"] {
  const owner = caller?.kind === "operator";
  const observe = owner ? inspection : undefined;
  const profile = owner ? reads.profileSection : undefined;
  const pages = reads.namedPagesNote;
  const clock = owner ? reads.ownerClock : undefined;
  const orientation = owner ? reads.ownerOrientation : undefined;
  const omit = owner && withoutOwnerContext(text);
  if (!profile && !pages && !clock && !orientation && !omit) return undefined;
  return async (signal, turn) => {
    signal.throwIfAborted();
    const generation = erasureGeneration(reads);
    if (generation < 0 || omit)
      return {
        omitSessionSection: true,
        guardStart(scope) {
          const tasks = enabled("tasks"),
            brain = enabled("brain");
          const guard: DispatchGuard = () =>
            !signal.aborted &&
            tasks === enabled("tasks") &&
            brain === enabled("brain") &&
            generation === erasureGeneration(reads);
          if (!scope && generation >= 0) observe?.bind(guard);
          return guard;
        },
        get systemPromptSection() {
          const asOf = (clock ?? Date.now)();
          const section = clock ? renderCallerZoneBlock(timeZone, new Date(asOf)) : "";
          observe?.system({ asOf, clock: section, omitted: omit });
          return section;
        },
      };
    let withheld = false;
    const current = () => !withheld && !signal.aborted && generation === erasureGeneration(reads);
    const { stop, expired, clear } = turnDeadline(signal);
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
          ? read(() =>
              prepareOrientation(
                orientation,
                {
                  query,
                  tasks,
                  ...(brain && turn && returning ? { proposeExcerpts: true } : {}),
                  clock,
                  timeZone,
                },
                stop,
                signal,
                brain,
                () => current() && brain === enabled("brain") && tasks === enabled("tasks"),
              ),
            )
          : undefined;
      const section = (load: SectionRead, allowed = current) =>
        read(() =>
          prepareSection(
            load,
            reads.contextDispatchStamp,
            clock ?? Date.now,
            allowed,
            stop,
            signal,
          ),
        );
      const [facts, modelNote, originals, overview] = await Promise.all([
        profile ? section((s) => profile(query, s)) : undefined,
        pages
          ? section(
              (s) => pages(text, suggest, s),
              () => current() && tasks === enabled("tasks") && (!suggest || enabled("brain")),
            )
          : undefined,
        brain && orientation && turn && returning
          ? returning.prepare
            ? read(() => returning.prepare!(turn, signal))
            : overviewRead?.then((view) =>
                !stop.aborted && returning.excerpts
                  ? read(() =>
                      returning.excerpts!(
                        turn,
                        signal,
                        view?.excerpts,
                        // A passage can be staged before a refresh removes
                        // its authority, or confirmed after expiry. Recheck
                        // on commit and on every later use of the receipt.
                        (scope) => view?.selected((clock ?? Date.now)(), scope) ?? false,
                      ),
                    )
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
      const permission = (bound: boolean, scope?: "inherited", includeView = bound) => {
        try {
          const revision = erasureGeneration(reads);
          // An unavailable erasure stamp at admission permits a bare prompt
          // only. Never reintroduce optional content later in this turn.
          if (revision < 0) withheld = true;
          const stamp =
            scope === "inherited" || !bound || !overview || !orientation
              ? null
              : (dispatchStamp(orientation) ?? !!overview.read((clock ?? Date.now)()));
          const authority = JSON.stringify([
            revision,
            withheld,
            enabled("brain"),
            enabled("tasks"),
            orientation?.settings(),
            !includeView ||
              overview?.excerpts?.validUntil === undefined ||
              (clock ?? Date.now)() < overview.excerpts.validUntil,
            scope === "inherited" ? originals?.canContinue() : originals?.valid(),
            day.format((clock ?? Date.now)()),
          ]);
          return { stamp, authority };
        } catch {
          return undefined;
        }
      };
      const renderSection = (now: number, view?: string, profile?: string) => {
        const section = clock ? renderCallerZoneBlock(timeZone, new Date(now)) : "";
        observe?.system({ asOf: now, view, profile, clock: section });
        return [profile, view, section].filter(Boolean).join("\n\n");
      };
      const renderNote = (note = "") => {
        observe?.pages(note);
        return note;
      };
      return {
        sourcePassages: originals
          ? () => {
              if (!current() || !enabled("brain")) return;
              return originals.packet(
                overview?.excerpts && overview.read((clock ?? Date.now)())
                  ? overview.excerpts
                  : undefined,
                !!observe,
              );
            }
          : undefined,
        refresh:
          overview || facts || modelNote
            ? async () => {
                // A slow profile must not starve an already stale overview.
                // If a write landed during either auxiliary read, check
                // again within the same deadline and worker read budget.
                const deadline = turnDeadline(signal);
                const budget = orientationBudget();
                const check = () => overview?.refresh((clock ?? Date.now)(), deadline.stop, budget);
                try {
                  await Promise.all([
                    check(),
                    facts?.refresh(deadline.stop),
                    modelNote?.refresh(deadline.stop),
                  ]);
                  if (facts || modelNote) await check();
                } finally {
                  deadline.clear();
                }
              }
            : undefined,
        confirmInherited:
          facts || modelNote
            ? async () => {
                // Never recapture the overview or open another original here.
                await Promise.all([facts?.refresh(), modelNote?.refresh()]);
              }
            : undefined,
        guardStart(scope) {
          // Capture inclusion once. A view dropped before binding
          // never contributed text and need not cancel a plain request.
          const bound = !!overview?.read((clock ?? Date.now)());
          const profileValid = facts?.guard(scope === "inherited");
          const noteValid = modelNote?.guard(scope === "inherited");
          let includeView = bound;
          let includeProfile = !!profileValid;
          let includeNote = !!noteValid;
          const admitted = permission(bound, scope);
          const currentStamp = () => {
            if (!admitted || signal.aborted) return;
            const live = permission(bound, scope, includeView);
            return live?.authority === admitted.authority ? live.stamp : undefined;
          };
          const guard: DispatchGuard = () =>
            !!admitted &&
            currentStamp() === admitted.stamp &&
            (!includeProfile || profileValid?.() === true) &&
            (!includeNote || noteValid?.() === true);
          if (!scope) observe?.bind(guard);
          // An unrelated write may move the journal shared by the overview,
          // profile and page hint. Never renew inherited context, original
          // receipts or a missing stamp. Keep the original guard invalid.
          if (!scope && bound && overview && !originals && typeof admitted?.stamp === "string") {
            // A commit can also land between guard creation and serialization.
            // Compare exactly what was bound. An omitted view stays omitted
            // for this request only. Always reread the live session attachment.
            let captured = false;
            guard.readSections = (mode) => {
              const now = (clock ?? Date.now)();
              const view = includeView ? overview.read(now, mode === "compare") : "";
              const profile = includeProfile ? facts?.read() : "";
              const hint = includeNote ? modelNote?.read() : "";
              if (!mode && !captured) {
                captured = true;
                includeView = !!view;
                includeProfile = !!profile;
                includeNote = !!hint;
              }
              return {
                systemPromptSection: renderSection(now, view, profile),
                modelNote: renderNote(hint),
              };
            };
            guard.revalidate = async () => {
              const changed = currentStamp();
              if (typeof changed !== "string" || changed === admitted.stamp) return;
              // Let the journal settle before checking the other sections.
              // All reads share one deadline. A changed proof or expiry
              // withdraws its section even if the words stayed identical.
              const stop = AbortSignal.any([signal, AbortSignal.timeout(TURN_CONTEXT_MS)]);
              if (includeView) await overview.refresh((clock ?? Date.now)(), stop);
              if (stop.aborted || (includeView && !overview.selected((clock ?? Date.now)())))
                return;
              await Promise.all([
                includeProfile ? facts?.refresh(stop) : undefined,
                includeNote ? modelNote?.refresh(stop) : undefined,
              ]);
              const next = currentStamp();
              if (stop.aborted || typeof next !== "string") return;
              const profile = includeProfile ? facts?.guard(false) : undefined;
              const note = includeNote ? modelNote?.guard(false) : undefined;
              if (includeProfile !== !!profile || includeNote !== !!note) return;
              return () =>
                currentStamp() === next &&
                (profile?.() ?? true) &&
                (note?.() ?? true) &&
                (!includeView || overview.selected((clock ?? Date.now)()));
            };
          }
          return guard;
        },
        get systemPromptSection() {
          const now = (clock ?? Date.now)();
          return renderSection(now, overview?.read(now), facts?.read());
        },
        get modelNote() {
          return renderNote(modelNote?.read());
        },
      };
    } finally {
      clear();
    }
  };
}
