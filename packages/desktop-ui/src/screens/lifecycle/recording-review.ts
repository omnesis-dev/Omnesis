// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { LibraryRefusal } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import { ui, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";

const review = z.object({ reviewRequired: z.boolean() });

const IDLE_MS = 30_000;
/** The notice leaves soon after the owner chose in the portal. */
const SHOWN_MS = 5000;

/**
 * Whether recordings from a backup wait for the owner to choose how they are kept. The choice is
 * made in the web portal, so all there is here is a notice while it is needed.
 */
export class RecordingReview extends Model {
  readonly #app: App;
  readonly #afterRestore: boolean;
  #required = false;
  #unknown = false;
  #due = 0;

  /** After a restore, failing to check is worth saying even when nothing was known to wait. */
  constructor(app: App, afterRestore = false) {
    super();
    this.#app = app;
    this.#afterRestore = afterRestore;
    this.every(SHOWN_MS, async () => {
      if (Date.now() < this.#due) return;
      await this.#check();
      if (!this.#required && !this.#unknown) this.#due = Date.now() + IDLE_MS;
    });
  }

  async #check(): Promise<void> {
    const library = this.#app.session.library;
    if (!library) return;
    let required = this.#required;
    let unknown = false;
    try {
      const answer = await library.api.json("GET", "/admin/recordings/restore-review", review);
      required = answer.reviewRequired;
    } catch (error) {
      const unavailable = error instanceof LibraryRefusal && [403, 404].includes(error.status);
      unknown = !required && (this.#afterRestore || !unavailable);
    }
    if (this.disposed || (required === this.#required && unknown === this.#unknown)) return;
    this.#required = required;
    this.#unknown = unknown;
    this.changed();
  }

  card(): UiNode | undefined {
    if (!this.#required && !this.#unknown) return undefined;
    return ui.statusCard({
      name: "recording-review-notice",
      kind: "attention",
      title: this.#required
        ? "Restored recordings are paused"
        : "Omnesis couldn’t check your restored recordings",
      message: this.#required
        ? "Choose how recordings are kept and transcribed in the web portal before they resume. Finished recordings stay available."
        : "It tries again by itself. You can also review them in the web portal.",
      actions: ui.button({
        name: "recording-review-portal",
        title: "Review in Web Portal",
        style: "suggested",
        disabled: this.#app.session.busy,
        onActivate: () => this.#app.run(this.#app.session.request("openPortal")),
      }),
    });
  }
}
