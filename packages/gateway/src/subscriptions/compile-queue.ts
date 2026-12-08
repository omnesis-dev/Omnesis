// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * How many connection watch compiles run at once, and the order the rest wait in.
 *
 * A compile runs a model for one to several minutes, and an agent asked to set
 * up several watches asks for them together. Refusing all but one would send
 * the agent looking for another way in; running every one at once would let one
 * connection spend the model and the gateway's replay time without bound. So a
 * bounded number run — a few per connection and a few more across all of them —
 * and the rest wait first in, first out, each told how many wait ahead of it.
 *
 * A waiting compile a connection cannot start yet, because its own share is
 * taken, does not hold back another connection's: the first waiting request
 * whose connection has room starts. Within one connection the order is the
 * order of asking.
 *
 * Memory only. A compile does not survive a restart, and neither does its place
 * in line.
 */

/** How many compiles run at once: per connection, and in total. */
export interface CompileQueueLimits {
  readonly perConnection: number;
  readonly total: number;
}

export const COMPILE_QUEUE_LIMITS: CompileQueueLimits = { perConnection: 3, total: 4 };

/**
 * What changed in the line: the requests still waiting with how many wait
 * ahead of each, and the requests that just started.
 */
export interface CompileQueueChange {
  readonly waiting: ReadonlyMap<string, number>;
  readonly started: readonly string[];
}

/** The result of waiting: a slot to release once the compile settles, or word it was withdrawn. */
export type CompileSlot = { readonly release: () => void } | { readonly withdrawn: true };

interface Waiter {
  readonly id: string;
  readonly group: string;
  readonly resolve: (slot: CompileSlot) => void;
}

export class CompileQueue {
  private readonly limits: CompileQueueLimits;
  private readonly waiting: Waiter[] = [];
  private readonly running = new Map<string, string>();
  private readonly runningPerGroup = new Map<string, number>();

  constructor(
    limits: Partial<CompileQueueLimits> = {},
    private readonly onChange: (change: CompileQueueChange) => void = () => {},
  ) {
    this.limits = { ...COMPILE_QUEUE_LIMITS, ...limits };
  }

  /**
   * Wait for a slot to compile `id` for the connection `group`. Resolves at once
   * when one is free; otherwise once the requests ahead of it have started and a
   * slot has freed, or with `withdrawn` when {@link withdraw} removes it first.
   */
  acquire(id: string, group: string): Promise<CompileSlot> {
    return new Promise((resolve) => {
      this.waiting.push({ id, group, resolve });
      this.dispatch();
    });
  }

  /** Remove a waiting request; false when it is not waiting (running, or unknown). */
  withdraw(id: string): boolean {
    const index = this.waiting.findIndex((waiter) => waiter.id === id);
    if (index < 0) return false;
    const [waiter] = this.waiting.splice(index, 1);
    waiter!.resolve({ withdrawn: true });
    this.dispatch();
    return true;
  }

  /** How many requests wait ahead of `id`; null when it is not waiting. */
  ahead(id: string): number | null {
    const index = this.waiting.findIndex((waiter) => waiter.id === id);
    return index < 0 ? null : index;
  }

  /** How many compiles run now. */
  get runningCount(): number {
    return this.running.size;
  }

  /** Start every waiting request that has room, in order, and report the line. */
  private dispatch(): void {
    const started: string[] = [];
    for (let index = 0; index < this.waiting.length;) {
      if (this.running.size >= this.limits.total) break;
      const waiter = this.waiting[index]!;
      if ((this.runningPerGroup.get(waiter.group) ?? 0) >= this.limits.perConnection) {
        index += 1;
        continue;
      }
      this.waiting.splice(index, 1);
      this.running.set(waiter.id, waiter.group);
      this.runningPerGroup.set(waiter.group, (this.runningPerGroup.get(waiter.group) ?? 0) + 1);
      started.push(waiter.id);
      let released = false;
      waiter.resolve({
        release: () => {
          if (released) return;
          released = true;
          this.finish(waiter.id);
        },
      });
    }
    this.onChange({
      waiting: new Map(this.waiting.map((waiter, position) => [waiter.id, position])),
      started,
    });
  }

  private finish(id: string): void {
    const group = this.running.get(id);
    if (group === undefined) return;
    this.running.delete(id);
    const left = (this.runningPerGroup.get(group) ?? 1) - 1;
    if (left > 0) this.runningPerGroup.set(group, left);
    else this.runningPerGroup.delete(group);
    this.dispatch();
  }
}
