// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Per-run bounds; never persisted in a source cursor. */
export interface GoogleMembershipBudget {
  deadline: number;
  commitReserveMs: number;
  pauseReserveMs: number;
  now(): number;
}

export function googleMembershipBudget(
  deadline: number,
  now: () => number,
): GoogleMembershipBudget {
  const available = Math.max(0, deadline - now());
  return {
    deadline,
    commitReserveMs: Math.min(5_000, available / 10),
    pauseReserveMs: Math.min(65_000, available / 2),
    now,
  };
}

/** Quota pacing can consume the remaining request window before dispatch. */
export class GoogleMembershipPaused extends Error {}

/** Evaluate at dispatch, after quota pacing, keeping time for the durable commit. */
export function googleMembershipRequestOptions(
  signal?: AbortSignal,
  budget?: GoogleMembershipBudget,
) {
  signal?.throwIfAborted();
  const remaining = budget ? budget.deadline - budget.now() - budget.commitReserveMs : Infinity;
  if (remaining <= 0) throw new GoogleMembershipPaused();
  return { signal, timeout: Math.max(1, Math.min(30_000, remaining)), retry: false };
}
