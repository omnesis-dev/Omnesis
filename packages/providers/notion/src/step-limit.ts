// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Longest one step keeps reading. The host stores nothing until a step ends. */
const STEP_MS = 5 * 60 * 1000;

/** Lookups of one step. Notion answers about three requests a second. */
const LOOKUPS_PER_STEP = 300;

/** Reads that fail in a row before the trouble is taken to be Notion's. */
const FAILURES_IN_A_ROW = 3;

/**
 * Says when a step hands over what it has read, though it has not come to its
 * end. The same place is listed again then, and what was read is passed over.
 */
export class StepLimit {
  private readonly startedAt = Date.now();
  private failures = 0;
  private lookups = 0;

  succeeded(): void {
    this.failures = 0;
  }

  failed(): void {
    this.failures++;
  }

  lookedUp(answered: boolean): void {
    this.lookups++;
    if (answered) this.succeeded();
    else this.failed();
  }

  /**
   * `pause`: another step goes on at once. `stop`: Notion fails one read after
   * another, so the rest waits for the next sync.
   */
  get reached(): "pause" | "stop" | undefined {
    if (this.failures >= FAILURES_IN_A_ROW) return "stop";
    if (this.lookups >= LOOKUPS_PER_STEP || Date.now() - this.startedAt > STEP_MS) return "pause";
    return undefined;
  }
}
