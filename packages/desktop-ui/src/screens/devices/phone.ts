// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type UiNode } from "../../runtime/element.js";
import { numbered } from "../numbered.js";
import { expiry, withoutCode } from "./code-card.js";
import { kindTitle } from "./kinds.js";
import { DevicePairing } from "./pairing.js";
import { DeviceScreen } from "./device-screen.js";
import type { App } from "../../app/app.js";
import type { Screen } from "../../app/navigator.js";
import type { DeviceRow } from "../../library/library.js";

const stores: { readonly [kind: string]: { readonly name: string; readonly url: string } } = {
  ios: { name: "App Store", url: "https://apps.apple.com/app/id6766870157" },
  android: {
    name: "Google Play",
    url: "https://play.google.com/store/apps/details?id=dev.omnesis.android",
  },
};

/** Connects a phone, or one the owner had before, with a code it scans. */
export class PhonePairingScreen extends DeviceScreen {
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
    this.#pairing = this.adopt(new DevicePairing(app, { kind, repairs, scanned: true }));
  }

  render(): UiNode {
    const { joined } = this.#pairing;
    const phone = kindTitle(this.#kind);
    return ui.page(
      {
        name: "phone-pairing-title",
        title: joined
          ? `${joined.name} is connected`
          : this.#repairs
            ? `Reconnect ${this.#repairs.name}`
            : `Connect your ${phone}`,
        width: "reading",
        footer: ui.stack(
          { direction: "horizontal", justify: "end" },
          ui.button({
            name: "phone-pairing-done",
            title: "Done",
            ...(joined ? { style: "suggested" as const, isDefault: true } : {}),
            onActivate: () => this.app.nav.leave(this.#opener),
          }),
        ),
      },
      this.waiting(),
      joined &&
        ui.statusCard({
          name: "phone-pairing-completion",
          kind: "ready",
          title: "You’re all set",
          message: "It can now ask, search and add notes from anywhere.",
        }),
      ui.split(
        {
          name: "phone-pairing-content",
          ratio: 0.5,
          secondary: ui.card({ name: "phone-pairing-card", padded: true }, this.#code(phone)),
        },
        this.#steps(phone),
      ),
    );
  }

  /** The code, or what stands in its place. */
  #code(phone: string): UiNode {
    const pairing = this.#pairing;
    const { code, joined } = pairing;
    if (joined) {
      return ui.stack(
        { align: "center" },
        ui.icon({
          icon: { symbol: "check", tint: "mint" },
          size: 64,
          description: `${joined.name} is connected`,
        }),
      );
    }
    if (!code?.modules) return withoutCode(this.app, pairing, "phone-pairing-error");
    return ui.stack(
      { align: "center" },
      ui.qr({
        name: "phone-pairing-qr",
        modules: code.modules,
        description: `A code to scan with your ${phone}`,
      }),
      expiry(pairing),
    );
  }

  #steps(phone: string): UiNode {
    const app = this.app;
    const store = stores[this.#kind]!;
    return ui.stack(
      { gap: "loose" },
      numbered([
        {
          text: `Install Omnesis on your ${phone}.`,
          content: ui.button({
            name: "phone-pairing-store",
            title: `Open in ${store.name}`,
            symbol: "external",
            onActivate: () => app.run(app.call("openUrl", { url: store.url })),
          }),
        },
        this.#repairs
          ? "Open it and choose Reconnect."
          : "Open it and choose the option to scan a QR code.",
        "Point the camera at the code.",
      ]),
      ui.text({ tone: "secondary", text: "The code works at home and away, once." }),
    );
  }
}
