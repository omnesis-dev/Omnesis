// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** How long after one delivery test the same receiver may be tested again. */
export const ROUTE_TEST_SPACING_MS = 10_000;

/**
 * Spaces delivery tests per key (a watch, or a connection): each test makes
 * the gateway POST to an address someone else chose, and spacing keeps a
 * caller from turning that into a stream.
 *
 * Holds only keys tested within the last spacing window, so it stays as small
 * as the number of tests sent in the last few seconds.
 */
export class TestSpacing {
  private readonly lastAt = new Map<string, number>();

  constructor(private readonly spacingMs: number = ROUTE_TEST_SPACING_MS) {}

  /** Whether a test for `key` may go now; when it may, it is counted as sent. */
  take(key: string, now: number): boolean {
    for (const [held, at] of this.lastAt) {
      if (now - at >= this.spacingMs) this.lastAt.delete(held);
    }
    if (this.lastAt.has(key)) return false;
    this.lastAt.set(key, now);
    return true;
  }
}
