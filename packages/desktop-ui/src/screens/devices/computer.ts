// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { CodePairingScreen } from "./code-pairing.js";
import { numbered } from "./numbered.js";
import type { App } from "../../app/app.js";

/** Another computer signs in to the same account, so it needs no code from here. */
export class ComputerScreen extends Screen {
  readonly #app: App;

  constructor(app: App) {
    super();
    this.#app = app;
  }

  render(): UiNode {
    const { nav } = this.#app;
    return ui.page(
      { name: "connect-computer", title: "Connect another computer", width: "reading" },
      numbered([
        "Install and open Omnesis on the other computer, and choose to sign in.",
        "Use the same Omnesis account, and choose whether to collect from that computer.",
        "If a request appears here, check that the codes match before you approve it.",
      ]),
      ui.group(
        { title: "Advanced" },
        ui.row({
          name: "pairing-without-app",
          icon: { symbol: "terminal" },
          title: "Connect without the app…",
          subtitle: "For a server, or a computer you only use from a terminal",
          onActivate: () => nav.push(new CodePairingScreen(this.#app, "collector")),
        }),
      ),
    );
  }
}
