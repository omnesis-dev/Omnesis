// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../runtime/element.js";
import { interactionContent, interactionTitle } from "../screens/interaction.js";
import { ChecklistReadiness } from "../screens/checklist/index.js";
import { askQuestion } from "../screens/links.js";
import { updatesScreen } from "../screens/lifecycle/index.js";
import { setupScreen } from "../screens/setup/setup.js";
import { placeScreens } from "../screens/places.js";
import { sidebar } from "../screens/sidebar.js";
import { Formats } from "./formats.js";
import { Navigator, type Place, type Screen } from "./navigator.js";
import { Session } from "./session.js";
import { wordsFor, type Words } from "./words.js";
import { Preferences } from "./preferences.js";
import { Updates } from "./updates.js";
import type { Lifecycle } from "./lifecycle.js";
import type { UiRuntime } from "../runtime/runtime.js";
import type { Hello, HostCallName, HostParams, HostResult } from "../protocol/host.js";
import type { Library } from "../library/library.js";

export interface AppOptions {
  /** Where choices about the window are kept. Without it they end with the application. */
  readonly preferencesPath?: string | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

/** Everything a screen can reach. */
export class App {
  readonly runtime: UiRuntime;
  readonly hello: Hello;
  readonly words: Words;
  readonly formats: Formats;
  readonly session: Session;
  readonly nav: Navigator;
  readonly preferences: Preferences;
  readonly updates: Updates;
  /** Whether this computer is set up to do its part. */
  readonly readiness: ChecklistReadiness;
  #setup: Screen | undefined;
  #library: Library | undefined;
  #takeover: Screen | undefined;
  #visible: boolean;
  #focused = false;
  /** Asked before a library was open. */
  #heldQuestion: string | undefined;

