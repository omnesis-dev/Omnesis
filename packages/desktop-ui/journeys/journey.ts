// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Elsewhere } from "./elsewhere.js";
import type { Stage } from "./stage.js";

interface Described {
  readonly id: string;
  /** What the owner sets out to do. */
  readonly title: string;
  /** Journeys of `surfaces/journeys/` it proves. */
  readonly areas: readonly string[];
  /** It uses the tray, the notifications or the shortcuts of the desktop around the window. */
  readonly outside?: true;
}

/** One about the application and at most one library. */
export interface PlainJourney extends Described {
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

/** One about the part this computer has among the owner's others. */
export interface AccountJourney extends Described {
  /** `account`: a computer that never ran Omnesis, whose owner can sign in to a real account. */
  readonly starts: "account";
  readonly run: (stage: Stage, elsewhere: Elsewhere) => Promise<void>;
}

export type Journey = PlainJourney | AccountJourney;
