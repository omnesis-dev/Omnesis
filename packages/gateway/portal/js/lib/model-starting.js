// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// A model that was just chosen may still be loading when the gateway first
// reports on it. For its first minute it counts as starting, not as unavailable.

import { isEnabled } from "./capability-state.js";

/** How long a model just chosen may take to load before it counts as unavailable. */
export const MODEL_START_MS = 60_000;

/** When each kind of work last got another model, kept while the tab is open. */
const chosen = new Map();

export function modelChosen(role, now = Date.now()) {
  chosen.set(role, now);
}

export function modelCleared(role) {
  chosen.delete(role);
}

/** Whether the model chosen for `role` is still loading. */
export function isModelStarting(role, assignment, now = Date.now()) {
  const since = chosen.get(role);
  if (since === undefined || now >= since + MODEL_START_MS) return false;
  if (!assignment || assignment.kind === "disabled" || assignment.kind === "unresolved") return false;
  return !isEnabled(assignment);
}
