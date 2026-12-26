// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { needsPairingRepair, waitsForLocalLibrary } from "../../app/lifecycle.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { restoreScreen } from "../lifecycle/index.js";
import { openCollecting } from "../links.js";
import { ComputerChoices } from "./computer-choices.js";
import { Maintenance } from "./maintenance.js";
import type { App } from "../../app/app.js";
import type { StatusKind } from "../../protocol/shapes.js";

/** The settings that work while no library is open: what can bring it back, or remove it. */
export class ClosedSettingsScreen extends Screen {
  readonly #app: App;
  readonly #maintenance: Maintenance;
  readonly #choices: ComputerChoices;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#maintenance = this.adopt(new Maintenance(app));
    this.#choices = this.adopt(new ComputerChoices(app));
    this.own(app.session.subscribe(() => this.changed()));
  }

  render(): UiNode {
    const joined = this.#app.session.state?.mode === "joined";
    const status = this.#status();
    return ui.page(
      { name: "closed-settings", title: "Settings", width: "reading" },
      this.#maintenance.card(),
      this.#choices.card(),
      status &&
        ui.statusCard({
          name: "settings-library-status",
          kind: status.kind,
          title: status.title,
        }),
      this.#computer(),
      this.#choices.appearance(),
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

  /** Why no library is open. Nothing during the first choices of setup, which has none yet. */
  #status(): { readonly kind: StatusKind; readonly title: string } | undefined {
    const { session, words } = this.#app;
    const { state } = session;
    if (!state) return undefined;
    if (state.retired || state.stopped) {
      return { kind: "off", title: `Omnesis is stopped on ${words.thisComputer}` };
    }
    switch (state.pending) {
      case undefined:
        break;
      case "restore":
        return { kind: "attention", title: "Finish restoring your backup" };
      case "relaunch":
        return { kind: "attention", title: "Open Omnesis again to use the new version" };
      default:
        return { kind: "attention", title: "Finish updating Omnesis" };
    }
    switch (state.phase) {
      case "welcome":
      case "chooseHome":
        return undefined;
      case "accountRequired":
        return { kind: "attention", title: "Connect your Omnesis account" };
      case "preparing":
        return { kind: "working", title: "Preparing your library" };
      case "ready":
        return { kind: "working", title: "Checking your library’s protection" };
      case "waiting":
        if (state.pendingSignIn) {
          return { kind: "attention", title: `Finish connecting ${words.thisComputer}` };
        }
        return {
          kind: "working",
          title: waitsForLocalLibrary(state) ? "Starting your library" : "Looking for your library",
        };
      case "error":
        if (state.locked) return { kind: "attention", title: `Unlock ${words.keyStore}` };
        if (needsPairingRepair(state)) {
          return { kind: "attention", title: `Reconnect ${words.thisComputer}` };
        }
        return {
          kind: "attention",
          title:
            state.searchModel?.state === "needs-download"
              ? "Finish setting up search"
              : "Omnesis needs your attention",
        };
    }
  }

  /** What was decided for this computer, once it has something of Omnesis to open. */
  #computer(): UiNode | undefined {
    const { session, words } = this.#app;
    const { state } = session;
    if (state?.mode === undefined || state.retired) return undefined;
    return ui.group({ title: words.ThisComputer }, this.#choices.startup(), this.#collecting());
  }

  /** What this computer does for a library that is out of reach, once it has joined one. */
  #collecting(): UiNode | undefined {
    const { session, words } = this.#app;
    const { state } = session;
    if (state?.mode !== "joined" || state.phase !== "waiting" || !state.collecting)
      return undefined;
    if (state.stopped || state.retired || state.pendingSignIn) return undefined;
    return ui.row({
      name: "settings-collecting",
      title: `Collects from ${words.thisComputer}`,
      subtitle: "Its mail, messages and files are added to your library.",
      icon: { symbol: "collection" },
      value: "On",
      onActivate: () => openCollecting(this.#app),
    });
  }
}
