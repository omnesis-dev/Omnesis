// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import { numberedCard } from "../numbered.js";
import { CodePairingScreen } from "./code-pairing.js";
import { DeviceScreen } from "./device-screen.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";

/** Another computer signs in to the same account, so it needs no code from here. */
export class ComputerScreen extends DeviceScreen {
  readonly #opener: Screen;

  constructor(app: App, opener?: Screen) {
    super(app);
    this.#opener = opener ?? this;
  }

  render(): UiNode {
    const { nav } = this.app;
    return ui.page(
      { name: "connect-computer", title: "Connect another computer", width: "reading" },
      this.waiting(),
      numberedCard([
        "Install and open Omnesis on the other computer, and say that you already have a library.",
        "Use the same Omnesis account, and choose whether to collect from that computer.",
        "If a request appears here, check that the codes match before you approve it.",
      ]),
      ui.group(
        {
          title: "Advanced",
          description: "For a server, or a computer you only use from a terminal.",
        },
        ui.stack(
          { direction: "horizontal" },
          ui.button({
            name: "pairing-without-app",
            title: "Connect Without the App…",
            onActivate: () =>
              nav.push(new CodePairingScreen(this.app, "collector", undefined, this.#opener)),
          }),
        ),
      ),
    );
  }
}
