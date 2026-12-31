// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Tells a watch whether a deadline has been met with silence.
 *
 * Every source the watch listens to has to have been heard from past the
 * deadline, each by its own standard, and what it sent has to have reached the
 * journal the watch reads.
 */

import { heardFrom, type FrontierContributor, type FrontierDates } from "./currency.js";
import type { SettledFrontiers } from "./settling.js";
import type { SourceWithCurrency } from "./reader.js";
import type { SilencePort, SilenceSubject } from "@omnesis/watch";
import type { SourceRecord } from "../data/repositories/SourceRepository.js";

export interface SilenceDeps {
  settled: SettledFrontiers;
  /** Read once, when a deadline first asks. */
  sources: () => readonly SourceWithCurrency[];
  /** The source types or ids whose rows a table holds; empty when nobody knows. */
  sourcesOfTable: (table: string) => readonly string[];
}

const earliest = (a: number | null | undefined, b: number | null): number | null =>
  a === null || a === undefined || b === null ? null : Math.min(a, b);

export function createSilencePort(deps: SilenceDeps): SilencePort {
  let sources: readonly SourceWithCurrency[] | undefined;
  const named = (names: readonly string[]) => {
    sources ??= deps.sources();
    const wanted = new Set(names);
    return sources.filter(({ source }: { source: SourceRecord }) =>
      [source.id, source.type].some((name) => wanted.has(name)),
    );
  };
  return {
    established(subjects: readonly SilenceSubject[], throughMs: number) {
      const waitingOn = new Set<string>();
      for (const subject of subjects) {
        const indexed = subject.kind === "documents" && subject.needsIndex;
        const names =
          subject.kind === "table"
            ? deps.sourcesOfTable(subject.table)
            : [subject.filter.source].flat();
        for (const { source, currency } of named(names)) {
          // The stored row bounds what settled: a wipe takes a claim back.
          const datesOf = (contributor: FrontierContributor): FrontierDates | null => {
            const settled = deps.settled.dates(source.id, contributor.deviceId, indexed);
            const stored = contributor.frontier;
            if (!settled || !stored) return null;
            return {
              checkedThrough: earliest(settled.checkedThrough, stored.checkedThrough),
              vouchedThrough: earliest(settled.vouchedThrough, stored.vouchedThrough),
            };
          };
          if (!heardFrom(currency, throughMs, datesOf)) waitingOn.add(source.id);
        }
      }
      return waitingOn.size === 0
        ? { established: true }
        : { established: false, waitingOn: [...waitingOn].sort() };
    },
  };
}
