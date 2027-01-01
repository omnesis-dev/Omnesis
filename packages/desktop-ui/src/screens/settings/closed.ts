// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { needsPairingRepair, waitsForLocalLibrary } from "../../app/lifecycle.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { restoreScreen } from "../lifecycle/index.js";
import { openCollecting } from "../links.js";
import { libraryName, sectionTabs, UpdatesPanel, type Section } from "./sections.js";
import { ComputerChoices } from "./computer-choices.js";
import { Maintenance } from "./maintenance.js";
import { nearbyConnection } from "./nearby.js";
import type { App } from "../../app/app.js";
import type { StatusKind } from "../../protocol/shapes.js";

/** The settings that work while no library is open: what can bring it back, or remove it. */
export class ClosedSettingsScreen extends Screen {
  readonly #app: App;
  readonly #maintenance: Maintenance;
  readonly #choices: ComputerChoices;
  #section: Section = "general";
  #updates: UpdatesPanel | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#maintenance = this.adopt(new Maintenance(app));
    this.#choices = this.adopt(new ComputerChoices(app));
    this.own(app.session.subscribe(() => this.changed()));
  }

  override shown(): void {
    if (this.#section === "updates") this.#updates?.shown();
  }

  render(): UiNode {
    const { state } = this.#app.session;
    // The sections of a library, once this computer has one that can open again.
    const sections = state?.mode !== undefined && state.retired !== true;
    return ui.page(
      {
        name: "closed-settings",
        title: "Settings",
        width: "reading",
        actions: libraryName(this.#app),
      },
      sections && sectionTabs(this.#section, (section) => this.#show(section)),
      ui.stack(
        { key: sections ? this.#section : "general", gap: "loose" },
        !sections || this.#section === "general"
          ? this.#general()
          : this.#section === "updates"
            ? this.#updates?.render()
            : this.#card("This section opens with your library."),
      ),
    );
  }

  #show(section: Section): void {
    this.#section = section;
    if (section === "updates") {
      this.#updates ??= this.adopt(
        new UpdatesPanel(
          this.#app,
          () => this.#section === "updates" && this.#app.nav.top === this,
        ),
      );
      this.#updates.shown();
    }
    this.changed();
  }

  #card(message?: string): UiNode | undefined {
    const status = this.#status();
    return status && ui.statusCard({ name: "settings-library-status", ...status, message });
  }

  #general(): Children {
    const joined = this.#app.session.state?.mode === "joined";
    return [
      this.#maintenance.card(),
      this.#choices.card(),
      this.#card(),
      this.#computer(),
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
      this.#maintenance.render(this.#maintenance.updates()),
    ];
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
        if (state.startFailure && waitsForLocalLibrary(state)) {
          return { kind: "attention", title: "Your library can’t start" };
        }
        return {
          kind: "working",
          title: waitsForLocalLibrary(state) ? "Starting your library" : "Looking for your library",
        };
      case "error":
        if (state.locked) return { kind: "attention", title: `Unlock ${words.keyStore}` };
        if (state.keyMissing) return { kind: "attention", title: "Your library’s key is missing" };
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

  /** What was decided for this computer. It opens at sign-in once it has something of Omnesis. */
  #computer(): UiNode {
    const { session, words } = this.#app;
    const { state } = session;
    return ui.group(
      { title: words.ThisComputer },
      state?.mode !== undefined && !state.retired && this.#choices.startup(),
      this.#collecting(),
      nearbyConnection(state),
      this.#choices.appearance(),
    );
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
      subtitle: "Adds its mail, messages and files to your library.",
      icon: { symbol: "collection" },
      status: { kind: "ready", label: "On" },
      onActivate: () => openCollecting(this.#app),
    });
  }
}
