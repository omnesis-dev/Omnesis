// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Private diagnostic regions only; no exception, input, path or ownership evidence. */
export const auxiliaryRestorePhases = [
  "entry-prefix",
  "entry-staging-open",
  "entry-authentication",
  "entry-staging-finalize",
  "entry-rebuild",
  "entry-cleanup",
  "analytics-engine",
  "analytics-crypto",
  "analytics-settings",
  "analytics-source-attach",
  "analytics-destination-attach",
  "analytics-confinement",
  "analytics-catalog",
  "analytics-schema",
  "analytics-copy",
  "analytics-sequences",
  "analytics-finalize",
  "analytics-cleanup",
] as const;
export type AuxiliaryRestorePhase = (typeof auxiliaryRestorePhases)[number];
export type AuxiliaryRestoreObserver = (
  event: Readonly<{
    phase: AuxiliaryRestorePhase;
    event: "entered" | "failed";
  }>,
) => void;
const phases = new Set<string>(auxiliaryRestorePhases);

/** One invocation's diagnostic callback can fail without replacing its operation or cleanup error. */
export class AuxiliaryRestoreObservation {
  #disabled = false;
  #failed = false;
  #phase: AuxiliaryRestorePhase;
  constructor(
    private readonly observer: AuxiliaryRestoreObserver,
    initial: AuxiliaryRestorePhase,
  ) {
    this.#phase = initial;
    this.enter(initial);
  }
  readonly observe: AuxiliaryRestoreObserver = (event) => {
    if (
      this.#disabled ||
      !event ||
      !phases.has(event.phase) ||
      !["entered", "failed"].includes(event.event)
    ) {
      this.#disabled = true;
      return;
    }
    if (event.event === "failed") {
      if (this.#failed) return;
      this.#failed = true;
    }
    try {
      this.observer({ phase: event.phase, event: event.event });
    } catch {
      this.#disabled = true;
    }
  };
  enter(phase: AuxiliaryRestorePhase): void {
    this.#phase = phase;
    this.observe({ phase, event: "entered" });
  }
  failed(): void {
    this.observe({ phase: this.#phase, event: "failed" });
  }
}
