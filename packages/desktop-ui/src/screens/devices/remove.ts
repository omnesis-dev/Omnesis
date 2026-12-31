// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { plainFailure } from "../../app/plain-failure.js";
import { isAbort } from "../../library/api.js";
import { ui, type UiNode } from "../../runtime/element.js";
import {
  historyChoice,
  impactChanged,
  leaveLibrary,
  leavingImpact,
  type Keep,
  type LeavingImpact,
} from "./history.js";
import type { App } from "../../app/app.js";
import type { DeviceRow } from "../../library/library.js";

/** How a device leaves: removed while it still uses the library, or forgotten after it lost its access. */
export type Farewell = "remove" | "forget";

export const farewells: { readonly [farewell in Farewell]: { verb: string; done: string } } = {
  remove: { verb: "Remove", done: "removed" },
  forget: { verb: "Forget", done: "forgotten" },
};

/** Takes leave of a device that collected, once its owner chose what happens to what it collected. */
export class LeavingDeviceScreen extends Screen {
  readonly #app: App;
  readonly #device: DeviceRow;
  readonly #farewell: Farewell;
  #review: LeavingImpact;
  #data: Keep = "keep";
  #working = false;
  #failure: string | undefined;

  constructor(app: App, device: DeviceRow, farewell: Farewell, review: LeavingImpact) {
    super();
    this.#app = app;
    this.#device = device;
    this.#farewell = farewell;
    this.#review = review;
  }

  render(): UiNode {
    const app = this.#app;
    const { name } = this.#device;
    const deletes = this.#data === "delete";
    const { verb } = farewells[this.#farewell];
    return ui.page(
      {
        name: "device-remove-review",
        title: `${verb} ${name}`,
        subtitle:
          this.#farewell === "remove"
            ? "It stops reaching your library right away and leaves your devices for good."
            : "It leaves your devices for good.",
        width: "reading",
      },
      this.#failure !== undefined &&
        ui.statusCard({ name: "device-remove-failure", kind: "failed", title: this.#failure }),
      historyChoice(app, {
        name: "device-remove-data",
        device: name,
        sources: this.#review.sources,
        value: this.#data,
        disabled: this.#working,
        onChange: (value) => {
          this.#data = value;
          this.changed();
        },
      }),
      ui.stack(
        { direction: "horizontal", gap: "normal", justify: "end" },
        ui.button({
          name: "device-remove-cancel",
          title: "Cancel",
          disabled: this.#working,
          onActivate: () => app.nav.leave(this),
        }),
        ui.button({
          name: "device-remove-confirm",
          title: deletes ? `${verb} and Delete…` : verb,
          style: "destructive",
          busy: this.#working,
          disabled: this.#working,
          onActivate: () => app.run(this.#leave()),
        }),
      ),
    );
  }

  async #leave(): Promise<void> {
    const app = this.#app;
    const { id, name } = this.#device;
    const { verb, done } = farewells[this.#farewell];
    if (this.#working) return;
    const data = this.#data;
    if (data === "delete") {
      const agreed = await app.nav.confirm({
        name: "device-remove-delete",
        title: `${verb} ${name} and delete what it collected?`,
        message: `What only ${name} collected is removed from your library. Your original mail, messages and files are not touched.`,
        action: `${verb} and Delete`,
        destructive: true,
      });
      if (!agreed || this.disposed) return;
    }
    this.#working = true;
    this.#failure = undefined;
    this.changed();
    try {
      await leaveLibrary(app, id, this.#review, data);
      await app.library.refresh();
      app.nav.leave(this);
    } catch (error) {
      if (isAbort(error)) return;
      if (impactChanged(error)) await this.#reviewAgain();
      else this.#failure = plainFailure(error, `${name} could not be ${done}. Try again.`);
    } finally {
      this.#working = false;
      if (!this.disposed) this.changed();
    }
  }

  async #reviewAgain(): Promise<void> {
    const { id, name } = this.#device;
    this.#data = "keep";
    this.#failure = `The sources on ${name} changed. Review them and choose again.`;
    try {
      this.#review = (await leavingImpact(this.#app, id)) ?? this.#review;
    } catch {
      // The next attempt is refused the same way until the list can be read.
    }
  }
}
