// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Separating what a timed operation cost from what the machine lost while it
 * ran. A control thread (`flush-probe-worker.ts`) records the intervals it was
 * held up: a flush of its own file that stalled, or a sleep that overran. Time
 * an operation spent inside such an interval was the disk's or the scheduler's,
 * so it is not charged to the operation.
 */

/** `[startMs, endMs]` on the epoch clock. */
export type Interval = readonly [number, number];

/** Milliseconds of `window` covered by at least one of `stalls`. */
export function stalledMsWithin(window: Interval, stalls: readonly Interval[]): number {
  const [from, to] = window;
  const clipped = stalls
    .map(([s, e]) => [Math.max(s, from), Math.min(e, to)] as const)
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  let covered = 0;
  let reach = from;
  for (const [s, e] of clipped) {
    if (e <= reach) continue;
    covered += e - Math.max(s, reach);
    reach = e;
  }
  return covered;
}

export interface TimedRun {
  /** When the run ended, on the epoch clock. */
  endMs: number;
  ms: number;
}

export interface RunAttribution extends TimedRun {
  /** The part of `ms` the control thread was stalled too. */
  stalledMs: number;
  /** `ms` less `stalledMs`: what the run itself took. */
  ownMs: number;
}

/**
 * Each run's own time, given the control thread's stalls. `slackMs` widens
 * each run's window at its start by how late its end may have been observed.
 */
export function attributeRuns(
  runs: readonly TimedRun[],
  stalls: readonly Interval[],
  slackMs = 0,
): RunAttribution[] {
  return runs.map((run) => {
    const stalledMs = Math.min(
      run.ms,
      stalledMsWithin([run.endMs - run.ms - slackMs, run.endMs], stalls),
    );
    return { ...run, stalledMs, ownMs: run.ms - stalledMs };
  });
}

/**
 * The longest own time among `runs`, or `shortMaxMs` if that is longer: the
 * longest of the runs too short to be recorded one by one, which are charged
 * as they are.
 */
export function longestOwnMs(
  runs: readonly TimedRun[],
  stalls: readonly Interval[],
  shortMaxMs = 0,
): number {
  return attributeRuns(runs, stalls).reduce((max, r) => Math.max(max, r.ownMs), shortMaxMs);
}
