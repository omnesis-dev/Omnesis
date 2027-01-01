// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hostTimeZone, normalizeTimeZone } from "@omnesis/core";
import { erasureGeneration, type TurnContextReads } from "./turn-context.js";
import type { LabEnabled } from "./lab-tools.js";
import type { DispatchGuard } from "@omnesis/agent";

const WAIT_MS = 120_000;
// Covers the configured maxima for the overview (32k), profile (20k),
// directory, highlights and page note. Never cut a qualification in half.
const MAX_CHARACTERS = 65_536;

type Section = {
  kind: "profile" | "overview" | "directory" | "highlights" | "clock" | "pages";
  text: string;
};
type Originals = Parameters<NonNullable<DispatchGuard["onDispatch"]>>[0];
export type BrainTurnInspection =
  | {
      status: "ready";
      asOf: number;
      timeZone: string;
      omitted: boolean;
      sections: Section[];
      originals: {
        mode: "none" | "appended" | "replaced";
        characters: number;
        reason?: NonNullable<Originals>["reason"];
        refs: string[];
        truncated: false;
      };
    }
  | { status: "busy" | "disabled" | "timeout" | "unavailable" | "unsupported" };

interface SystemSections {
  asOf: number;
  clock: string;
  profile?: string;
  view?: string;
  omitted?: boolean;
}

export interface TurnInspection {
  bind(guard: DispatchGuard): void;
  system(sections: SystemSections): void;
  pages(note: string): void;
}

interface Target {
  entry: object;
  id: string;
  callerId: string;
  phase: "checking" | "queued" | "running";
  overtaken?: boolean;
}

interface Pending {
  identity: symbol;
  portalKey: string;
  valid: () => boolean;
  finish: (result: BrainTurnInspection) => void;
  target?: Target;
  binding?: { identity: symbol; system?: SystemSections; pages?: string };
}

