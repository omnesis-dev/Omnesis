// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, hostTimeZone, normalizeTimeZone } from "@omnesis/core";
import { withoutOwnerContext } from "./optional-context.js";
import { renderCallerZoneBlock } from "./system-prompt.js";
import {
  dispatchStamp,
  orientationBudget,
  prepareOrientation,
  type FirstReadRecovery,
  type OrientationBudget,
  type OwnerOrientation,
} from "./turn-orientation.js";
import type { ReturningTurn } from "./returning-evidence.js";
import type { LabEnabled } from "./lab-tools.js";
import type { TurnInspection } from "./brain-turn-inspection.js";
import type { DispatchGuard, SendOptions, ToolCaller } from "@omnesis/agent";

const log = createLogger("gateway").child("agent:turn-context");
const TURN_CONTEXT_MS = 200;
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
  const capture = async (stop: AbortSignal, expected?: TimedSection) => {
    while (!stop.aborted && allowed()) {
      const revision = generation();
      if (revision === undefined) return;
      const result = await read(stop);
      const section = typeof result === "string" ? { text: result } : result;
      if (!section.text || stop.aborted || !allowed()) return;
      if (
        expected &&
        (expected.text !== section.text ||
          expected.validFrom !== section.validFrom ||
          expected.validUntil !== section.validUntil)
      )
        return;
      const after = generation();
      if (revision === after) return { ...section, revision };
      // Only an interrupted opening gets a second read. Never renew a
      // different section or wait beyond the shared opening deadline.
      if (expected || after === undefined) return;
      expected = section;
    }
    return;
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
    visible,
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
          capture(stop, initial),
          new Promise<undefined>((resolve) =>
            stop.addEventListener("abort", () => resolve(undefined), { once: true }),
          ),
        ]);
        if (same) snapshot = same;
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

