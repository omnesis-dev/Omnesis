// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Stage } from "./stage.js";

export interface Journey {
  readonly id: string;
  /** What the owner sets out to do. */
  readonly title: string;
  /** Journeys of `surfaces/journeys/` it proves. None for the gallery, which is no feature. */
  readonly areas: readonly string[];
  /**
   * `fresh`: a computer that never ran Omnesis. `library`: an open library with invented records.
   * `pictures`: a library with nothing but invented pictures and scripted models
   * (`scripts/picture-gateway.sh`), whose journeys follow one another in the order of the list.
   * `gallery`: every control the interface has, with no library (`scripts/gallery.ts`).
   * `scenes`: the windows the interface's tests drew, with no library (`scenes/player.ts`).
   * The runner's target says how to bring the application there.
   */
  readonly starts: "fresh" | "library" | "pictures" | "gallery" | "scenes";
  readonly run: (stage: Stage) => Promise<void>;
}
