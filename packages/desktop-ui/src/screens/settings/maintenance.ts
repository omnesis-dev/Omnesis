// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { usesLibraryOnly } from "../../app/lifecycle.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { recoveryScreen, removalScreen, resetOmnesis, updatesScreen } from "../lifecycle/index.js";
import { keepsLibraryHere, Panel, Work } from "./shared.js";
import type { App } from "../../app/app.js";

/** What looks after Omnesis on this computer. None of it needs the library to be open. */
export class Maintenance extends Panel {
  readonly #app: App;
  readonly #work = this.adopt(new Work());

  constructor(app: App) {
    super();
    this.#app = app;
  }

  /** What went wrong with the last of these, for the top of the page. */
  card(): UiNode | undefined {
    return this.#work.card("maintenance-problem");
  }

  recoveryKey(): UiNode {
    return ui.row({
      name: "settings-recovery-key",
      title: "Recovery key",
      subtitle: `Lets you open your library again if ${this.#app.words.thisComputer} is lost.`,
      icon: { symbol: "key" },
      onActivate: () => this.#app.nav.push(recoveryScreen(this.#app)),
    });
  }

  updates(): UiNode {
    return ui.row({
      name: "settings-updates",
      title: "Updates",
      subtitle: "Look for a new version, and install it when you choose.",
      icon: { symbol: "update" },
      onActivate: () => this.#app.nav.push(updatesScreen(this.#app)),
    });
  }

  /** What stops with Omnesis, which depends on what this computer does for the library. */
  #stopping(): string {
    const { words, session } = this.#app;
    if (keepsLibraryHere(this.#app))
      return "Your other devices can’t reach your library until you start it or open Omnesis again.";
    if (session.state && usesLibraryOnly(session.state))
      return `Omnesis stops on ${words.thisComputer} until you start it or open Omnesis again.`;
    return "Nothing is collected until you start it or open Omnesis again. Your information stays.";
  }

  /** The group of them, after what a page adds. */
  render(first?: Children): UiNode {
    const { words, session } = this.#app;
    const { state } = session;
    const home = keepsLibraryHere(this.#app);
    const installed = state?.mode !== undefined && state.retired !== true;
    return ui.group(
      { title: "Maintenance" },
      first,
      installed &&
        state.stopped !== true &&
        ui.row({
          title: `Stop Omnesis on ${words.thisComputer}`,
          subtitle: this.#stopping(),
          icon: { symbol: "stop" },
          trailing: ui.button({
            name: "settings-stop",
            title: "Stop…",
            busy: session.running === "stop",
            disabled: session.busy && session.running !== "stop",
            onActivate: () => void this.#stop(home),
          }),
        }),
      installed &&
        ui.row({
          name: "settings-switch-library",
          title: home ? "Use a library on another computer" : "Use a different library",
          subtitle: home
            ? `Erase the library on ${words.thisComputer}, then sign in to the other one.`
            : "Disconnect from this library, then sign in to another one or create your own.",
          icon: { symbol: "library" },
          trailing: ui.button({
            name: "settings-switch-library-start",
            title: "Change…",
            busy: this.#work.is("switch"),
            disabled: session.busy && !this.#work.is("switch"),
            onActivate: () => void this.#reset("switch"),
          }),
        }),
      installed &&
        ui.row({
          title: `Reset ${words.thisComputer}`,
          subtitle: home
            ? `Erase the library on ${words.thisComputer} and set up Omnesis again. Save a backup elsewhere first.`
            : "Disconnect from your library and set up Omnesis again.",
          icon: { symbol: "reset" },
          trailing: ui.button({
            name: "settings-reset",
            title: "Reset…",
            busy: this.#work.is("reset"),
            disabled: session.busy && !this.#work.is("reset"),
            onActivate: () => void this.#reset("reset"),
          }),
        }),
      installed &&
        ui.row({
          title: `Remove Omnesis from ${words.thisComputer}`,
          subtitle: "Choose what to keep before anything is removed.",
          icon: { symbol: "delete" },
          trailing: ui.button({
            name: "settings-remove",
            title: "Remove…",
            onActivate: () => this.#app.nav.push(removalScreen(this.#app)),
          }),
        }),
    );
  }

  async #stop(home: boolean): Promise<void> {
    const { nav, session, words } = this.#app;
    const agreed = await nav.confirm({
      name: "settings-stop-confirm",
      title: `Stop Omnesis on ${words.thisComputer}?`,
      message: home
        ? `Your phone, the browser extension and your assistants can’t reach your library, and nothing is collected, until you start it or open Omnesis again. Your information stays on ${words.thisComputer}.`
        : `Nothing is collected on ${words.thisComputer} until you start it or open Omnesis again. Your library and its information are not affected.`,
      action: "Stop Omnesis",
    });
    if (!agreed) return;
    await session.command("stop");
    this.#leave();
  }

  async #reset(purpose: "reset" | "switch"): Promise<void> {
    let refusal: string | undefined;
    await this.#work.run(purpose, "The reset didn’t finish. Try again.", async () => {
      refusal = await resetOmnesis(this.#app, purpose);
    });
    if (refusal !== undefined) this.#work.fail(refusal);
    this.#leave();
  }

  /** Once Omnesis has stopped here, the setup page behind these offers what comes next. */
  #leave(): void {
    const { state } = this.#app.session;
    if (!this.disposed && (state?.stopped || state?.retired)) this.#app.nav.close();
  }
}
