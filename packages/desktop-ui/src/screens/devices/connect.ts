// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import { browserChoice } from "../sources/choices.js";
import { SourceSetupScreen } from "../sources/setup.js";
import { CodePairingScreen } from "./code-pairing.js";
import { ComputerScreen } from "./computer.js";
import { DeviceIcons, isPhone, kindTitle } from "./kinds.js";
import { PhonePairingScreen } from "./phone.js";
import { DeviceScreen } from "./device-screen.js";
import type { Screen } from "../../app/navigator.js";
import type { App } from "../../app/app.js";
import type { DeviceRow } from "../../library/library.js";

const offered: readonly (readonly [kind: string, detail: string])[] = [
  ["ios", "Scan a code with the Omnesis app"],
  ["android", "Scan a code with the Omnesis app"],
  ["collector", "Another computer, with or without the app"],
  ["browser", "Save the pages you read"],
  ["cli", "For scripts and terminals"],
];

function connectScreen(app: App, kind: string, opener: Screen): Screen {
  if (isPhone(kind)) return new PhonePairingScreen(app, kind, undefined, opener);
  if (kind === "collector") return new ComputerScreen(app, opener);
  // The source that the extension collects explains it best, and pairs it on the same page.
  const browser = kind === "browser" ? browserChoice(app) : undefined;
  return browser
    ? new SourceSetupScreen(app, browser.id)
    : new CodePairingScreen(app, kind, undefined, opener);
}

/** Brings a device back with its sources and history. */
export const reconnectScreen = (app: App, device: DeviceRow): Screen =>
  isPhone(device.kind)
    ? new PhonePairingScreen(app, device.kind, device)
    : new CodePairingScreen(app, device.kind, device);

/** What can be connected, or only the phones when that is what the owner asked for. */
export class ConnectDeviceScreen extends DeviceScreen {
  readonly #phones: boolean;
  readonly #icons: DeviceIcons;

  constructor(app: App, phones = false) {
    super(app);
    this.#phones = phones;
    this.#icons = this.adopt(new DeviceIcons(app));
    void app.library.descriptors.refresh();
  }

  render(): UiNode {
    const app = this.app;
    return ui.page(
      {
        name: "connect-device",
        title: this.#phones ? "Connect your phone" : "Connect a device",
        subtitle: this.#phones ? "Which phone do you use?" : "Choose what you want to connect.",
        width: this.#phones ? "reading" : "wide",
      },
      this.waiting(),
      ui.grid(
        { minTileWidth: 168, maxColumns: this.#phones ? 2 : offered.length },
        offered
          .filter(([kind]) => !this.#phones || isPhone(kind))
          .map(([kind, detail]) =>
            ui.tile({
              name: `connect-device-${kind}`,
              title: kindTitle(kind),
              detail,
              icon: this.#icons.icon(kind),
              onActivate: () => app.nav.push(connectScreen(app, kind, this)),
            }),
          ),
      ),
    );
  }
}