export function turnDeadline(
  signal: AbortSignal,
  timeoutMs = TURN_CONTEXT_MS,
  extendOnce?: () => number,
) {
  const timeout = new AbortController();
  const stop = AbortSignal.any([signal, timeout.signal]);
  const expired = new Promise<undefined>((resolve) => {
    stop.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  const expire = () => timeout.abort();
  let timer = setTimeout(() => {
    const remaining = extendOnce?.() ?? 0;
    if (remaining > 0) timer = setTimeout(expire, remaining);
    else expire();
  }, timeoutMs);
  return { stop, expired, clear: () => clearTimeout(timer) };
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
    // A transient failure is still a privacy decision for this turn.
    // In particular a discarded binding can fail before guardStart
    // captures permission for the rest of the prompt.
    const erasure = () => {
      const revision = erasureGeneration(reads);
      if (revision < 0) withheld = true;
      return revision;
    };
    const current = () => !withheld && !signal.aborted && generation === erasure();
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
      const recovery: FirstReadRecovery = {};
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
                brain && turn ? recovery : undefined,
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
      const [facts, modelNote, originals, initial] = await Promise.all([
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
      let overview = initial;
      let firstRead = !initial && !originals ? recovery.read : undefined;
      // A CLI handshake, HTTP redirect or provider-side continuation can
      // reuse an already bound prompt. Revoke it on a privacy or date change,
      // without canceling the turn on unrelated writes.
      const day = new Intl.DateTimeFormat("en-CA", {
        timeZone: normalizeTimeZone(timeZone) ?? hostTimeZone(),
      });
      const permission = (
        bound: boolean,
        scope?: "inherited",
        includeView = bound,
        probe?: "binding",
      ) => {
        try {
          const revision = erasure();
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
            scope === "inherited" ? originals?.canContinue() : originals?.valid(probe),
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
      let recovering = false;
      const refreshView = async (stop: AbortSignal, budget: OrientationBudget) => {
        if (firstRead) {
          const load = firstRead;
          firstRead = undefined;
          recovering = true;
          try {
            overview = await load(stop, budget);
          } catch {
            // Nothing was admitted. A later tool call cannot add it.
          } finally {
            recovering = false;
          }
        }
        await overview?.refresh(stop, budget);
      };
      let retryBinding: (() => Promise<void>) | undefined;
      const refresh = async () => {
        // Keep the same deadline and worker budget through binding. A
        // background commit can land between returning here and reading
        // the sections, including while another section is being read.
        const budget = orientationBudget();
        let end = performance.now() + TURN_CONTEXT_MS;
        // Check at the ordinary deadline. A write can also race the first
        // recovery read. Once it finishes, even empty, a slow profile
        // or page note cannot extend its deadline.
        const extend = () => {
          if (!recovering || !recovery.contended?.()) return 0;
          end += TURN_CONTEXT_MS;
          return end - performance.now();
        };
        const check = async (ms: number, extendOnce?: () => number) => {
          const deadline = turnDeadline(signal, ms, extendOnce);
          const peers = extendOnce ? turnDeadline(signal, ms) : deadline;
          try {
            await Promise.all([
              refreshView(deadline.stop, budget),
              facts?.refresh(peers.stop),
              modelNote?.refresh(peers.stop),
            ]);
            if (overview && !overview.read((clock ?? Date.now)()))
              await overview.refresh(deadline.stop, budget);
          } finally {
            deadline.clear();
            if (peers !== deadline) peers.clear();
          }
        };
        await check(TURN_CONTEXT_MS, firstRead ? extend : undefined);
        retryBinding = async () => {
          const remaining = end - performance.now();
          if (remaining > 0 && !signal.aborted) await check(remaining);
        };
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
        refresh: firstRead || overview || facts || modelNote ? refresh : undefined,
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
          const selected = overview;
          const bound = !!selected?.read((clock ?? Date.now)());
          const retry = scope ? undefined : retryBinding;
          if (!scope) retryBinding = undefined;
          if (!bound && overview && !overview.withdrawn && retry) {
            // Discard this attempt before inspecting the original. Asking
            // for receipt validity here can permanently close a passage
            // before the gateway has rechecked its original selection.
            const discarded: DispatchGuard = () => false;
            discarded.retryBinding = retry;
            return discarded;
          }
          const profileValid = facts?.guard(scope === "inherited");
          const noteValid = modelNote?.guard(scope === "inherited");
          let includeView = bound;
          let includeProfile = !!profileValid;
          let includeNote = !!noteValid;
          const admitted = permission(bound, scope, bound, bound && retry ? "binding" : undefined);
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
          if (scope) return guard;
          observe?.bind(guard);
          // A section without a guard stays out of this request, even if
          // its stamp becomes readable again before serialization.
          let captured = false;
          guard.readSections = (mode) => {
            const now = (clock ?? Date.now)();
            const view = includeView ? selected?.read(now, mode === "compare") : "";
            const profile = includeProfile ? facts?.read() : "";
            const hint = includeNote ? modelNote?.read() : "";
            if (!mode && !captured) {
              captured = true;
              includeView = !!view;
              includeProfile = !!profile;
              includeNote = !!hint;
              if (bound && !view && retry) guard.retryBinding = retry;
            }
            return {
              systemPromptSection: renderSection(now, view, profile),
              modelNote: renderNote(hint),
            };
          };
          guard.inherit = () => {
            const prior = permission(bound, "inherited", includeView);
            return () =>
              captured &&
              !!prior &&
              !signal.aborted &&
              permission(bound, "inherited", includeView)?.authority === prior.authority &&
              (!includeProfile || facts?.visible() === true) &&
              (!includeNote || modelNote?.visible() === true);
          };
          // Never renew a staged original. A profile or page hint needs
          // the same protection even when there is no overview.
          if (
            admitted &&
            !originals &&
            (bound ? typeof admitted.stamp === "string" : includeProfile || includeNote)
          ) {
            const validStamp = (stamp: ReturnType<typeof currentStamp>) =>
              bound ? typeof stamp === "string" : stamp === null;
            const viewValid = () => !includeView || !!selected?.selected((clock ?? Date.now)());
            let checked = false;
            guard.withoutOptional = () => {
              // Only before the first fetch, after a recheck withdrew
              // a section. Changing permissions still cancels the turn.
              const reduced: DispatchGuard = () => current() && validStamp(currentStamp());
              if (!captured || !checked || !reduced()) return;
              if (
                viewValid() &&
                (!includeProfile || facts?.visible()) &&
                (!includeNote || modelNote?.visible())
              )
                return;
              observe?.bind(reduced);
              const bare = {
                systemPromptSection: renderSection((clock ?? Date.now)()),
                modelNote: renderNote(),
              };
              reduced.readSections = () => bare;
              return reduced;
            };
            guard.revalidate = async () => {
              if (!validStamp(currentStamp())) return;
              checked = true;
              // Let the journal settle before checking the other sections.
              // All reads share one deadline. A changed proof or expiry
              // withdraws its section even if the words stayed identical.
              const stop = AbortSignal.any([signal, AbortSignal.timeout(TURN_CONTEXT_MS)]);
              const budget = orientationBudget();
              if (includeView) await selected?.refresh(stop, budget, true);
              if (stop.aborted || !viewValid()) return;
              await Promise.all([
                includeProfile ? facts?.refresh(stop) : undefined,
                includeNote ? modelNote?.refresh(stop) : undefined,
              ]);
              if (!viewValid()) await selected?.refresh(stop, budget, true);
              if (stop.aborted || !viewValid()) return;
              const next = currentStamp();
              if (!validStamp(next)) return;
              const profile = includeProfile ? facts?.guard(false) : undefined;
              const note = includeNote ? modelNote?.guard(false) : undefined;
              if (includeProfile !== !!profile || includeNote !== !!note) return;
              return () =>
                currentStamp() === next &&
                (profile?.() ?? true) &&
                (note?.() ?? true) &&
                viewValid();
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
