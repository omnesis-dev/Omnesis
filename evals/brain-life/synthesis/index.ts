// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { exchange } from "./exchange.js";
import { household } from "./household.js";
import { library } from "./library.js";
import type { Checkpoint } from "./types.js";

export type { Checkpoint, Facet } from "./types.js";

// Independent development references. These pages describe what the reader
// should know at each cutoff. Keep them out of the page writer's inputs.
export const checkpoints: Checkpoint[] = [...exchange, ...household, ...library].sort(
  (a, b) => Date.parse(a.asOf) - Date.parse(b.asOf) || a.id.localeCompare(b.id),
);
