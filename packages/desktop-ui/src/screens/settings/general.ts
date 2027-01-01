// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isSecureUrl } from "../../app/lifecycle.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { keepAwakeScreen } from "../checklist/index.js";
import { admission } from "../checklist/readiness.js";
import { openCollecting } from "../links.js";
import { ComputerChoices } from "./computer-choices.js";
import { ConnectionScreen, reachFromAway, relayStatus, type RelayStatus } from "./connection.js";
import { Maintenance } from "./maintenance.js";
import { nearbyConnection } from "./nearby.js";
import { keepsLibraryHere, libraryComputer, paced, Panel, Work } from "./shared.js";
import type { App } from "../../app/app.js";
import type { Status } from "../../protocol/shapes.js";

/** One thing this computer has to keep up, in a word and a sentence. */
interface Condition {
  readonly status: Status;
  readonly text: string;
}

const STEADY_MS = 60_000;
const UNSETTLED_MS = 5_000;

/** The account pages of the service this library is connected through. */
export function accountPage(status: RelayStatus | undefined): string | undefined {
  const service = status?.config?.relayUrl;
  if (!status?.account?.linked || !service || !isSecureUrl(service)) return undefined;
  return new URL("/_relay/account", service).href;
}

export class GeneralPanel extends Panel {
  readonly #app: App;
  readonly #openStorage: () => void;
  readonly #work = this.adopt(new Work());
  readonly #maintenance: Maintenance;
  readonly #choices: ComputerChoices;
  #relay: RelayStatus | undefined;
  /** The last question about the connection went unanswered. */
  #unanswered = false;

