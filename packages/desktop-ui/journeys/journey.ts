// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Stage } from "./stage.js";

export interface Journey {
  readonly id: string;
  /** What the owner sets out to do. */
  readonly title: string;
  /** Areas of `desktop/parity/areas.json` it proves. */
  readonly areas: readonly string[];
  /**
   * `fresh`: a computer that never ran Omnesis. `library`: an open library with invented records.
   * The runner's target says how to bring the application there.
   */
  readonly starts: "fresh" | "library";
  readonly run: (stage: Stage) => Promise<void>;
}
