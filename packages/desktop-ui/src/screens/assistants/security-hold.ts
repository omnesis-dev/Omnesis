// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { OwnerMessage, refusalCode, Trouble } from "./shared.js";
import type { App } from "../../app/app.js";
import type { HoldWatch, SecurityHold } from "./relay.js";

const TITLE = "New devices wait for your approval";
const STEP_COLOR = "#4d78c7";

const steps = ({ foreignCertificate }: SecurityHold): string[] => [
  "Devices you already use keep working. A new device joins once you approve it on the computer that keeps your library.",
  ...(foreignCertificate
    ? [
        "Don’t approve a device or sign in from a link you didn’t expect.",
        "If you didn’t move Omnesis to another computer or reinstall it elsewhere, copy the details and ask for help before going back to automatic approval.",
      ]
    : [
        "This can happen when the Omnesis connection service is reconfigured. If you’re unsure, copy the details and ask for help.",
        "When you’re satisfied nothing is wrong, go back to automatic approval.",
      ]),
];

/** Shown on every page that adds a device while each new one is held. */
export const securityHoldBanner = (app: App, watch: HoldWatch): UiNode | undefined =>
  watch.hold &&
  ui.statusCard({
    name: "security-hold-banner",
    kind: "attention",
    title: TITLE,
    message: "A new device joins once you approve it on the computer that keeps your library.",
    actions: ui.button({
      name: "security-hold-review",
      title: "Review",
      onActivate: () => app.nav.push(new SecurityHoldScreen(app, watch, watch.hold!)),
    }),
  });

/** What happened, what it means for the owner's devices, and the one way back. */
class SecurityHoldScreen extends Screen {
  readonly #trouble = this.adopt(new Trouble("security-hold-failure"));
  #working = false;

  constructor(
    private readonly app: App,
    private readonly watch: HoldWatch,
    private readonly hold: SecurityHold,
  ) {
    super();
  }

  async #resume(): Promise<void> {
    const agreed = await this.app.nav.confirm({
      name: "security-hold-confirm",
      title: "Go back to automatic approval?",
      message:
        "New devices that sign in with your Omnesis account will join without asking you again. Do this only if you’re sure nothing is wrong.",
      action: "Go Back to Automatic Approval",
    });
    if (!agreed || this.disposed) return;
    this.#working = true;
    this.#trouble.clear();
    this.changed();
    try {
      await this.app.library.api.send("POST", "/admin/cloud-relay/incidents/ack", { body: {} });
      await this.watch.refresh();
      this.app.nav.leave(this);
    } catch (error) {
      const remote = refusalCode(error) === "local-request-required";
      this.#trouble.show(
        remote
          ? new OwnerMessage(
              "This can be changed only on the computer that keeps your library. Open Omnesis there.",
            )
          : error,
        "Automatic approval could not be turned back on. Try again.",
      );
    } finally {
      this.#working = false;
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const { hold, app } = this;
    const details = [
      `Omnesis security hold: ${hold.foreignCertificate ? "certificate not created by this library" : "certificate issuer record changed"}`,
      ...hold.evidence.map((item) => `Evidence: ${item}`),
    ].join("\n");
    return ui.page(
      { name: "security-hold", title: TITLE, icon: { symbol: "shield" }, width: "reading" },
      this.#trouble.render(),
      ui.text({
        name: "security-hold-summary",
        text: hold.foreignCertificate
          ? "Omnesis found a security certificate for your library’s address that your library didn’t create, so it asks you before any new device joins."
          : "The record that says who may create security certificates for your library’s address changed, so Omnesis asks you before any new device joins.",
      }),
      ui.group(
        { title: "What to do" },
        steps(hold).map((text, index) =>
          ui.row({
            key: index,
            title: text,
            icon: { monogram: app.formats.number(index + 1), background: STEP_COLOR },
          }),
        ),
      ),
      ui.stack(
        { direction: "horizontal", justify: "end" },
        ui.button({
          name: "security-hold-resume",
          title: "Go Back to Automatic Approval…",
          style: "suggested",
          busy: this.#working,
          onActivate: () => void this.#resume(),
        }),
      ),
      ui.code({
        name: "security-hold-details",
        label: "Details",
        text: details,
        copyable: true,
        wrap: true,
      }),
    );
  }
}
