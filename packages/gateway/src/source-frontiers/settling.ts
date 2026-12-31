// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which reports about a source the watch journal has caught up with.
 *
 * A report says its data is stored. A watch reads the journal, which is filled
 * later, so a deadline settled on the report alone could miss a reply that is
 * stored and not journalled yet. A report counts here once a pass that began
 * after it left nothing older behind.
 *
 * Reports can arrive faster than passes finish. Only the first one waiting is
 * kept beside the newest, so a busy source still settles, a pass at a time.
 */

import type { FrontierDates } from "./currency.js";

interface Waiting<Gate> {
  dates: FrontierDates;
  gate: Gate;
}

/** One place evidence waits, and what it takes to leave. */
class Stage<Gate> {
  settled: ReadonlyMap<string, FrontierDates> = new Map();
  private readonly waiting = new Map<string, { first: Waiting<Gate>; latest?: Waiting<Gate> }>();

  add(key: string, dates: FrontierDates, gate: Gate): void {
    const entry = this.waiting.get(key);
    if (entry) entry.latest = { dates, gate };
    else this.waiting.set(key, { first: { dates, gate } });
  }

  get empty(): boolean {
    return this.waiting.size === 0;
  }

  /** Settle what `passed` lets through and return it. */
  pass(passed: (gate: Gate) => boolean): Map<string, FrontierDates> {
    const through = new Map<string, FrontierDates>();
    for (const [key, entry] of this.waiting) {
      if (!passed(entry.first.gate)) continue;
      let next = entry.latest;
      through.set(key, entry.first.dates);
      if (next && passed(next.gate)) {
        through.set(key, next.dates);
        next = undefined;
      }
      if (next) this.waiting.set(key, { first: next });
      else this.waiting.delete(key);
    }
    // Replaced, never changed in place: a reader keeps the map it took.
    if (through.size > 0) this.settled = new Map([...this.settled, ...through]);
    return through;
  }
}

const keyOf = (sourceId: string, deviceId: string): string => `${sourceId}\u0000${deviceId}`;

/** What was settled at one instant. */
export interface SettledFrontiers {
  dates(sourceId: string, deviceId: string, indexed: boolean): FrontierDates | null;
}

export interface JournalPass {
  /** Everything announced before this instant is in the journal. */
  journaledThrough: number;
  /** How far the index had published when the pass read it, or null without an index. */
  indexPublished: string | null;
  /** The pass read every index publication there was. */
  indexSwept: boolean;
  /** The newest write in the corpus now, which an index has to pass to be caught up. */
  corpusBoundary: () => string | null;
}

export class FrontierSettling {
  private readonly journal = new Stage<number>();
  private readonly index = new Stage<string | null>();

  /** A report whose data has been announced to whoever fills the journal. */
  announced(sourceId: string, deviceId: string, dates: FrontierDates, at: number): void {
    this.journal.add(keyOf(sourceId, deviceId), dates, at);
  }

  passed(pass: JournalPass): void {
    if (pass.indexSwept) {
      this.index.pass(
        (boundary) =>
          boundary === null || pass.indexPublished === null || pass.indexPublished >= boundary,
      );
    }
    if (this.journal.empty) return;
    const settled = this.journal.pass((at) => at < pass.journaledThrough);
    if (settled.size === 0) return;
    const boundary = pass.corpusBoundary();
    for (const [key, dates] of settled) this.index.add(key, dates, boundary);
  }

  snapshot(): SettledFrontiers {
    const journal = this.journal.settled;
    const index = this.index.settled;
    return {
      dates: (sourceId, deviceId, indexed) =>
        (indexed ? index : journal).get(keyOf(sourceId, deviceId)) ?? null,
    };
  }
}