  constructor(runtime: UiRuntime, hello: Hello, lifecycle: Lifecycle, options: AppOptions = {}) {
    this.runtime = runtime;
    this.hello = hello;
    this.words = wordsFor(hello.platform);
    this.formats = new Formats(hello.locale, hello.timeZone);
    this.session = new Session(lifecycle, {
      openUrl: (url) => this.run(this.call("openUrl", { url })),
      presentWindow: () => this.run(this.call("presentWindow", {})),
      record: (error) => options.onError?.(error),
    });
    this.preferences = new Preferences(options.preferencesPath);
    this.#visible = hello.hidden !== true;
    this.updates = new Updates(this.session, this.preferences, {
      openInstaller: (path) => this.call("openInstaller", { path }),
      inUse: () => this.#visible && this.#focused,
    });
    this.updates.subscribe(runtime.invalidate);
    this.readiness = new ChecklistReadiness(this);
    this.readiness.subscribe(runtime.invalidate);
    this.nav = new Navigator((place) => placeScreens[place](this));
    this.nav.subscribe(runtime.invalidate);
    this.session.subscribe(() => {
      this.#follow();
      runtime.invalidate();
    });
    runtime.on("command", (command) => this.#command(command));
    runtime.on("visibility", (visible) => (this.#visible = visible));
    runtime.on("focus", (focused) => (this.#focused = focused));
    runtime.on("ask", (question) => this.#ask(question));
    this.#follow();
  }

  start(): void {
    this.session.start();
    this.updates.start();
    this.readiness.start();
    this.runtime.start();
  }

  async close(): Promise<void> {
    this.nav.dispose();
    this.#takeover?.dispose();
    this.updates.dispose();
    this.readiness.dispose();
    this.#setup?.dispose();
    this.session.dispose();
    this.runtime.close();
    await this.session.lifecycle.close();
  }

  /** The open library. Pages of a place exist only while there is one. */
  get library(): Library {
    if (!this.#library) throw new Error("No library is open.");
    return this.#library;
  }

  call<N extends HostCallName>(method: N, params: HostParams<N>): Promise<HostResult<N>> {
    return this.runtime.call(method, params);
  }

  /** Follows work started by the owner, showing a failure in the window. */
  run(work: Promise<unknown>): void {
    work.catch((error: unknown) => this.session.fail(error));
  }

  show(place: Place): void {
    if (this.#library) this.nav.show(place);
    this.run(this.call("presentWindow", {}));
  }

  /** Shows one page alone while the library behind it is replaced or removed. */
  takeOver(screen: Screen): void {
    if (this.#takeover === screen) return;
    this.nav.detach(screen);
    this.#takeover?.dispose();
    this.#takeover = screen;
    this.runtime.invalidate();
  }

  release(screen: Screen): void {
    if (this.#takeover !== screen) {
      this.nav.leave(screen);
      return;
    }
    this.#takeover = undefined;
    screen.dispose();
    this.runtime.invalidate();
  }

  render(): UiNode {
    const open = this.#library !== undefined && !this.#takeover;
    return ui.window(
      {
        title: "Omnesis",
        layout: open ? "library" : "setup",
        sidebar: open && sidebar(this),
        overlays: [open && this.#question(), ...this.nav.overlays()],
      },
      ui.pageStack(
        { key: open ? "library" : "setup", onBack: () => this.nav.back() },
        open ? this.#withBanner(this.nav.pages()) : this.#closedPages(),
      ),
    );
  }

  /** Setup, or the page that took over with setup's sign-in and questions over it. */
  #closedPages(): Children {
    if (!this.#takeover) return [this.#setup?.render(), ...this.nav.pages()];
    const { state, account, interaction, setup } = this.session;
    const asks = account || interaction || setup || state?.phase === "accountRequired";
    return [{ ...this.#takeover.render(), key: "takeover" }, asks && this.#asking().render()];
  }

  #asking(): Screen {
    if (this.#setup) return this.#setup;
    this.#setup = setupScreen(this);
    this.#setup.subscribe(this.runtime.invalidate);
    return this.#setup;
  }

  /** A question from an operation that runs while the library stays open. */
  #question(): UiNode | undefined {
    const { interaction } = this.session;
    return (
      interaction &&
      ui.dialog(
        {
          key: `question-${interaction.id}`,
          name: "runtime-prompt",
          title: interactionTitle(interaction),
          size: "small",
          onClose: () => this.session.refuse(interaction),
        },
        interactionContent(this.session, interaction),
      )
    );
  }

  /** The strip above the page in front, when something needs the owner. */
  #withBanner(pages: UiNode[]): Children {
    const failure = this.session.failure;
    const version = this.updates.notice;
    const top = pages.at(-1);
    if (!top || (!failure && !version)) return pages;
    const strip = failure
      ? ui.statusCard({
          key: "failure",
          name: "runtime-error",
          kind: "failed",
          title: failure,
          onClose: () => this.session.dismissFailure(),
        })
      : ui.statusCard({
          key: "update",
          name: "available-update",
          kind: "info",
          title: `Omnesis ${version} is available`,
          onClose: () => this.updates.acknowledge(),
          actions: ui.button({
            name: "available-update-review",
            title: "Review Update",
            onActivate: () => this.nav.push(updatesScreen(this)),
          }),
        });
    const banner = [strip, ...(top.slots.banner ?? [])];
    return [...pages.slice(0, -1), { ...top, slots: { ...top.slots, banner } }];
  }

  /** Setup and the library replace each other as the library opens and closes. */
  #follow(): void {
    const library = this.session.library;
    if (library === this.#library && (library || this.#setup)) return;
    const wasOpen = this.#library !== undefined;
    this.#library = library;
    if (library) {
      this.#setup?.dispose();
      this.#setup = undefined;
      // A new connection starts every page again, in the place the owner was in.
      if (this.#heldQuestion === undefined) this.nav.show(wasOpen ? this.nav.place : "ask");
      else this.#ask(this.#heldQuestion);
      return;
    }
    if (wasOpen) this.nav.close();
    this.#asking();
  }

  #ask(text: string): void {
    const question = text.trim();
    if (!question) return this.show("ask");
    this.#heldQuestion = this.#library ? undefined : question;
    if (this.#library) askQuestion(this, question);
    this.run(this.call("presentWindow", {}));
  }

  #command(command: string): void {
    switch (command) {
      case "newConversation":
        return this.show("ask");
      case "find":
        return this.show("search");
      case "tellOmnesis":
        return this.show("notes");
      case "settings":
        return this.show("settings");
      case "back":
        return this.nav.back();
      case "quit":
        return this.run(this.call("quit", {}));
    }
  }
}
