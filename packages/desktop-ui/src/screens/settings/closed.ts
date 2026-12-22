// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { restoreScreen } from "../lifecycle/index.js";
import { Maintenance } from "./maintenance.js";
import type { App } from "../../app/app.js";

/** The settings that work while no library is open: what can bring it back, or remove it. */
export class ClosedSettingsScreen extends Screen {
  readonly #app: App;
  readonly #maintenance: Maintenance;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#maintenance = this.adopt(new Maintenance(app));
    this.own(app.session.subscribe(() => this.changed()));
  }

  render(): UiNode {
    const joined = this.#app.session.state?.mode === "joined";
    return ui.page(
      { name: "closed-settings", title: "Settings", width: "reading" },
      this.#maintenance.card(),
      !joined &&
        ui.group(
          { title: "Protection" },
          this.#maintenance.recoveryKey(),
          ui.row({
            name: "settings-restore",
            title: "Restore from a backup",
            subtitle: "Replace this library with one you saved earlier.",
            icon: { symbol: "restore" },
            onActivate: () => this.#app.nav.push(restoreScreen(this.#app)),
          }),
        ),
      this.#maintenance.render(),
    );
  }
}
