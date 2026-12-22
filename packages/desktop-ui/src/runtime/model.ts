// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** State a screen draws from. Changing it asks for a render; it never touches the tree itself. */
export abstract class Model {
  readonly #listeners = new Set<() => void>();
  readonly #disposers = new Set<() => void>();
  #disposed = false;

  get disposed(): boolean {
    return this.#disposed;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const dispose of this.#disposers) dispose();
    this.#disposers.clear();
    this.#listeners.clear();
  }

  protected changed(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Ties a subscription, timer or child to the life of this model. */
  protected own(dispose: () => void): void {
    if (this.#disposed) dispose();
    else this.#disposers.add(dispose);
  }

  /** A child whose changes count as changes of this model. */
  protected adopt<M extends Model>(child: M): M {
    this.own(child.subscribe(() => this.changed()));
    this.own(() => child.dispose());
    return child;
  }

  /** Runs work now and again after each interval, never twice at once, until disposed. */
  protected every(milliseconds: number, work: () => Promise<void>): void {
    let timer: NodeJS.Timeout | undefined;
    const run = async (): Promise<void> => {
      try {
        await work();
      } finally {
        if (!this.#disposed) timer = setTimeout(() => void run(), milliseconds);
      }
    };
    this.own(() => clearTimeout(timer));
    void run();
  }
}
