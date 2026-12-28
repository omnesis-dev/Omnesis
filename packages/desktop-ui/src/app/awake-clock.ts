// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Model } from "../runtime/model.js";

const TICK_MS = 5_000;
/** A longer silence of a timer is no busy computer: it slept, or its owner set the clock. */
const ASLEEP_MS = 20_000;

/**
 * Time as the owner's computer lives it, for waits of a few seconds or minutes: the hours it slept do
 * not count, so a computer that wakes up has the rest of such a wait to find its network.
 */
export class AwakeClock extends Model {
  #missed = 0;
  #seen = Date.now();

  start(): void {
    this.every(TICK_MS, () => {
      this.now();
      return Promise.resolve();
    });
  }

  /** Milliseconds that only mean something next to another answer of this clock. */
  now(): number {
    const wall = Date.now();
    const gap = wall - this.#seen;
    this.#seen = wall;
    if (gap < 0 || gap > ASLEEP_MS) this.#missed += gap;
    return wall - this.#missed;
  }
}
