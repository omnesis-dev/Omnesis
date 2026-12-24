// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Who goes first when a search somebody waits for and a background one meet.
 *
 * A search somebody waits for (the portal, the apps, the agent, an MCP client)
 * starts at once, always. Background searches run one at a time, and one
 * starts only while nobody is waiting for another search, so at most one is
 * ever under way when somebody asks. A background search held back for
 * `maxDeferMs` starts anyway: steady use slows background work, never stops it.
 */

import { runWithPriority, workIsBackground } from "../priority.js";

/** Longest a background search gives way before it starts regardless. */
const MAX_DEFER_MS = 5_000;

interface Waiter {
  start: () => void;
  overdue: boolean;
}

export class SearchLanes {
  private interactive = 0;
  private backgroundRunning = false;
  /** Background searches not started yet, oldest first. */
  private readonly waiting: Waiter[] = [];
  private holdBackground: (() => { release(): void }) | undefined;

  constructor(private readonly maxDeferMs = MAX_DEFER_MS) {}

  /** Called around each search somebody waits for, to keep new background tasks from starting. */
  setBackgroundHold(hold: () => { release(): void }): void {
    this.holdBackground = hold;
  }

  /**
   * Run a search in the lane its caller's priority names. `run` is told how
   * long it was held back. Work with no priority, or a collector's, counts as
   * somebody waiting, and so do the reads the search makes.
   */
  async run<T>(run: (deferredMs: number) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!workIsBackground()) {
      this.interactive++;
      const hold = this.holdBackground?.();
      try {
        return await runWithPriority("user", () => run(0));
      } finally {
        hold?.release();
        this.interactive--;
        this.startNext();
      }
    }
    const asked = performance.now();
    await this.backgroundTurn(signal);
    try {
      return await run(Math.round(performance.now() - asked));
    } finally {
      this.backgroundRunning = false;
      this.startNext();
    }
  }

  /** Resolves holding the background turn; rejects with `signal`'s reason if it aborts first. */
  private backgroundTurn(signal: AbortSignal | undefined): Promise<void> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const waiter: Waiter = {
        overdue: false,
        start: () => {
          settle();
          resolve();
        },
      };
      const onAbort = () => {
        settle();
        this.waiting.splice(this.waiting.indexOf(waiter), 1);
        reject(signal!.reason);
      };
      const timer = setTimeout(() => {
        waiter.overdue = true;
        this.startNext();
      }, this.maxDeferMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(waiter);
      this.startNext();
    });
  }

  private startNext(): void {
    const next = this.waiting[0];
    if (!next || this.backgroundRunning) return;
    if (this.interactive > 0 && !next.overdue) return;
    this.waiting.shift();
    this.backgroundRunning = true;
    next.start();
  }
}