function project(
  { asOf, profile, view, clock, omitted }: SystemSections,
  pages: string | undefined,
  timeZone: string,
  originals: Originals,
): BrainTurnInspection {
  const unavailable = { status: "unavailable" } as const;
  const refs = originals?.refs ?? [];
  const reason = originals?.reason;
  if (
    originals &&
    ((reason !== "prior_citations" && reason !== "current_highlights") ||
      !refs.length ||
      refs.length > 3 ||
      refs.some((ref) => !/^source:\S{1,256}$/u.test(ref)))
  )
    return unavailable;
  const sections: Section[] = [];
  if (profile) sections.push({ kind: "profile", text: profile });
  // These three sections are serialized as single-line JSON after fixed
  // headings. Embedded line breaks in untrusted strings are escaped. Keep
  // every byte of each emitted block, including its original framing.
  let replaced = false;
  for (const text of view?.split(/(?=\n\n## )/u) ?? []) {
    if (!text) continue;
    if (text.startsWith("\n\n## Maintained orientation "))
      sections.push({ kind: "overview", text });
    else if (text.startsWith("\n\n## Maintained pages "))
      sections.push({ kind: "directory", text });
    else if (text.startsWith("\n\n## Brain highlights ")) {
      // The unopened candidate is not what went out. Withhold the entire
      // replacement, including any rows now containing original bodies.
      if (originals?.mode === "replaced") replaced = true;
      else sections.push({ kind: "highlights", text });
    } else return unavailable;
  }
  if (originals?.mode === "replaced" && !replaced) return unavailable;
  if (clock) sections.push({ kind: "clock", text: clock });
  if (pages) sections.push({ kind: "pages", text: pages });
  return {
    status: "ready",
    asOf,
    timeZone,
    omitted: !!omitted,
    sections,
    originals: {
      mode: originals?.mode ?? "none",
      characters: originals?.characters ?? 0,
      ...(reason ? { reason } : {}),
      refs,
      truncated: false,
    },
  };
}

/** One owner-held request per service. There is no replay buffer. A
 * disconnected or expired request takes its partial binding with it. */
export class BrainTurnInspector {
  // Keep even a partially staged inspection out of object dumps.
  #pending?: Pending;

  async wait(
    portalKey: string,
    signal: AbortSignal,
    authorized: () => boolean,
    reads: TurnContextReads,
    enabled: LabEnabled,
  ): Promise<BrainTurnInspection> {
    const unavailable = { status: "unavailable" } as const;
    try {
      if (!portalKey || signal.aborted || !authorized()) return unavailable;
      const source = reads.ownerOrientation;
      if (!source || !enabled("brain")) return { status: "disabled" };
      if (this.#pending?.valid()) return { status: "busy" };
      this.#pending?.finish(unavailable);
      const generation = erasureGeneration(reads);
      if (generation < 0) return unavailable;
      const tasks = enabled("tasks");
      const settings = JSON.stringify(source.settings());
      const deadline = Date.now() + WAIT_MS;
      const { promise, resolve } = Promise.withResolvers<BrainTurnInspection>();
      const abort = () => finish(unavailable);
      const finish = (result: BrainTurnInspection) => {
        if (this.#pending?.finish !== finish) return;
        this.#pending = undefined;
        signal.removeEventListener("abort", abort);
        clearTimeout(timer);
        // Timers can be delayed by suspension, even during authorization.
        // Never resolve with private text past the wall-clock deadline.
        resolve(Date.now() >= deadline ? { status: "timeout" } : result);
      };
      const timer = setTimeout(() => finish({ status: "timeout" }), WAIT_MS);
      timer.unref();
      this.#pending = {
        identity: Symbol(),
        portalKey,
        finish,
        valid: () => {
          try {
            return (
              Date.now() < deadline &&
              !signal.aborted &&
              authorized() &&
              enabled("brain") &&
              enabled("tasks") === tasks &&
              generation === erasureGeneration(reads) &&
              settings === JSON.stringify(source.settings())
            );
          } catch {
            return false;
          }
        },
      };
      signal.addEventListener("abort", abort, { once: true });
      return promise;
    } catch {
      return unavailable;
    }
  }

  /** Reserve at arrival, before waiting for the conversation's lock. A later
   * chat can finish first, but cannot take this message's inspection. Only
   * the durable receipt for a fresh submission can authorize a dispatch. */
  admission(portalKey: string, entry: object, callerId: string, id: string) {
    const pending = this.#pending;
    if (pending?.portalKey !== portalKey) return;
    if (pending.target) {
      const prior = pending.target;
      if (prior.phase === "checking" && (prior.entry !== entry || prior.id !== id))
        prior.overtaken = true;
      return;
    }
    const target: Target = { entry, callerId, id, phase: "checking" };
    pending.target = target;
    return (receipt: "new" | "retry" | "failed") => {
      const active = this.#pending;
      if (active?.target !== target || target.phase !== "checking") return;
      if (!active.valid()) return active.finish({ status: "unavailable" });
      // A retry alone leaves the inspector armed. If another message arrived
      // meanwhile it may already have left, so never fall through to a third.
      if (receipt === "retry" && !target.overtaken) {
        delete active.target;
        return;
      }
      if (receipt !== "new") return active.finish({ status: "unavailable" });
      target.phase = "queued";
    };
  }

  start(
    entry: object,
    callerId: string,
    ids: readonly string[],
    zone: string | undefined,
    allowed: () => boolean,
  ): TurnInspection | undefined {
    const pending = this.#pending;
    const target = pending?.target;
    if (
      !pending ||
      target?.phase !== "queued" ||
      target.entry !== entry ||
      !ids.includes(target.id)
    )
      return;
    if (ids.length !== 1 || target.callerId !== callerId || !allowed()) {
      pending.finish({ status: "unsupported" });
      return;
    }
    if (!pending.valid()) {
      pending.finish({ status: "unavailable" });
      return;
    }
    target.phase = "running";
    return this.observer(pending.identity, normalizeTimeZone(zone) ?? hostTimeZone(), allowed);
  }

  // A model can run much longer than the inspection. Keep only the
  // attempt identity on its callbacks, never the HTTP waiter or its data.
  private observer(lease: symbol, timeZone: string, allowed: () => boolean): TurnInspection {
    // Keep only one binding. A count can be followed by a different
    // generation. A comparison must not replace the bytes already bound.
    return {
      bind: (guard) => {
        const pending = this.#pending;
        if (!pending || pending.identity !== lease) return;
        const identity = Symbol();
        pending.binding = { identity };
        guard.onDispatch = (originals) => this.dispatched(identity, timeZone, allowed, originals);
      },
      system: (sections) => {
        const pending = this.#pending;
        if (pending?.identity !== lease || !pending.binding || pending.binding.system) return;
        const { profile = "", view = "", clock } = sections;
        const pages = pending.binding.pages ?? "";
        if (profile.length + view.length + clock.length + pages.length > MAX_CHARACTERS)
          return pending.finish({ status: "unavailable" });
        pending.binding.system = sections;
      },
      pages: (note) => {
        const pending = this.#pending;
        if (pending?.identity !== lease || !pending.binding || pending.binding.pages !== undefined)
          return;
        const { profile = "", view = "", clock = "" } = pending.binding.system ?? {};
        if (profile.length + view.length + clock.length + note.length > MAX_CHARACTERS)
          return pending.finish({ status: "unavailable" });
        pending.binding.pages = note;
      },
    };
  }

  private dispatched(
    identity: symbol,
    timeZone: string,
    allowed: () => boolean,
    originals: Originals,
  ) {
    const pending = this.#pending;
    if (pending?.binding?.identity !== identity) return;
    const { system, pages } = pending.binding;
    pending.finish(
      system && allowed() && pending.valid()
        ? project(system, pages, timeZone, originals)
        : { status: "unavailable" },
    );
  }

  settled(entry: object, ids: readonly string[]) {
    const pending = this.#pending;
    const target = pending?.target;
    if (!pending || target?.entry !== entry || target.phase === "checking") return;
    if (ids.includes(target.id)) pending.finish({ status: "unsupported" });
  }

  /** "Send now" stops the previous turn in this chat. Preserve the inspection
   * of the queued message that will take its place. */
  interrupt(entry: object) {
    const pending = this.#pending;
    if (pending?.target?.entry === entry && pending.target.phase === "running")
      pending.finish({ status: "unavailable" });
  }

  cancel(entry?: object) {
    if (!entry || this.#pending?.target?.entry === entry)
      this.#pending?.finish({ status: "unavailable" });
  }
}
