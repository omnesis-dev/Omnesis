// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { buttonTitle } from "../button-title.js";
import { numberedCard } from "../numbered.js";
import { extensionLink } from "../sources/choices.js";
import { codeCard, expiry, withoutCode } from "./code-card.js";
import { kindTitle } from "./kinds.js";
import { DevicePairing } from "./pairing.js";
import { DeviceScreen } from "./device-screen.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";
import type { DeviceRow } from "../../library/library.js";

const INSTALL_PAGE = "https://omnesis.dev/#install";

/** Connects something that its owner types a code into, or brings it back. */
export class CodePairingScreen extends DeviceScreen {
  readonly #kind: string;
  readonly #repairs: DeviceRow | undefined;
  readonly #opener: Screen;
  readonly #pairing: DevicePairing;

  /** @param opener The page the owner chose this on, which is done with once a device joined. */
  constructor(app: App, kind: string, repairs?: DeviceRow, opener?: Screen) {
    super(app);
    this.#opener = opener ?? this;
    this.#kind = kind;
    this.#repairs = repairs;
    this.#pairing = this.adopt(new DevicePairing(app, { kind, repairs }));
  }

  render(): UiNode {
    const { joined } = this.#pairing;
    return ui.page(
      { name: "code-pairing", title: this.#title(), width: "reading" },
      this.waiting(),
      joined
        ? ui.statusCard({
            name: "pairing-joined",
            kind: "ready",
            title: `${joined.name} is connected`,
            actions: ui.button({
              name: "pairing-done",
              title: "Done",
              style: "suggested",
              isDefault: true,
              onActivate: () => this.app.nav.leave(this.#opener),
            }),
          })
        : [numberedCard(this.#steps()), this.#code()],
    );
  }

  #title(): string {
    if (this.#repairs) return `Reconnect ${this.#repairs.name}`;
    switch (this.#kind) {
      case "collector":
        return "Connect without the app";
      case "cli":
        return "Connect the command line";
      default:
        return `Connect the ${kindTitle(this.#kind).toLowerCase()}`;
    }
  }

  #steps(): string[] {
    const enter = this.#repairs
      ? "When it asks to reconnect, enter the code below."
      : "When it asks, enter the code below.";
    switch (this.#kind) {
      case "collector":
        return this.#repairs
          ? [
              "Open Omnesis on the other computer and sign in again if it asks.",
              "If you use Omnesis there without the app, enter the code below when it asks.",
            ]
          : ["Run the install command below in a terminal on the other computer.", enter];
      case "browser":
        return [
          "Install the Omnesis extension in your browser.",
          "Open its settings and enter your library’s address.",
          enter,
        ];
      case "cli":
        return [
          "Install the Omnesis command line.",
          "Copy the command below, paste it into a terminal and press Enter.",
        ];
      default:
        return ["Open Omnesis there and enter your library’s address.", enter];
    }
  }

  #code(): Children {
    const app = this.app;
    const pairing = this.#pairing;
    const { code } = pairing;
    if (this.#kind === "cli") {
      return [
        ui.stack(
          { direction: "horizontal" },
          ui.button({
            name: "pairing-install-cli",
            title: "Get Omnesis",
            style: "link",
            symbol: "external",
            onActivate: () => app.run(app.call("openUrl", { url: INSTALL_PAGE })),
          }),
        ),
        ui.card(
          { padded: true },
          code
            ? [
                ui.text({ text: "Your one-time command is ready", style: "heading" }),
                command(
                  app,
                  "pairing-cli-command",
                  `omnesis pair ${code.code} --gateway-url ${code.address}`,
                ),
                expiry(pairing),
              ]
            : withoutCode(app, pairing, "inline-pairing-error"),
        ),
      ];
    }
    const install = this.#kind === "browser" ? extensionLink(app) : undefined;
    return [
      install &&
        ui.stack(
          { direction: "horizontal", justify: "start" },
          ui.button({
            name: "pairing-install-extension",
            title: buttonTitle(install.label),
            symbol: "external",
            onActivate: () => app.run(app.call("openUrl", { url: install.url })),
          }),
        ),
      codeCard(app, pairing),
      code &&
        this.#kind === "collector" &&
        !this.#repairs &&
        ui.group(
          {
            title: "On a computer without the app",
            description: "It installs Omnesis for the terminal on a Mac or Linux computer.",
          },
          ui.card(
            { padded: true },
            command(
              app,
              "pairing-install-command",
              `curl -fsSL https://omnesis.dev/install.sh | sh -s -- --collector --gateway-url ${code.address}`,
            ),
          ),
        ),
    ];
  }
}

/** A command its owner takes to a terminal. */
const command = (app: App, name: string, text: string): UiNode =>
  ui.code({
    name,
    text,
    wrap: true,
    copyTitle: "Copy Command",
    onCopy: () => app.run(app.call("copyText", { text })),
  });
