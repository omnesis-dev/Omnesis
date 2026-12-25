// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { paced, Work } from "./shared.js";
import type { App } from "../../app/app.js";
import type { Step } from "../../protocol/shapes.js";

type StepState = Step["state"];

export const relayStatus = z.looseObject({
  account: z.looseObject({ linked: z.boolean().optional() }).nullish(),
  config: z.looseObject({ relayUrl: z.string().nullish() }).nullish(),
  tunnel: z.looseObject({ state: z.string() }).nullish(),
  certificate: z.looseObject({ state: z.string() }).nullish(),
});
export type RelayStatus = z.infer<typeof relayStatus>;

type Summary = "loading" | "unreadable" | "signIn" | "checking" | "repair" | "ready";

/** How other devices reach the library kept on this computer. */
export class ConnectionScreen extends Screen {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  #status: RelayStatus | undefined;
  #failed = false;
  #reconnecting = false;

  constructor(app: App) {
    super();
    this.#app = app;
    this.every(
      1000,
      paced(
        () => (this.#summary() === "ready" ? 30_000 : 5000),
        () => this.#load(),
      ),
    );
  }

  async #load(): Promise<void> {
    try {
      const status = await this.#app.library.api.json("GET", "/admin/cloud-relay", relayStatus);
      if (this.disposed) return;
      this.#status = status;
      this.#failed = false;
      this.#reconnecting = false;
    } catch {
      if (this.disposed) return;
      this.#failed = true;
    }
    this.changed();
  }

  #summary(): Summary {
    const status = this.#status;
    if (!status) return this.#failed ? "unreadable" : "loading";
    if (!status.account?.linked) return "signIn";
    if (this.#reconnecting) return "checking";
    const secured = this.#secured();
    const tunnel = status.tunnel?.state;
    if (secured === "failed") return "repair";
    if (tunnel === "connecting" || secured !== "done") return "checking";
    if (tunnel !== "online") return "repair";
    // Being connected is not enough: only the lifecycle has checked that the address answers.
    const route = this.#app.session.state?.remoteRoute?.state;
    return route === "ready" ? "ready" : route === "blocked" ? "repair" : "checking";
  }

  #secured(): StepState {
    switch (this.#status?.certificate?.state) {
      case "valid":
      case "expiring":
        return "done";
      case "failed":
      case "error":
      case "expired":
        return "failed";
      default:
        return "active";
    }
  }

  render(): UiNode {
    const status = this.#status;
    const online = status?.tunnel?.state === "online";
    const secured = this.#secured();
    return ui.page(
      {
        title: "Access away from home",
        subtitle: `Your phone and other computers reach your library on ${this.#app.words.thisComputer} through this connection.`,
        icon: { symbol: "globe" },
      },
      this.#work.card(),
      this.#card(),
      status
        ? ui.steps({
            name: "connection-steps",
            items: [
              {
                id: "account",
                title: "Signed in to your Omnesis account",
                state: status.account?.linked ? "done" : "failed",
              },
              {
                id: "online",
                title: online ? "Online" : "Not online",
                state: online ? "done" : status.account?.linked ? "active" : "pending",
              },
              {
                id: "address",
                title: secured === "done" ? "Secure address ready" : "Secure address",
                state: status.account?.linked ? secured : "pending",
              },
            ],
          })
        : !this.#failed && ui.skeleton({ shape: "rows", count: 3 }),
    );
  }

  #card(): UiNode | undefined {
    const summary = this.#summary();
    switch (summary) {
      case "unreadable":
        return ui.statusCard({
          name: "connection-status",
          kind: "attention",
          title: "Omnesis couldn’t check the connection. It keeps trying.",
        });
      case "signIn":
        return ui.statusCard({
          name: "connection-status",
          kind: "attention",
          title: "Your Omnesis account needs you",
          message: "Open Setup to sign in again.",
          actions: ui.button({
            name: "connection-open-setup",
            title: "Open Setup",
            style: "suggested",
            onActivate: () => this.#app.show("setup"),
          }),
        });
      case "checking":
        return ui.statusCard({
          name: "connection-status",
          kind: "working",
          title: this.#reconnecting ? "Reconnecting…" : "Checking your connection…",
          message: "This can take a minute.",
        });
      case "repair":
        return ui.statusCard({
          name: "connection-status",
          kind: "attention",
          title: "Other devices can’t reach your library",
          message:
            this.#secured() === "failed"
              ? "Its secure address couldn’t be set up. Your library still works here."
              : `Check that ${this.#app.words.thisComputer} is online, then reconnect.`,
          actions: ui.button({
            name: "library-connection-reconnect",
            title: "Reconnect",
            style: "suggested",
            busy: this.#work.is("reconnect"),
            onActivate: () => this.#reconnect(),
          }),
        });
      default:
        return undefined;
    }
  }

  #reconnect(): void {
    void this.#work.run(
      "reconnect",
      `The connection couldn’t be renewed. Check that ${this.#app.words.thisComputer} is online, then try again.`,
      async () => {
        await this.#app.library.api.send("POST", "/admin/cloud-relay/reconnect", { body: {} });
        this.#reconnecting = true;
        void this.#app.session.retry("status");
      },
    );
  }
}