  constructor(app: App, openStorage: () => void) {
    super();
    this.#app = app;
    this.#openStorage = openStorage;
    this.#maintenance = this.adopt(new Maintenance(app));
    this.#choices = this.adopt(new ComputerChoices(app));
    this.own(app.readiness.subscribe(() => this.changed()));
    this.every(
      1000,
      paced(
        () => (this.#settled ? STEADY_MS : UNSETTLED_MS),
        () => this.#loadConnection(),
      ),
    );
  }

  /** Whether the connection is likely to be the same for a while. */
  get #settled(): boolean {
    if (!keepsLibraryHere(this.#app)) return true;
    if (!this.#relay || this.#unanswered) return false;
    return reachFromAway(this.#app, this.#relay) === "ready";
  }

  async #loadConnection(): Promise<void> {
    try {
      const status = await this.#app.library.api.json("GET", "/admin/cloud-relay", relayStatus);
      if (this.disposed) return;
      this.#relay = status;
      this.#unanswered = false;
    } catch (error) {
      if (this.disposed) return;
      // Without the account there is no link to it; the rest of the page does not depend on it.
      if (error instanceof z.ZodError) this.#relay = undefined;
      this.#unanswered = true;
    }
    this.changed();
  }

  render(): Children {
    const home = keepsLibraryHere(this.#app);
    return [
      this.#work.card(),
      this.#maintenance.card(),
      this.#choices.card(),
      this.#connected(),
      this.#computer(home),
      home && ui.group({ title: "Protection" }, this.#maintenance.recoveryKey()),
      this.#maintenance.render(this.#portal(home)),
    ];
  }

  /** Only a library whose encryption was verified opens at all. */
  #connected(): UiNode | undefined {
    const { library } = this.#app.session;
    if (!library) return undefined;
    const answers = library.failure === undefined;
    return ui.statusCard({
      name: "settings-library-status",
      kind: answers ? "ready" : "attention",
      title: answers ? "Your library is connected" : "Omnesis couldn’t check your library",
      message: `Kept on ${libraryComputer(this.#app)} and encrypted.${answers ? "" : " Omnesis keeps trying."}`,
    });
  }

  #reach(): Condition {
    if (this.#unanswered) {
      return {
        status: { kind: "attention", label: "Unknown" },
        text: `Omnesis couldn’t check the connection${this.#relay ? "" : " yet"}.`,
      };
    }
    if (!this.#relay) {
      return { status: { kind: "working", label: "Checking" }, text: "Checking the connection…" };
    }
    switch (reachFromAway(this.#app, this.#relay)) {
      case "ready":
        return {
          status: { kind: "ready", label: "Online" },
          text: "Your phone and other computers can reach your library.",
        };
      case "checking":
        return {
          status: { kind: "working", label: "Checking" },
          text: "Checking the connection…",
        };
      case "repair":
        return {
          status: { kind: "attention", label: "Offline" },
          text: "Other devices can’t reach your library right now.",
        };
      case "signIn":
        return {
          status: { kind: "attention", label: "Needs you" },
          text: "Your Omnesis account isn’t connected.",
        };
    }
  }

  #room(): Condition {
    switch (admission(this.#app.session.state?.storageAdmission)) {
      case "ready":
        return {
          status: { kind: "ready", label: "Ready" },
          text: "There’s room to keep collecting.",
        };
      case "checking":
        return { status: { kind: "working", label: "Checking" }, text: "Checking free space…" };
      case "blocked":
        return {
          status: { kind: "attention", label: "Paused" },
          text: "Collection is paused. Free up space or change your limits.",
        };
      case "unavailable":
        return {
          status: { kind: "attention", label: "Unknown" },
          text: "Omnesis couldn’t check free space yet.",
        };
    }
  }

  /** Whether the library kept here can be reached while its owner is away. */
  #awake(): Condition {
    const { readiness, words } = this.#app;
    if (readiness.portable === true) {
      if (readiness.onBattery === true) {
        const plugIn = `Plug in ${words.thisComputer} and keep the lid open`;
        return {
          status: { kind: "attention", label: "On battery" },
          text:
            readiness.sleep === "awake"
              ? `${plugIn} so your phone and assistants can reach your library.`
              : `${plugIn}. In Power settings, prevent automatic sleep while plugged in.`,
        };
      }
      if (readiness.sleep === "awake") {
        return {
          status: { kind: "ready", label: "Ready" },
          text: "Sleep is off while plugged in. Keep the lid open.",
        };
      }
      return {
        status: { kind: "paused", label: "Can sleep" },
        text: `Your library pauses while the lid is closed or ${words.thisComputer} sleeps.`,
      };
    }
    switch (readiness.sleep) {
      case "awake":
        return {
          status: { kind: "ready", label: "Ready" },
          text: "Sleep is off while plugged in. The display can still turn off.",
        };
      case "sleeps":
        return {
          status: { kind: "attention", label: "Sleeps" },
          text: `${words.ThisComputer} sleeps by itself. See the steps to keep it awake.`,
        };
      case "checking":
        return {
          status: { kind: "working", label: "Checking" },
          text: "Checking the sleep settings…",
        };
      case "unknown":
        return {
          status: { kind: "attention", label: "Unknown" },
          text: "Omnesis couldn’t read the sleep settings. See the steps to check them.",
        };
    }
  }

  /** What this computer does for the library, and what its owner chose for it. */
  #computer(home: boolean): UiNode {
    const { words, session, readiness } = this.#app;
    const collects = session.state?.collecting !== false;
    const alone = !readiness.backgroundStartOff;
    return ui.group(
      { title: words.ThisComputer },
      this.#choices.startup(
        home
          ? alone
            ? "Your library starts when you sign in either way."
            : "It also starts your library, because “Omnesis library” is turned off in the list of apps that start when you sign in."
          : collects
            ? alone
              ? "Collection starts when you sign in either way."
              : "It also starts collection, because “Omnesis library” is turned off in the list of apps that start when you sign in."
            : "Your library stays where it is either way.",
      ),
      home
        ? this.#keeping()
        : ui.row({
            name: "settings-collecting",
            title: `Collects from ${words.thisComputer}`,
            subtitle: collects
              ? "Adds its mail, messages and files to your library."
              : `${words.ThisComputer} only uses your library.`,
            icon: { symbol: "collection" },
            status: collects ? { kind: "ready", label: "On" } : { kind: "off", label: "Off" },
            onActivate: () => openCollecting(this.#app),
          }),
      nearbyConnection(this.#app.session.state),
      this.#account(),
      this.#choices.appearance(),
    );
  }

  /** What a computer that keeps the library has to keep up. */
  #keeping(): Children {
    const { nav, session } = this.#app;
    const awake = this.#awake();
    const room = this.#room();
    const reach = this.#reach();
    const full = admission(session.state?.storageAdmission) === "blocked";
    return [
      ui.row({
        name: "settings-awake",
        title: "Stays awake for your devices",
        subtitle: awake.text,
        icon: { symbol: "computer" },
        status: awake.status,
        onActivate: () => nav.push(keepAwakeScreen(this.#app)),
      }),
      ui.row({
        name: "settings-room",
        title: "Room for new information",
        subtitle: room.text,
        icon: { symbol: "storage" },
        status: room.status,
        // The Storage tab is where to look; the row leads there once something has to be done.
        ...(full ? { onActivate: this.#openStorage } : {}),
      }),
      ui.row({
        name: "settings-connection",
        title: "Access away from home",
        subtitle: reach.text,
        icon: { symbol: "globe" },
        status: reach.status,
        onActivate: () => nav.push(new ConnectionScreen(this.#app)),
      }),
    ];
  }

  #account(): UiNode | undefined {
    const account = accountPage(this.#relay);
    if (!account) return undefined;
    return ui.row({
      key: "account",
      title: "Manage my account",
      subtitle: "Your Omnesis account opens in your browser.",
      icon: { symbol: "person" },
      trailing: ui.button({
        name: "settings-manage-account",
        title: "Open Account Page",
        onActivate: () => this.#app.run(this.#app.call("openUrl", { url: account })),
      }),
    });
  }

  #portal(home: boolean): UiNode {
    const { session } = this.#app;
    return ui.row({
      key: "portal",
      title: "Web portal",
      subtitle: home
        ? "Your library in your browser, already signed in."
        : "Your library in your browser. You may need to sign in.",
      icon: { symbol: "browser" },
      trailing: ui.button({
        name: "settings-open-portal",
        title: "Open Web Portal",
        busy: this.#work.is("portal"),
        disabled: session.busy && !this.#work.is("portal"),
        onActivate: () => this.#openPortal(),
      }),
    });
  }

  #openPortal(): void {
    void this.#work.run("portal", "The web portal didn’t open. Try again.", () =>
      this.#app.session.request("openPortal"),
    );
  }
}
