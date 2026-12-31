// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Model } from "../runtime/model.js";
import type { UiRuntime } from "../runtime/runtime.js";

/** Whether the owner has the window in front of them: shown, and the one they are working in. */
export class Front extends Model {
  #shown: boolean;
  #focused: boolean;

  constructor(runtime: UiRuntime, hidden: boolean) {
    super();
    this.#shown = this.#focused = !hidden;
    this.own(runtime.on("visibility", (shown) => this.#take(() => (this.#shown = shown))));
    this.own(runtime.on("focus", (focused) => this.#take(() => (this.#focused = focused))));
  }

  get inFront(): boolean {
    return this.#shown && this.#focused;
  }

  #take(change: () => void): void {
    const before = this.inFront;
    change();
    if (before !== this.inFront) this.changed();
  }
}
