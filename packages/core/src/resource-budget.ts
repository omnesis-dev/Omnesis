// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** FIFO admission shared by callers of a bounded resource. */
export class ResourceBudget {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private limit: number) {
    this.setLimit(limit);
  }

  setLimit(limit: number): void {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Resource budget must be positive");
    this.limit = limit;
    this.drain();
  }

  get full(): boolean {
    return this.active >= this.limit;
  }

  async run<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (!this.full && this.waiting.length === 0) this.active += 1;
    else
      await new Promise<void>((resolve, reject) => {
        const admit = (): void => {
          signal?.removeEventListener("abort", cancel);
          this.active += 1;
          resolve();
        };
        const cancel = (): void => {
          const index = this.waiting.indexOf(admit);
          if (index < 0) return;
          this.waiting.splice(index, 1);
          reject(signal?.reason);
        };
        this.waiting.push(admit);
        signal?.addEventListener("abort", cancel, { once: true });
        this.drain();
      });
    try {
      signal?.throwIfAborted();
      return await operation();
    } finally {
      this.active -= 1;
      this.drain();
    }
  }

  private drain(): void {
    while (this.active < this.limit && this.waiting.length > 0) this.waiting.shift()!();
  }
}
