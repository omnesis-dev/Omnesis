// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { Model } from "../../runtime/model.js";
import { passkeyPrompt } from "../passkey.js";
import { DeviceDeniedScreen } from "./device-request.js";
import { expiry, sentence, Trouble } from "./shared.js";
import type { App } from "../../app/app.js";
import type { WaitingFor } from "../../library/approvals.js";
import type { Library } from "../../library/library.js";

export type DeviceItem = WaitingFor<"device"> | WaitingFor<"join">;
type Answer = "approve" | "deny";

/** Decides about devices from the lists they wait in, which any page can show. */
class DeviceDecisions extends Model {
  readonly #trouble = this.adopt(new Trouble("waiting-devices-failure"));
  readonly #deciding = new Map<string, Answer>();

  constructor(private readonly app: App) {
    super();
    this.subscribe(() => app.runtime.invalidate());
  }

  async #decide(item: DeviceItem, answer: Answer): Promise<void> {
    const { app } = this;
    const { approvals } = app.library;
    if (this.#deciding.has(item.key)) return;
    this.#deciding.set(item.key, answer);
    this.#trouble.clear();
    this.changed();
    const approve = answer === "approve";
    try {
      if (item.kind === "join") {
        await approvals.decideJoin(item.request, approve, passkeyPrompt(app));
      } else {
        // The card does not ask about remembering a sign-in, so it never agrees to it.
        const trust = item.request.canTrustSignIn ? false : undefined;
        await approvals.decideDevice(item.request, approve, passkeyPrompt(app), trust);
        if (!approve) app.nav.push(new DeviceDeniedScreen(app, item.request));
      }
    } catch (error) {
      this.#trouble.show(error, `${item.request.name} could not be answered. Try again.`);
    } finally {
      this.#deciding.delete(item.key);
      this.changed();
    }
  }

  render(items: readonly DeviceItem[], open: (item: DeviceItem) => void): Children {
    return [this.#trouble.render(), items.map((item) => this.#card(item, open))];
  }

  #card(item: DeviceItem, open: (item: DeviceItem) => void): UiNode {
    const { request } = item;
    const name =
      item.kind === "device"
        ? `approval-device-${item.request.requestId}`
        : `tailscale-join-${item.request.id}`;
    const deciding = this.#deciding.get(item.key);
    const approving = item.kind === "device" && item.request.status === "approving";
    const button = (answer: Answer, title: string): UiNode =>
      ui.button({
        name: `${name}-${answer}`,
        title,
        style: answer === "approve" ? "suggested" : undefined,
        busy: deciding === answer || (approving && answer === "approve"),
        disabled: deciding !== undefined || approving,
        onActivate: () => void this.#decide(item, answer),
      });
    return ui.statusCard({
      name: `${name}-card`,
      kind: "attention",
      title:
        item.kind === "device"
          ? `${request.name} wants to use your library`
          : `${request.name} wants to collect for your library`,
      message: [
        ...(item.kind === "device" ? aboutDevice(item.request) : aboutComputer(item.request)),
        item.expiresAt !== undefined && `${sentence(expiry(item.expiresAt))}.`,
      ]
        .filter(Boolean)
        .join(" "),
      actions: [
        ui.button({ name, title: "Details", style: "flat", onActivate: () => open(item) }),
        button("deny", "Deny"),
        button("approve", "Approve"),
      ],
    });
  }
}

const aboutDevice = (request: WaitingFor<"device">["request"]): (string | false)[] => [
  `Approve only if you are setting it up now and it shows ${request.verificationCode}.`,
  request.revokedDevice === true && "You removed this device before.",
  request.otherGoogleAccount === true && "This isn’t the Google account you connected with.",
];

const aboutComputer = ({ machine, os, login }: WaitingFor<"join">["request"]): string[] => [
  `${os ? `${machine} (${os})` : machine} asks through Tailscale as ${login}.`,
  "Approve only if you are setting it up now.",
];

const known = new WeakMap<Library, DeviceDecisions>();

/** One card for each device that asks to join, answered where it stands. */
export function deviceCards(
  app: App,
  items: readonly DeviceItem[],
  open: (item: DeviceItem) => void,
): Children {
  if (items.length === 0) return undefined;
  const decisions = known.get(app.library) ?? new DeviceDecisions(app);
  known.set(app.library, decisions);
  return decisions.render(items, open);
}
